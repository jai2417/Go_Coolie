// ARCHIVED LEGACY INTEGRATION (DISABLED) — See docs/integrations/MSG91_LEGACY.md
// Never import or invoke from active application code.

import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { env as defaultEnv } from '../config/env.js';
import { httpError, isValidIndianPhone, normalizePhone } from '../utils/helpers.js';

export const MSG91_VERIFY_ACCESS_TOKEN_URL =
  'https://control.msg91.com/api/v5/widget/verifyAccessToken';

export const WIDGET_CHALLENGE_TTL_SECONDS = 600; // 10 minutes
export const WIDGET_RESEND_COOLDOWN_SECONDS = 30;
export const WIDGET_MAX_PER_PHONE_PER_HOUR = 5;
export const WIDGET_MAX_PER_IP_PER_15M = 15;
export const WIDGET_MAX_ATTEMPTS = 5;

export function isMsg91WidgetConfigured(cfg = defaultEnv) {
  return Boolean(
    cfg.msg91Widget?.widgetId &&
      cfg.msg91Widget?.widgetToken &&
      cfg.msg91Widget?.authKey
  );
}

export function getWidgetClientConfig(cfg = defaultEnv) {
  const enabled = isMsg91WidgetConfigured(cfg);
  return {
    enabled,
    widgetId: enabled ? cfg.msg91Widget.widgetId : '',
    tokenAuth: enabled ? cfg.msg91Widget.widgetToken : '',
  };
}

export function hashWidgetAccessToken(accessToken) {
  return crypto
    .createHash('sha256')
    .update(String(accessToken || '').trim())
    .digest('hex');
}

/**
 * Call official MSG91 verifyAccessToken API using server-side authkey only.
 */
export async function verifyWidgetAccessTokenWithMsg91(
  accessToken,
  cfg = defaultEnv,
  fetchFn = fetch
) {
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(400, 'MSG91 verification access token is required', 'ACCESS_TOKEN_REQUIRED');
  }
  if (!cfg.msg91Widget?.authKey) {
    throw httpError(
      503,
      'Mobile OTP verification is not configured on the server yet.',
      'MSG91_UNCONFIGURED'
    );
  }

  let resp;
  try {
    resp = await fetchFn(MSG91_VERIFY_ACCESS_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        authkey: cfg.msg91Widget.authKey,
        'access-token': cleanToken,
      }),
    });
  } catch {
    throw httpError(502, 'Unable to reach MSG91 verification service', 'MSG91_NETWORK_ERROR');
  }

  let data = {};
  try {
    data = await resp.json();
  } catch {
    data = {};
  }

  const msgType = String(data?.type || '').toLowerCase();
  if (!resp.ok || msgType !== 'success') {
    throw httpError(
      401,
      'Mobile OTP verification could not be confirmed by MSG91',
      'MSG91_VERIFICATION_FAILED'
    );
  }

  // Extract identifier if MSG91 includes it in response payload
  const rawIdentifier =
    data?.data?.mobile ||
    data?.mobile ||
    data?.identifier ||
    (typeof data?.message === 'string' && /^\+?\d{10,13}$/.test(data.message.trim())
      ? data.message.trim()
      : null);

  return {
    verified: true,
    verifiedPhone: rawIdentifier ? normalizePhone(rawIdentifier) : null,
  };
}

/**
 * Create a server-side pending verification challenge bound to the authenticated user & phone.
 * Designed to be shared by both Web SDK and future Android/iOS mobile clients.
 */
