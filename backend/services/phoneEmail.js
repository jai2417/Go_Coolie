import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { withTransaction } from '../config/db.js';
import { cleanStr, httpError, isValidIndianPhone } from '../utils/helpers.js';
import { sanitizeSyncedUserRow } from './supabasePhone.js';
import { claimVerifiedPhone } from './phoneAccounts.js';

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
  fullName = null,
  withTransactionFn = withTransaction,
  fetchFn = fetch,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Phone verification is only available for customer or worker accounts');
  }

  const profile = await fetchPhoneEmailProfile(userJsonUrl, fetchFn);
  const urlHash = crypto.createHash('sha256').update(profile.safeUrl).digest('hex');
  const table = role === 'worker' ? 'workers' : 'customers';
  const cleanOptionalName = cleanStr(fullName, 120) || null;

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

    // Verified elsewhere -> 409; an unverified copy on another account is released
    await claimVerifiedPhone(conn, table, profile.phoneNumber, userId);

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
           mobile_verified_at = NOW(),
           full_name = COALESCE(?, full_name)
       WHERE id = ?`,
      [profile.countryCode, profile.phoneNumber, cleanOptionalName, userId]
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
  cityArea = null,
  primaryServiceSlug = null,
  customProfession = null,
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
      if (role === 'worker') {
        const cleanCity = cleanStr(cityArea, 160) || null;
        const cleanSlug = cleanStr(primaryServiceSlug, 64)?.toLowerCase() || 'other';
        const cleanCustom = cleanSlug === 'other' ? cleanStr(customProfession, 120) || null : null;
        const [inserted] = await conn.execute(
          `INSERT INTO workers
             (full_name, phone, phone_country_code, mobile_verified, mobile_verified_at,
              city_area, primary_service_slug, custom_profession)
           VALUES (?, ?, ?, 1, NOW(), ?, ?, ?)`,
          [defaultDisplay, profile.phoneNumber, profile.countryCode, cleanCity, cleanSlug, cleanCustom]
        );
        userId = inserted.insertId;
        await conn.execute(
          `INSERT IGNORE INTO worker_services (worker_id, service_id, quoted_rate, is_active)
           SELECT ?, id, 350.00, 1 FROM services WHERE slug = ? LIMIT 1`,
          [userId, cleanSlug]
        );
      } else {
        const [inserted] = await conn.execute(
          `INSERT INTO customers
             (full_name, phone, phone_country_code, mobile_verified, mobile_verified_at)
           VALUES (?, ?, ?, 1, NOW())`,
          [defaultDisplay, profile.phoneNumber, profile.countryCode]
        );
        userId = inserted.insertId;
      }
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

/**
 * Create a new email/password customer or worker account ONLY AFTER mobile number ownership
 * is verified via Phone.Email's user_json_url. Phone.Email verifies the mobile number (not email).
 */
export async function registerWithPhoneEmail({
  role = 'customer',
  userJsonUrl,
  fullName,
  email,
  password,
  cityArea = null,
  primaryServiceSlug = 'other',
  customProfession = null,
  withTransactionFn = withTransaction,
  fetchFn = fetch,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Registration is only permitted for customer or worker roles', 'INVALID_ROLE');
  }

  const cleanName = cleanStr(fullName, 120);
  const cleanEmail = cleanStr(email, 191).toLowerCase();
  const cleanPassword = String(password || '');

  if (!cleanName) throw httpError(400, 'Full name is required');
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw httpError(400, 'Valid email address is required');
  }
  if (cleanPassword.length < 6) {
    throw httpError(400, 'Password must be at least 6 characters');
  }

  const cleanSlug = cleanStr(primaryServiceSlug, 64)?.toLowerCase() || 'other';
  const cleanCustom = cleanSlug === 'other' ? cleanStr(customProfession, 120) || null : null;
  if (role === 'worker' && cleanSlug === 'other' && !cleanCustom) {
    throw httpError(400, 'Please specify your custom profession');
  }

  const profile = await fetchPhoneEmailProfile(userJsonUrl, fetchFn);
  const urlHash = crypto.createHash('sha256').update(profile.safeUrl).digest('hex');
  const passwordHash = await bcrypt.hash(cleanPassword, 10);
  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    const [replayRows] = await conn.execute(
      'SELECT id FROM verified_phone_email_urls WHERE url_hash = ? LIMIT 1 FOR UPDATE',
      [urlHash]
    );
    if (replayRows.length) {
      throw httpError(409, 'This Phone.Email verification link has already been used', 'VERIFICATION_REPLAY');
    }

    const [dupEmail] = await conn.execute(
      `SELECT id FROM ${table} WHERE email = ? LIMIT 1 FOR UPDATE`,
      [cleanEmail]
    );
    if (dupEmail.length) {
      throw httpError(409, 'An account with this email already exists', 'EMAIL_ALREADY_IN_USE');
    }

    await claimVerifiedPhone(conn, table, profile.phoneNumber, 0);

    let insertId;
    if (role === 'worker') {
      const [ins] = await conn.execute(
        `INSERT INTO workers
           (email, password_hash, full_name, phone, phone_country_code, mobile_verified, mobile_verified_at,
            city_area, primary_service_slug, custom_profession)
         VALUES (?, ?, ?, ?, ?, 1, NOW(), ?, ?, ?)`,
        [
          cleanEmail,
          passwordHash,
          cleanName,
          profile.phoneNumber,
          profile.countryCode,
          cleanStr(cityArea, 160) || null,
          cleanSlug,
          cleanCustom,
        ]
      );
      insertId = ins.insertId;
      await conn.execute(
        `INSERT IGNORE INTO worker_services (worker_id, service_id, quoted_rate, is_active)
         SELECT ?, id, 350.00, 1 FROM services WHERE slug = ? LIMIT 1`,
        [insertId, cleanSlug]
      );
    } else {
      const [ins] = await conn.execute(
        `INSERT INTO customers
           (email, password_hash, full_name, phone, phone_country_code, mobile_verified, mobile_verified_at)
         VALUES (?, ?, ?, ?, ?, 1, NOW())`,
        [cleanEmail, passwordHash, cleanName, profile.phoneNumber, profile.countryCode]
      );
      insertId = ins.insertId;
    }

    await conn.execute(
      `INSERT INTO verified_phone_email_urls (url_hash, role, user_id, country_code, phone)
       VALUES (?, ?, ?, ?, ?)`,
      [urlHash, role, insertId, profile.countryCode, profile.phoneNumber]
    );

    const [created] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [insertId]);
    return {
      user: sanitizeSyncedUserRow(created[0], role),
      country_code: profile.countryCode,
      phone: profile.phoneNumber,
    };
  });
}
