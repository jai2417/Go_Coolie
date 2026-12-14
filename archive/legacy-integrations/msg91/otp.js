// ARCHIVED LEGACY INTEGRATION (DISABLED) — See docs/integrations/MSG91_LEGACY.md
// Never import or invoke from active application code.

import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { env as defaultEnv } from '../config/env.js';
import { httpError } from '../utils/helpers.js';

export const OTP_TTL_SECONDS = 300;
export const OTP_RESEND_COOLDOWN_SECONDS = 30;
export const OTP_MAX_PER_PHONE_PER_HOUR = 5;
export const OTP_MAX_PER_IP_PER_15M = 15;
export const OTP_MAX_ATTEMPTS = 5;

export function generateOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashOtpCode(role, phone, code, secret) {
  return crypto
    .createHmac('sha256', String(secret || ''))
    .update(`${role}:${phone}:${String(code)}`)
    .digest('hex');
}

export function verifyOtpHash(role, phone, code, expectedHash, secret) {
  const actual = hashOtpCode(role, phone, code, secret);
  const bufA = Buffer.from(actual, 'hex');
  const bufB = Buffer.from(String(expectedHash || ''), 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isSmsProviderConfigured(cfg = defaultEnv) {
  const hasMsg91 = Boolean(cfg.sms?.msg91AuthKey && cfg.sms?.msg91TemplateId);
  const hasTwilio = Boolean(
    cfg.sms?.twilioAccountSid && cfg.sms?.twilioAuthToken && cfg.sms?.twilioFromNumber
  );
  return hasMsg91 || hasTwilio;
}

export function isPhoneOtpEnabled(cfg = defaultEnv) {
  return isSmsProviderConfigured(cfg) || Boolean(!cfg.isProduction && cfg.allowDevOtp);
}

export async function deliverSmsOtp(phone, code, cfg = defaultEnv, fetchFn = fetch) {
  if (cfg.sms?.msg91AuthKey && cfg.sms?.msg91TemplateId) {
    const resp = await fetchFn('https://control.msg91.com/api/v5/otp', {
      method: 'POST',
      headers: {
        authkey: cfg.sms.msg91AuthKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        template_id: cfg.sms.msg91TemplateId,
        mobile: `91${phone}`,
        otp: code,
      }),
    });
    if (!resp.ok) {
      throw httpError(502, 'Unable to deliver OTP via SMS provider', 'SMS_DELIVERY_FAILED');
    }
    return { provider: 'msg91' };
  }

  if (cfg.sms?.twilioAccountSid && cfg.sms?.twilioAuthToken && cfg.sms?.twilioFromNumber) {
    const body = new URLSearchParams({
      To: `+91${phone}`,
      From: cfg.sms.twilioFromNumber,
      Body: `Your Go Coolie verification code is ${code}. Valid for 5 minutes. Do not share it with anyone.`,
    });
    const auth = Buffer.from(`${cfg.sms.twilioAccountSid}:${cfg.sms.twilioAuthToken}`).toString('base64');
    const resp = await fetchFn(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sms.twilioAccountSid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      }
    );
    if (!resp.ok) {
      throw httpError(502, 'Unable to deliver OTP via SMS provider', 'SMS_DELIVERY_FAILED');
    }
    return { provider: 'twilio' };
  }

  if (!cfg.isProduction && cfg.allowDevOtp) {
    return { provider: 'dev_mode', devOtp: code };
  }

  throw httpError(
    503,
    'Phone OTP sign-in is currently unavailable because no SMS provider is configured. Please use Email or Google sign-in.',
    'SMS_PROVIDER_UNCONFIGURED'
  );
}