export async function startMobileVerificationChallenge({
  role,
  userId,
  phone,
  ipAddress,
  cfg = defaultEnv,
  queryFn = query,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Mobile verification is only available for customer or worker');
  }
  if (!isMsg91WidgetConfigured(cfg)) {
    throw httpError(
      503,
      'Mobile OTP verification is not configured yet. Please contact support or set MSG91 credentials.',
      'MSG91_UNCONFIGURED'
    );
  }
  if (!isValidIndianPhone(phone)) {
    throw httpError(400, 'Please enter a valid 10-digit Indian mobile number starting with 6-9');
  }
  const cleanPhone = normalizePhone(phone);
  const table = role === 'worker' ? 'workers' : 'customers';

  const dup = await queryFn(
    `SELECT id FROM ${table} WHERE phone = ? AND id <> ? LIMIT 1`,
    [cleanPhone, userId]
  );
  if (dup.length) {
    throw httpError(
      409,
      'This mobile number is already registered with another account',
      'PHONE_ALREADY_IN_USE'
    );
  }

  // Per-IP burst limit (15 / 15m)
  const ipRows = await queryFn(
    `SELECT COUNT(*) AS cnt FROM mobile_verification_challenges
     WHERE ip_address = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 15 MINUTE)`,
    [ipAddress]
  );
  if (Number(ipRows[0]?.cnt || 0) >= WIDGET_MAX_PER_IP_PER_15M) {
    throw httpError(
      429,
      'Too many verification requests from this network. Please wait 15 minutes.',
      'OTP_IP_RATE_LIMIT'
    );
  }

  // Per-user resend cooldown (30s)
  const recentRows = await queryFn(
    `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_sec
     FROM mobile_verification_challenges
     WHERE role = ? AND user_id = ?
     ORDER BY id DESC LIMIT 1`,
    [role, userId]
  );
  if (recentRows.length) {
    const age = Number(recentRows[0].age_sec ?? 999);
    if (age >= 0 && age < WIDGET_RESEND_COOLDOWN_SECONDS) {
      const wait = WIDGET_RESEND_COOLDOWN_SECONDS - age;
      const err = httpError(429, `Please wait ${wait}s before requesting another OTP.`, 'OTP_COOLDOWN');
      err.retryAfter = wait;
      throw err;
    }
  }

  // Per-phone hourly limit (5 / 60m)
  const phoneRows = await queryFn(
    `SELECT COUNT(*) AS cnt FROM mobile_verification_challenges
     WHERE phone = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 60 MINUTE)`,
    [cleanPhone]
  );
  if (Number(phoneRows[0]?.cnt || 0) >= WIDGET_MAX_PER_PHONE_PER_HOUR) {
    throw httpError(
      429,
      'Too many OTP verification requests for this mobile number. Try again later.',
      'OTP_PHONE_RATE_LIMIT'
    );
  }

  await queryFn(
    `UPDATE mobile_verification_challenges
     SET consumed_at = NOW()
     WHERE role = ? AND user_id = ? AND consumed_at IS NULL`,
    [role, userId]
  );

  await queryFn(
    `INSERT INTO mobile_verification_challenges
     (role, user_id, phone, ip_address, attempts, max_attempts, expires_at)
     VALUES (?, ?, ?, ?, 0, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [role, userId, cleanPhone, ipAddress, WIDGET_MAX_ATTEMPTS, WIDGET_CHALLENGE_TTL_SECONDS]
  );

  return {
    ok: true,
    phone: cleanPhone,
    identifier: `91${cleanPhone}`,
    cooldown_seconds: WIDGET_RESEND_COOLDOWN_SECONDS,
    expires_in_seconds: WIDGET_CHALLENGE_TTL_SECONDS,
  };
}

/**
 * Verify MSG91 access token server-side, prevent token replay, bind to pending challenge,
 * and persist mobile_verified = 1 in MySQL.
 */
export async function completeMobileVerification({
  role,
  userId,
  accessToken,
  phoneFromRequest = null,
  cfg = defaultEnv,
  withTransactionFn = withTransaction,
  verifyWithMsg91Fn = verifyWidgetAccessTokenWithMsg91,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Invalid account role');
  }
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(400, 'MSG91 access token is required', 'ACCESS_TOKEN_REQUIRED');
  }

  const tokenHash = hashWidgetAccessToken(cleanToken);
  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    const [challenges] = await conn.execute(
      `SELECT id, phone, attempts, max_attempts, (expires_at <= NOW()) AS is_expired
       FROM mobile_verification_challenges
       WHERE role = ? AND user_id = ? AND consumed_at IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [role, userId]
    );

    if (!challenges.length) {
      throw httpError(
        400,
        'No active mobile verification session found. Please request OTP again.',
        'CHALLENGE_NOT_FOUND'
      );
    }

    const challenge = challenges[0];
    if (Boolean(challenge.is_expired) || Number(challenge.attempts) >= Number(challenge.max_attempts)) {
      await conn.execute(
        'UPDATE mobile_verification_challenges SET consumed_at = NOW() WHERE id = ?',
        [challenge.id]
      );
      throw httpError(401, 'Verification session expired. Please request a new OTP.', 'CHALLENGE_EXPIRED');
    }

    if (phoneFromRequest) {
      const normalizedReqPhone = normalizePhone(phoneFromRequest);
      if (!normalizedReqPhone || normalizedReqPhone !== challenge.phone) {
        await conn.execute(
          'UPDATE mobile_verification_challenges SET attempts = attempts + 1 WHERE id = ?',
          [challenge.id]
        );
        throw httpError(
          400,
          'Mobile number does not match the active verification request',
          'PHONE_MISMATCH'
        );
      }
    }

    // Prevent token replay across users or duplicate requests
    const [replayRows] = await conn.execute(
      'SELECT id FROM verified_msg91_tokens WHERE token_hash = ? LIMIT 1 FOR UPDATE',
      [tokenHash]
    );
    if (replayRows.length) {
      throw httpError(409, 'This OTP verification token has already been used', 'TOKEN_REPLAY');
    }

    let msg91Result;
    try {
      msg91Result = await verifyWithMsg91Fn(cleanToken, cfg);
    } catch (err) {
      await conn.execute(
        `UPDATE mobile_verification_challenges
         SET attempts = attempts + 1,
             consumed_at = IF(attempts + 1 >= max_attempts, NOW(), consumed_at)
         WHERE id = ?`,
        [challenge.id]
      );
      throw err;
    }

    if (msg91Result?.verifiedPhone && msg91Result.verifiedPhone !== challenge.phone) {
      await conn.execute(
        'UPDATE mobile_verification_challenges SET attempts = attempts + 1 WHERE id = ?',
        [challenge.id]
      );
      throw httpError(
        403,
        'Verified mobile number does not match your pending mobile number',
        'PHONE_MISMATCH'
      );
    }

    // Check uniqueness again inside transaction before updating user row
    const [dup] = await conn.execute(
      `SELECT id FROM ${table} WHERE phone = ? AND id <> ? LIMIT 1`,
      [challenge.phone, userId]
    );
    if (dup.length) {
      throw httpError(
        409,
        'This mobile number is already registered with another account',
        'PHONE_ALREADY_IN_USE'
      );
    }

    await conn.execute(
      `INSERT INTO verified_msg91_tokens (token_hash, role, user_id, phone)
       VALUES (?, ?, ?, ?)`,
      [tokenHash, role, userId, challenge.phone]
    );

    await conn.execute(
      `UPDATE mobile_verification_challenges
       SET attempts = attempts + 1, consumed_at = NOW()
       WHERE id = ?`,
      [challenge.id]
    );

    await conn.execute(
      `UPDATE ${table}
       SET phone = ?, mobile_verified = 1, mobile_verified_at = NOW()
       WHERE id = ?`,
      [challenge.phone, userId]
    );

    const [updatedRows] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [userId]);
    const userRow = { ...updatedRows[0], role };
    delete userRow.password_hash;
    return userRow;
  });
}

