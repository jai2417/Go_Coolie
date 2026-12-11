import crypto from 'crypto';
import { withTransaction } from '../config/db.js';
import { cleanStr, httpError, isValidIndianPhone } from '../utils/helpers.js';
import { sanitizeSyncedUserRow } from './supabasePhone.js';

export const ALLOWED_PHONE_EMAIL_HOSTS = new Set(['user.phone.email']);
export const MAX_PHONE_EMAIL_RESPONSE_BYTES = 64 * 1024; // 64 KB
export const PHONE_EMAIL_FETCH_TIMEOUT_MS = 8000;

/**
 * Strictly validate user_json_url to prevent SSRF, HTTP downgrade, credentials-in-URL,
 * and redirects to arbitrary hosts.
 */
export function validatePhoneEmailUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input || input.length > 1024) {
    throw httpError(400, 'A valid Phone.Email verification URL is required', 'INVALID_VERIFICATION_URL');
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw httpError(400, 'Malformed Phone.Email verification URL', 'INVALID_VERIFICATION_URL');
  }

  if (parsed.protocol !== 'https:') {
    throw httpError(400, 'Verification URL must use HTTPS', 'INVALID_VERIFICATION_URL');
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, 'Verification URL must not contain credentials', 'INVALID_VERIFICATION_URL');
  }
  if (parsed.port && parsed.port !== '443') {
    throw httpError(400, 'Verification URL uses a disallowed port', 'INVALID_VERIFICATION_URL');
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_PHONE_EMAIL_HOSTS.has(host)) {
    throw httpError(400, 'Untrusted Phone.Email verification host', 'UNTRUSTED_VERIFICATION_HOST');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw httpError(400, 'Verification URL path is invalid', 'INVALID_VERIFICATION_URL');
  }

  return parsed.toString();
}

export function normalizeCountryCode(rawCode) {
  const digits = String(rawCode || '').replace(/\D/g, '');
  if (!digits || digits.length > 4) return null;
  return `+${digits}`;
}

export function normalizeVerifiedPhone(countryCode, rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (countryCode === '+91') {
    if (!isValidIndianPhone(digits)) return null;
    return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  }
  if (digits.length < 7 || digits.length > 15) return null;
  return digits;
}

/**
 * Fetch and parse verified phone metadata from Phone.Email's user_json_url.
 */
