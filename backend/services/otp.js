import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { env as defaultEnv } from '../config/env.js';
import { httpError, isValidIndianPhone, normalizePhone } from '../utils/helpers.js';

/**
 * Backend mobile OTP service.
 *
 * - Every OTP is bound to a purpose (register / login / verify_mobile / reset_password), a role,
 *   a phone number and (for verify_mobile) the signed-in account, so a code issued for one flow
 *   can never be replayed in another.
 * - Locally generated codes are never stored in plain text: only an HMAC-SHA256 hash is kept.
 * - Sends are rate limited per phone (cooldown + hourly cap) and per IP, verification attempts
 *   are capped per challenge, and codes expire (default 5 minutes) and are single-use.
 */

export const OTP_PURPOSES = ['register', 'login', 'verify_mobile', 'reset_password'];
export const OTP_ROLES = ['customer', 'worker'];

/** Providers where the backend talks to the SMS gateway itself. */
export const BACKEND_OTP_PROVIDERS = new Set(['fast2sms', 'dev']);
/** Providers where the backend generates the code. */
const LOCAL_CODE_PROVIDERS = new Set(['fast2sms', 'dev']);

const PROVIDER_TIMEOUT_MS = 10_000;

const PROVIDER_LABELS = {
  fast2sms: 'SMS via Fast2SMS',
  dev: 'Development mode (no SMS is sent)',
  supabase: 'SMS via Supabase Auth',
  none: 'Not configured',
};

export function isBackendOtpProvider(provider) {
  return BACKEND_OTP_PROVIDERS.has(provider);
}

/** Safe, public description of the active OTP setup (never includes secrets). */
export function getOtpPublicConfig(cfg = defaultEnv) {
  const provider = cfg.otp?.provider || 'none';
  return {
    enabled: provider !== 'none',
    provider,
    provider_label: PROVIDER_LABELS[provider] || provider,
    handled_by: provider === 'supabase' ? 'supabase' : provider === 'none' ? 'none' : 'backend',
    otp_length: cfg.otp?.length || 6,
    resend_cooldown_seconds: cfg.otp?.resendCooldownSeconds ?? 30,
    expires_in_seconds: cfg.otp?.ttlSeconds ?? 300,
    dev_mode: provider === 'dev',
  };
}

export function assertOtpPurpose(purpose) {
  if (!OTP_PURPOSES.includes(purpose)) {
    throw httpError(400, 'Invalid OTP purpose', 'INVALID_OTP_PURPOSE');
  }
  return purpose;
}

export function assertOtpRole(role) {
  if (!OTP_ROLES.includes(role)) {
    throw httpError(400, 'Role must be customer or worker', 'INVALID_ROLE');
  }
  return role;
}

/** Returns the 10-digit Indian mobile number or throws a 400. */
export function normalizeOtpPhone(raw) {
  if (!isValidIndianPhone(raw)) {
    throw httpError(
      400,
      'Please enter a valid 10-digit Indian mobile number starting with 6-9.',
      'INVALID_PHONE'
    );
  }
  return normalizePhone(raw);
}

/** Uniformly random numeric code without a leading zero (some SMS gateways strip it). */
export function generateOtpCode(length = 6) {
  const len = Math.min(8, Math.max(4, Number(length) || 6));
  return String(crypto.randomInt(10 ** (len - 1), 10 ** len));
}

export function hashOtpCode({ purpose, role, phone, userId = null, code }, secret) {
  return crypto
    .createHmac('sha256', String(secret || ''))
    .update(`${purpose}|${role}|${phone}|${userId ?? ''}|${String(code)}`)
    .digest('hex');
}

function timingSafeHexEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'hex');
  const bufB = Buffer.from(String(b || ''), 'hex');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function readJsonSafe(resp) {
  try {
    const text = await resp.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

function describeProviderError(data) {
  const raw = Array.isArray(data?.message) ? data.message.join(' ') : data?.message || data?.code || '';
  return String(raw).replace(/\d{6,}/g, '[redacted]').slice(0, 200);
}

// ---------------------------------------------------------------------------
// SMS providers
// ---------------------------------------------------------------------------

/** Fast2SMS OTP route — delivers "Your OTP: <code>" using Fast2SMS' pre-approved DLT template. */
export async function sendFast2SmsOtp({ phone, code, cfg = defaultEnv, fetchFn = fetch }) {
  let resp;
  try {
    resp = await fetchFn('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: {
        authorization: cfg.fast2sms.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ route: 'otp', variables_values: String(code), numbers: phone }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch {
    throw httpError(502, 'Could not reach the SMS provider. Please try again.', 'SMS_PROVIDER_UNREACHABLE');
  }
  const data = await readJsonSafe(resp);
  if (!resp.ok || data?.return !== true) {
    console.error('[OTP] Fast2SMS rejected the request:', resp.status, describeProviderError(data));
    throw httpError(
      502,
      'The SMS provider could not send the OTP right now. Please try again in a moment.',
      'SMS_DELIVERY_FAILED'
    );
  }
  return { reference: data.request_id || null };
}

// ---------------------------------------------------------------------------
// Rate limits
// ---------------------------------------------------------------------------

function rateLimitError(message, code, retryAfterSeconds) {
  const err = httpError(429, message, code);
  err.retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  return err;
}

async function enforceSendLimits({ phone, ipAddress, cfg, queryFn }) {
  const ipRows = await queryFn(
    `SELECT COUNT(*) AS cnt FROM otp_challenges
     WHERE ip_address = ? AND created_at >= NOW() - INTERVAL '15 minutes'`,
    [ipAddress]
  );
  if (Number(ipRows[0]?.cnt || 0) >= cfg.otp.maxSendsPerIpPer15Min) {
    throw rateLimitError(
      'Too many OTP requests from this network. Please wait 15 minutes and try again.',
      'OTP_IP_RATE_LIMIT',
      15 * 60
    );
  }

  // Cooldown & hourly cap are per phone number across all roles/purposes (anti SMS-pumping)
  const recentRows = await queryFn(
    `SELECT EXTRACT(EPOCH FROM (NOW() - created_at)) AS age_sec
     FROM otp_challenges WHERE phone = ? ORDER BY id DESC LIMIT 1`,
    [phone]
  );
  if (recentRows.length && cfg.otp.resendCooldownSeconds > 0) {
    const age = Number(recentRows[0].age_sec ?? Number.MAX_SAFE_INTEGER);
    if (age >= 0 && age < cfg.otp.resendCooldownSeconds) {
      const wait = cfg.otp.resendCooldownSeconds - age;
      throw rateLimitError(`Please wait ${wait}s before requesting another OTP.`, 'OTP_COOLDOWN', wait);
    }
  }

  const hourRows = await queryFn(
    `SELECT COUNT(*) AS cnt FROM otp_challenges
     WHERE phone = ? AND created_at >= NOW() - INTERVAL '1 hour'`,
    [phone]
  );
  if (Number(hourRows[0]?.cnt || 0) >= cfg.otp.maxSendsPerPhonePerHour) {
    throw rateLimitError(
      'Too many OTP requests for this mobile number. Please try again in an hour.',
      'OTP_PHONE_RATE_LIMIT',
      60 * 60
    );
  }
}

function assertBackendProvider(cfg) {
  const provider = cfg.otp?.provider || 'none';
  if (provider === 'supabase') {
    throw httpError(
      409,
      'Mobile OTP on this server is handled by Supabase Auth. Please refresh the page and try again.',
      'OTP_HANDLED_BY_SUPABASE'
    );
  }
  if (!isBackendOtpProvider(provider)) {
    throw httpError(
      503,
      'Mobile OTP is not configured on this server yet. Ask the administrator to set OTP_PROVIDER (see README).',
      'OTP_PROVIDER_UNAVAILABLE'
    );
  }
  return provider;
}

// ---------------------------------------------------------------------------
// Issue & verify
// ---------------------------------------------------------------------------

/**
 * Create a new OTP challenge and deliver the code by SMS (or print it in dev mode).
 */
export async function issueOtpChallenge({
  purpose,
  role,
  phone,
  userId = null,
  ipAddress,
  cfg = defaultEnv,
  queryFn = query,
  fetchFn = fetch,
  logger = console,
}) {
  const provider = assertBackendProvider(cfg);
  assertOtpPurpose(purpose);
  assertOtpRole(role);
  const cleanPhone = normalizeOtpPhone(phone);
  const ip = String(ipAddress || 'unknown').slice(0, 64);

  await enforceSendLimits({ phone: cleanPhone, ipAddress: ip, cfg, queryFn });

  let code = null;
  let codeHash = null;
  if (LOCAL_CODE_PROVIDERS.has(provider)) {
    code = generateOtpCode(cfg.otp.length);
    codeHash = hashOtpCode({ purpose, role, phone: cleanPhone, userId, code }, cfg.otp.secret);
  }

  // A new OTP supersedes any earlier unused OTP for the same flow & number
  await queryFn(
    `UPDATE otp_challenges SET consumed_at = NOW()
     WHERE purpose = ? AND role = ? AND phone = ? AND consumed_at IS NULL`,
    [purpose, role, cleanPhone]
  );
  const inserted = await queryFn(
    `INSERT INTO otp_challenges
       (purpose, role, phone, user_id, provider, code_hash, ip_address, attempts, max_attempts, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NOW() + (? * INTERVAL '1 second'))`,
    [purpose, role, cleanPhone, userId, provider, codeHash, ip, cfg.otp.maxAttempts, cfg.otp.ttlSeconds]
  );

  try {
    if (provider === 'fast2sms') {
      await sendFast2SmsOtp({ phone: cleanPhone, code, cfg, fetchFn });
    } else {
      logger.log(`[DEV OTP] ${purpose} code for ${role} +91 ${cleanPhone}: ${code} (no SMS sent)`);
    }
  } catch (err) {
    // Delivery failed: drop the challenge so the user can retry immediately
    await queryFn('DELETE FROM otp_challenges WHERE id = ?', [inserted.insertId]).catch(() => undefined);
    throw err;
  }

  return {
    ok: true,
    purpose,
    role,
    phone: cleanPhone,
    provider,
    otp_length: cfg.otp.length,
    expires_in_seconds: cfg.otp.ttlSeconds,
    resend_after_seconds: cfg.otp.resendCooldownSeconds,
    ...(provider === 'dev' ? { dev_otp: code } : {}),
  };
}

/**
 * Check a submitted OTP. On success the challenge is marked verified (but not yet consumed);
 * the caller must call `consumeOtpChallenge` inside the same DB transaction that performs the
 * account change, so a failed account change (e.g. duplicate email) never burns the OTP.
 * Wrong codes are counted and committed even though the caller's request fails.
 */
export async function verifyOtpChallenge({
  purpose,
  role,
  phone,
  userId = null,
  otp,
  cfg = defaultEnv,
  withTransactionFn = withTransaction,
  fetchFn = fetch,
}) {
  assertBackendProvider(cfg);
  assertOtpPurpose(purpose);
  assertOtpRole(role);
  const cleanPhone = normalizeOtpPhone(phone);
  const code = String(otp ?? '').trim();
  if (!/^\d{4,10}$/.test(code)) {
    throw httpError(400, `Please enter the ${cfg.otp.length}-digit OTP sent to your mobile.`, 'OTP_FORMAT_INVALID');
  }
  const codeHash = hashOtpCode({ purpose, role, phone: cleanPhone, userId, code }, cfg.otp.secret);

  const outcome = await withTransactionFn(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, user_id, provider, code_hash, attempts, max_attempts, verified_at,
              (expires_at <= NOW()) AS is_expired
       FROM otp_challenges
       WHERE purpose = ? AND role = ? AND phone = ? AND consumed_at IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [purpose, role, cleanPhone]
    );
    const challenge = rows[0];
    if (!challenge || Number(challenge.user_id || 0) !== Number(userId || 0)) {
      return {
        error: [400, 'No active OTP for this mobile number. Please request a new OTP.', 'OTP_NOT_FOUND'],
      };
    }

    const markUsed = () =>
      conn.execute('UPDATE otp_challenges SET consumed_at = NOW() WHERE id = ?', [challenge.id]);

    if (Number(challenge.is_expired)) {
      await markUsed();
      return { error: [400, 'This OTP has expired. Please request a new one.', 'OTP_EXPIRED'] };
    }
    if (Number(challenge.attempts) >= Number(challenge.max_attempts)) {
      await markUsed();
      return {
        error: [429, 'Too many incorrect attempts. Please request a new OTP.', 'OTP_TOO_MANY_ATTEMPTS'],
      };
    }

    let matched = false;
    if (challenge.code_hash) {
      matched = timingSafeHexEqual(codeHash, challenge.code_hash);
    }

    if (!matched) {
      const nextAttempts = Number(challenge.attempts) + 1;
      const exhausted = nextAttempts >= Number(challenge.max_attempts);
      await conn.execute(
        `UPDATE otp_challenges SET attempts = ?, consumed_at = CASE WHEN ? = 1 THEN NOW() ELSE consumed_at END WHERE id = ?`,
        [nextAttempts, exhausted ? 1 : 0, challenge.id]
      );
      if (exhausted) {
        return {
          error: [429, 'Too many incorrect attempts. Please request a new OTP.', 'OTP_TOO_MANY_ATTEMPTS'],
        };
      }
      const left = Number(challenge.max_attempts) - nextAttempts;
      return {
        error: [400, `Incorrect OTP. ${left} attempt${left === 1 ? '' : 's'} left.`, 'OTP_INVALID'],
      };
    }

    // Remember the approved code hash so a retried account action (e.g. after fixing a
    // duplicate email) can be re-verified locally.
    await conn.execute(
      `UPDATE otp_challenges
       SET verified_at = COALESCE(verified_at, NOW()), code_hash = COALESCE(code_hash, ?)
       WHERE id = ?`,
      [codeHash, challenge.id]
    );
    return { challengeId: challenge.id, phone: cleanPhone };
  });

  if (outcome.error) {
    const [status, message, code] = outcome.error;
    throw httpError(status, message, code);
  }
  return outcome;
}

/** Mark a verified challenge as used. Must run inside the transaction that applies the change. */
export async function consumeOtpChallenge(conn, challengeId) {
  const [result] = await conn.execute(
    `UPDATE otp_challenges SET consumed_at = NOW()
     WHERE id = ? AND consumed_at IS NULL AND verified_at IS NOT NULL`,
    [challengeId]
  );
  if (!result.affectedRows) {
    throw httpError(400, 'This OTP has already been used. Please request a new one.', 'OTP_ALREADY_USED');
  }
}

/** Housekeeping: drop OTP rows older than a day (they only matter for rate limiting). */
export async function purgeOldOtpChallenges(queryFn = query) {
  await queryFn(
    `DELETE FROM otp_challenges
     WHERE id IN (
       SELECT id FROM otp_challenges WHERE created_at < NOW() - INTERVAL '1 day' LIMIT 5000
     )`
  );
}