/**
 * Verify MSG91 widget access-token on login and sign in or create the Customer/Worker row.
 * Prevents token replay via verified_msg91_tokens and marks mobile_verified = 1.
 */
export async function loginOrRegisterWithMsg91Widget({
  role,
  phone,
  accessToken,
  fullName = null,
  cfg = defaultEnv,
  withTransactionFn = withTransaction,
  verifyWithMsg91Fn = verifyWidgetAccessTokenWithMsg91,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'OTP login is only available for customer or worker');
  }
  if (!isValidIndianPhone(phone)) {
    throw httpError(400, 'Please enter a valid 10-digit Indian mobile number starting with 6-9');
  }
  const cleanPhone = normalizePhone(phone);
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(400, 'MSG91 verification access token is required', 'ACCESS_TOKEN_REQUIRED');
  }

  const msg91Result = await verifyWithMsg91Fn(cleanToken, cfg);
  if (msg91Result?.verifiedPhone && msg91Result.verifiedPhone !== cleanPhone) {
    throw httpError(403, 'Verified mobile number does not match requested number', 'PHONE_MISMATCH');
  }

  const tokenHash = hashWidgetAccessToken(cleanToken);
  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    const [replayRows] = await conn.execute(
      'SELECT id FROM verified_msg91_tokens WHERE token_hash = ? LIMIT 1 FOR UPDATE',
      [tokenHash]
    );
    if (replayRows.length) {
      throw httpError(409, 'This OTP verification token has already been used', 'TOKEN_REPLAY');
    }

    const [existing] = await conn.execute(
      `SELECT * FROM ${table} WHERE phone = ? LIMIT 1 FOR UPDATE`,
      [cleanPhone]
    );

    let userRow;
    if (existing.length) {
      if (!existing[0].is_active) {
        throw httpError(403, 'This account has been deactivated by admin');
      }
      await conn.execute(
        `UPDATE ${table}
         SET mobile_verified = 1,
             mobile_verified_at = COALESCE(mobile_verified_at, NOW())
         WHERE id = ?`,
        [existing[0].id]
      );
      const [refreshed] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
        existing[0].id,
      ]);
      userRow = refreshed[0];
    } else {
      const displayName =
        String(fullName || '').trim().slice(0, 120) ||
        (role === 'worker' ? 'GoCoolie Partner' : 'GoCoolie Customer');
      const [insertRes] = await conn.execute(
        `INSERT INTO ${table} (full_name, phone, mobile_verified, mobile_verified_at)
         VALUES (?, ?, 1, NOW())`,
        [displayName, cleanPhone]
      );
      const [created] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
        insertRes.insertId,
      ]);
      userRow = created[0];
    }

    await conn.execute(
      `INSERT INTO verified_msg91_tokens (token_hash, role, user_id, phone)
       VALUES (?, ?, ?, ?)`,
      [tokenHash, role, userRow.id, cleanPhone]
    );

    const safeUser = { ...userRow, role };
    delete safeUser.password_hash;
    return safeUser;
  });
}