export async function fetchPhoneEmailProfile(userJsonUrl, fetchFn = fetch) {
  const safeUrl = validatePhoneEmailUrl(userJsonUrl);

  let resp;
  try {
    resp = await fetchFn(safeUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(PHONE_EMAIL_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw httpError(502, 'Unable to reach Phone.Email verification service', 'PHONE_EMAIL_NETWORK_ERROR');
  }

  if (resp.status >= 300 && resp.status < 400) {
    throw httpError(400, 'Unexpected redirect from verification URL', 'UNTRUSTED_REDIRECT');
  }
  if (!resp.ok) {
    throw httpError(401, 'Phone.Email verification response could not be confirmed', 'PHONE_EMAIL_INVALID');
  }

  const contentLength = Number(resp.headers?.get?.('content-length') || 0);
  if (contentLength > MAX_PHONE_EMAIL_RESPONSE_BYTES) {
    throw httpError(502, 'Verification payload exceeded size limit', 'RESPONSE_TOO_LARGE');
  }

  const rawText = await resp.text();
  if (Buffer.byteLength(rawText, 'utf8') > MAX_PHONE_EMAIL_RESPONSE_BYTES) {
    throw httpError(502, 'Verification payload exceeded size limit', 'RESPONSE_TOO_LARGE');
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw httpError(502, 'Invalid JSON returned by Phone.Email', 'INVALID_VERIFICATION_PAYLOAD');
  }

  const countryCode = normalizeCountryCode(data?.user_country_code);
  const phoneNumber = countryCode ? normalizeVerifiedPhone(countryCode, data?.user_phone_number) : null;
  if (!countryCode || !phoneNumber) {
    throw httpError(
      400,
      'Phone.Email did not return a valid mobile number and country code',
      'INVALID_VERIFIED_PHONE'
    );
  }

  return {
    safeUrl,
    countryCode,
    phoneNumber,
    firstName: String(data?.user_first_name || '').trim().slice(0, 80),
    lastName: String(data?.user_last_name || '').trim().slice(0, 80),
  };
}

/**
 * Verify Phone.Email JSON URL, guard against URL replay and duplicate phone ownership,
 * and persist verified phone + country code to the authenticated customer/worker record.
 */
export async function verifyPhoneEmailAndPersist({
  role,
  userId,
  userJsonUrl,
  withTransactionFn = withTransaction,
  fetchFn = fetch,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Phone verification is only available for customer or worker accounts');
  }

  const profile = await fetchPhoneEmailProfile(userJsonUrl, fetchFn);
  const urlHash = crypto.createHash('sha256').update(profile.safeUrl).digest('hex');
  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    const [replayRows] = await conn.execute(
      'SELECT id FROM verified_phone_email_urls WHERE url_hash = ? LIMIT 1 FOR UPDATE',
      [urlHash]
    );
    if (replayRows.length) {
      throw httpError(409, 'This Phone.Email verification link has already been used', 'VERIFICATION_REPLAY');
    }

    const [userRows] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1 FOR UPDATE`, [
      userId,
    ]);
    if (!userRows.length || !userRows[0].is_active) {
      throw httpError(404, 'Account not found or inactive');
    }

    const [dupRows] = await conn.execute(
      `SELECT id FROM ${table} WHERE phone = ? AND id <> ? LIMIT 1`,
      [profile.phoneNumber, userId]
    );
    if (dupRows.length) {
      throw httpError(
        409,
        'This mobile number is already linked to another account',
        'PHONE_ALREADY_IN_USE'
      );
    }

    await conn.execute(
      `INSERT INTO verified_phone_email_urls (url_hash, role, user_id, country_code, phone)
       VALUES (?, ?, ?, ?, ?)`,
      [urlHash, role, userId, profile.countryCode, profile.phoneNumber]
    );

    await conn.execute(
      `UPDATE ${table}
       SET phone_country_code = ?,
           phone = ?,
           mobile_verified = 1,
           mobile_verified_at = NOW()
       WHERE id = ?`,
      [profile.countryCode, profile.phoneNumber, userId]
    );

    const [updatedRows] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
      userId,
    ]);
    return {
      user: sanitizeSyncedUserRow(updatedRows[0], role),
      country_code: profile.countryCode,
      phone: profile.phoneNumber,
    };
  });
}

/**
 * Authenticate (login or register) a customer or worker using Phone.Email's verified
 * user_json_url, with SSRF host pinning and single-use replay protection.
 */
export async function loginOrRegisterWithPhoneEmail({
  role = 'customer',
  userJsonUrl,
  fullName = null,
  withTransactionFn = withTransaction,
  fetchFn = fetch,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Role must be customer or worker', 'INVALID_ROLE');
  }

  const profile = await fetchPhoneEmailProfile(userJsonUrl, fetchFn);
  const urlHash = crypto.createHash('sha256').update(profile.safeUrl).digest('hex');
  const table = role === 'worker' ? 'workers' : 'customers';
  const defaultDisplay =
    cleanStr(fullName, 120) ||
    cleanStr([profile.firstName, profile.lastName].filter(Boolean).join(' '), 120) ||
    `${role === 'worker' ? 'Partner' : 'Customer'} ${profile.phoneNumber.slice(-4)}`;

  return await withTransactionFn(async (conn) => {
    const [replayRows] = await conn.execute(
      'SELECT id FROM verified_phone_email_urls WHERE url_hash = ? LIMIT 1 FOR UPDATE',
      [urlHash]
    );
    if (replayRows.length) {
      throw httpError(409, 'This Phone.Email verification link has already been used', 'VERIFICATION_REPLAY');
    }

    const [existingRows] = await conn.execute(
      `SELECT * FROM ${table} WHERE phone = ? LIMIT 1 FOR UPDATE`,
      [profile.phoneNumber]
    );

    let userId;
    let isNewUser = false;

    if (existingRows.length) {
      const existing = existingRows[0];
      if (!existing.is_active) {
        throw httpError(403, 'This account has been deactivated by admin', 'ACCOUNT_INACTIVE');
      }
      userId = existing.id;
      await conn.execute(
        `UPDATE ${table}
         SET phone_country_code = ?,
             mobile_verified = 1,
             mobile_verified_at = COALESCE(mobile_verified_at, NOW()),
             full_name = CASE WHEN full_name = '' THEN ? ELSE full_name END
         WHERE id = ?`,
        [profile.countryCode, defaultDisplay, userId]
      );
    } else {
      isNewUser = true;
      const [inserted] = await conn.execute(
        `INSERT INTO ${table}
           (full_name, phone, phone_country_code, mobile_verified, mobile_verified_at)
         VALUES (?, ?, ?, 1, NOW())`,
        [defaultDisplay, profile.phoneNumber, profile.countryCode]
      );
      userId = inserted.insertId;
    }

    await conn.execute(
      `INSERT INTO verified_phone_email_urls (url_hash, role, user_id, country_code, phone)
       VALUES (?, ?, ?, ?, ?)`,
      [urlHash, role, userId, profile.countryCode, profile.phoneNumber]
    );

    const [finalRows] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [userId]);
    return {
      user: sanitizeSyncedUserRow(finalRows[0], role),
      country_code: profile.countryCode,
      phone: profile.phoneNumber,
      isNewUser,
    };
  });
}