export async function issueOtpChallenge({
  role,
  phone,
  ipAddress,
  cfg = defaultEnv,
  queryFn = query,
  deliverFn = deliverSmsOtp,
}) {
  if (!isPhoneOtpEnabled(cfg)) {
    throw httpError(
      503,
      'Phone OTP sign-in is currently unavailable because no SMS provider is configured. Please use Email or Google sign-in.',
      'SMS_PROVIDER_UNCONFIGURED'
    );
  }

  // Per-IP rate limit (15 sends per 15 minutes)
  const ipRows = await queryFn(
    `SELECT COUNT(*) AS cnt FROM otp_challenges
     WHERE ip_address = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 15 MINUTE)`,
    [ipAddress]
  );
  if (Number(ipRows[0]?.cnt || 0) >= OTP_MAX_PER_IP_PER_15M) {
    throw httpError(429, 'Too many OTP requests from this network. Please wait 15 minutes.', 'OTP_IP_RATE_LIMIT');
  }

  // Per-phone resend cooldown (30 seconds)
  const recentRows = await queryFn(
    `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_sec
     FROM otp_challenges
     WHERE role = ? AND phone = ?
     ORDER BY id DESC LIMIT 1`,
    [role, phone]
  );
  if (recentRows.length) {
    const age = Number(recentRows[0].age_sec ?? 999);
    if (age >= 0 && age < OTP_RESEND_COOLDOWN_SECONDS) {
      const wait = OTP_RESEND_COOLDOWN_SECONDS - age;
      const err = httpError(429, `Please wait ${wait}s before requesting another OTP.`, 'OTP_COOLDOWN');
      err.retryAfter = wait;
      throw err;
    }
  }

  // Per-phone hourly limit (5 sends per 60 minutes)
  const phoneHourRows = await queryFn(
    `SELECT COUNT(*) AS cnt FROM otp_challenges
     WHERE role = ? AND phone = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 60 MINUTE)`,
    [role, phone]
  );
  if (Number(phoneHourRows[0]?.cnt || 0) >= OTP_MAX_PER_PHONE_PER_HOUR) {
    throw httpError(429, 'Too many OTP requests for this mobile number. Try again later.', 'OTP_PHONE_RATE_LIMIT');
  }

  const code = generateOtpCode();
  const codeHash = hashOtpCode(role, phone, code, cfg.jwtSecret);

  const delivery = await deliverFn(phone, code, cfg);

  // Invalidate older unconsumed challenges and insert new hashed challenge
  await queryFn(
    `UPDATE otp_challenges SET consumed_at = NOW() WHERE role = ? AND phone = ? AND consumed_at IS NULL`,
    [role, phone]
  );
  await queryFn(
    `INSERT INTO otp_challenges (role, phone, code_hash, ip_address, attempts, max_attempts, expires_at)
     VALUES (?, ?, ?, ?, 0, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [role, phone, codeHash, ipAddress, OTP_MAX_ATTEMPTS, OTP_TTL_SECONDS]
  );

  return {
    ok: true,
    sms_provider: delivery.provider,
    expires_in_seconds: OTP_TTL_SECONDS,
    ...(!cfg.isProduction && cfg.allowDevOtp && delivery.devOtp ? { dev_otp: delivery.devOtp } : {}),
  };
}

export async function verifyOtpChallenge({
  role,
  phone,
  otp,
  cfg = defaultEnv,
  withTransactionFn = withTransaction,
}) {
  const cleanOtp = String(otp || '').trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    throw httpError(401, 'Invalid or expired 6-digit OTP', 'OTP_INVALID');
  }

  return await withTransactionFn(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, code_hash, attempts, max_attempts,
              (expires_at <= NOW()) AS is_expired
       FROM otp_challenges
       WHERE role = ? AND phone = ? AND consumed_at IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [role, phone]
    );

    if (!rows.length) {
      throw httpError(401, 'Invalid or expired 6-digit OTP', 'OTP_INVALID');
    }

    const challenge = rows[0];
    if (Boolean(challenge.is_expired) || Number(challenge.attempts) >= Number(challenge.max_attempts)) {
      await conn.execute('UPDATE otp_challenges SET consumed_at = NOW() WHERE id = ?', [challenge.id]);
      throw httpError(401, 'Invalid or expired 6-digit OTP', 'OTP_INVALID');
    }

    const matched = verifyOtpHash(role, phone, cleanOtp, challenge.code_hash, cfg.jwtSecret);
    if (!matched) {
      const nextAttempts = Number(challenge.attempts) + 1;
      const exhaust = nextAttempts >= Number(challenge.max_attempts);
      await conn.execute(
        `UPDATE otp_challenges
         SET attempts = ?, consumed_at = IF(?, NOW(), consumed_at)
         WHERE id = ?`,
        [nextAttempts, exhaust ? 1 : 0, challenge.id]
      );
      throw httpError(401, 'Invalid or expired 6-digit OTP', 'OTP_INVALID');
    }

    const [updateRes] = await conn.execute(
      `UPDATE otp_challenges SET attempts = attempts + 1, consumed_at = NOW()
       WHERE id = ? AND consumed_at IS NULL`,
      [challenge.id]
    );
    if (!updateRes.affectedRows) {
      throw httpError(401, 'Invalid or expired 6-digit OTP', 'OTP_INVALID');
    }

    return true;
  });
}
