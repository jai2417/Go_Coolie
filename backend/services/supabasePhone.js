import bcrypt from 'bcryptjs';
import { withTransaction } from '../config/db.js';
import { env as defaultEnv } from '../config/env.js';
import { verifySupabaseAccessToken } from '../middleware/auth.js';
import { cleanStr, httpError, isValidIndianPhone, normalizePhone } from '../utils/helpers.js';

export function extractVerifiedIndianPhoneFromSupabaseUser(sbUser) {
  if (!sbUser || !sbUser.phone) return null;
  const isConfirmed = Boolean(
    sbUser.phone_confirmed_at ||
      sbUser.confirmed_at ||
      sbUser.user_metadata?.phone_verified
  );
  if (!isConfirmed) return null;
  const normalized = normalizePhone(sbUser.phone);
  if (!normalized || !isValidIndianPhone(normalized)) return null;
  return normalized;
}

export function sanitizeSyncedUserRow(row, role) {
  if (!row) return null;
  const hasPassword = Boolean(row.password_hash);
  const copy = { ...row, role, has_password: hasPassword };
  delete copy.password_hash;
  return copy;
}

/**
 * Synchronize a verified Supabase Auth session (Google OAuth, Email, or Phone OTP via Twilio Verify)
 * with the corresponding MySQL customer or worker row without creating duplicates.
 */
export async function syncSupabaseUserProfile({
  accessToken,
  role = 'customer',
  fullName: providedFullName = null,
  cityArea = null,
  primaryServiceSlug = null,
  customProfession = null,
  requireFreshUser = true,
  cfg = defaultEnv,
  verifyTokenFn = verifySupabaseAccessToken,
  withTransactionFn = withTransaction,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Role must be customer or worker', 'INVALID_ROLE');
  }
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(401, 'Supabase access token is required', 'SUPABASE_INVALID');
  }

  const sbUser = await verifyTokenFn(cleanToken, { requireFreshUser, cfg });
  if (!sbUser || !sbUser.id) {
    throw httpError(401, 'Invalid or unverified Supabase access token', 'SUPABASE_INVALID');
  }

  const supabaseUid = sbUser.id;
  const email = sbUser.email ? cleanStr(sbUser.email, 191).toLowerCase() : null;
  const verifiedPhone = extractVerifiedIndianPhoneFromSupabaseUser(sbUser);
  const defaultDisplay = role === 'worker' ? 'GoCoolie Partner' : 'GoCoolie Customer';
  const fullName =
    cleanStr(
      providedFullName ||
        sbUser.user_metadata?.full_name ||
        sbUser.user_metadata?.name ||
        (email ? email.split('@')[0] : defaultDisplay),
      120
    ) || defaultDisplay;
  const avatarUrl = cleanStr(sbUser.user_metadata?.avatar_url || '', 512) || null;
  const cleanCity = cleanStr(cityArea, 160) || null;
  const cleanPrimarySlug = cleanStr(primaryServiceSlug, 64) || null;
  const cleanCustomProf = cleanStr(customProfession, 120) || null;
  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    // 1. Match by supabase_uid, then email, then verified phone to avoid duplicate accounts
    let [existing] = await conn.execute(
      `SELECT * FROM ${table} WHERE supabase_uid = ? LIMIT 1 FOR UPDATE`,
      [supabaseUid]
    );
    if (!existing.length && email) {
      [existing] = await conn.execute(
        `SELECT * FROM ${table} WHERE email = ? LIMIT 1 FOR UPDATE`,
        [email]
      );
    }
    if (!existing.length && verifiedPhone) {
      [existing] = await conn.execute(
        `SELECT * FROM ${table} WHERE phone = ? LIMIT 1 FOR UPDATE`,
        [verifiedPhone]
      );
    }

    let userRow;
    if (existing.length) {
      const current = existing[0];
      if (!current.is_active) {
        throw httpError(403, 'This account has been deactivated by admin', 'ACCOUNT_INACTIVE');
      }

      if (verifiedPhone) {
        const [dupPhone] = await conn.execute(
          `SELECT id FROM ${table} WHERE phone = ? AND id <> ? LIMIT 1`,
          [verifiedPhone, current.id]
        );
        if (dupPhone.length) {
          throw httpError(
            409,
            'This mobile number is already registered with another account',
            'PHONE_ALREADY_IN_USE'
          );
        }
      }

      await conn.execute(
        `UPDATE ${table}
         SET supabase_uid = COALESCE(supabase_uid, ?),
             email = COALESCE(email, ?),
             phone = COALESCE(?, phone),
             phone_country_code = IF(? IS NOT NULL, '+91', phone_country_code),
             mobile_verified = IF(? IS NOT NULL, 1, mobile_verified),
             mobile_verified_at = IF(? IS NOT NULL, COALESCE(mobile_verified_at, NOW()), mobile_verified_at),
             full_name = CASE WHEN full_name = '' THEN ? ELSE full_name END,
             avatar_url = COALESCE(avatar_url, ?)
         WHERE id = ?`,
        [
          supabaseUid,
          email,
          verifiedPhone,
          verifiedPhone,
          verifiedPhone,
          verifiedPhone,
          fullName,
          avatarUrl,
          current.id,
        ]
      );
      const [updated] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
        current.id,
      ]);
      userRow = updated[0];
    } else {
      const insertSql =
        role === 'worker'
          ? `INSERT INTO workers
             (supabase_uid, email, full_name, avatar_url, phone, phone_country_code, mobile_verified, mobile_verified_at, city_area, primary_service_slug, custom_profession)
             VALUES (?, ?, ?, ?, ?, '+91', ?, IF(? = 1, NOW(), NULL), ?, COALESCE(?, 'other'), ?)`
          : `INSERT INTO customers
             (supabase_uid, email, full_name, avatar_url, phone, phone_country_code, mobile_verified, mobile_verified_at)
             VALUES (?, ?, ?, ?, ?, '+91', ?, IF(? = 1, NOW(), NULL))`;
      const isPhoneVerifiedFlag = verifiedPhone ? 1 : 0;
      const insertParams =
        role === 'worker'
          ? [
              supabaseUid,
              email,
              fullName,
              avatarUrl,
              verifiedPhone,
              isPhoneVerifiedFlag,
              isPhoneVerifiedFlag,
              cleanCity,
              cleanPrimarySlug,
              cleanCustomProf,
            ]
          : [
              supabaseUid,
              email,
              fullName,
              avatarUrl,
              verifiedPhone,
              isPhoneVerifiedFlag,
              isPhoneVerifiedFlag,
            ];
      const [result] = await conn.execute(insertSql, insertParams);
      const [created] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
        result.insertId,
      ]);
      userRow = created[0];
    }

    return sanitizeSyncedUserRow(userRow, role);
  });
}

/**
 * Verify a Supabase phone OTP session server-side and mark the authenticated customer/worker's
 * mobile number as verified in MySQL. Never trusts client flags without a verified Supabase user.
 */
export async function verifySupabasePhoneForAccount({
  role,
  userId,
  accessToken,
  phoneFromRequest = null,
  fullName = null,
  cfg = defaultEnv,
  verifyTokenFn = verifySupabaseAccessToken,
  withTransactionFn = withTransaction,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Mobile verification is only available for customer or worker accounts');
  }
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(400, 'Verified Supabase session token is required', 'ACCESS_TOKEN_REQUIRED');
  }

  const sbUser = await verifyTokenFn(cleanToken, { requireFreshUser: true, cfg });
  if (!sbUser || !sbUser.id) {
    throw httpError(401, 'Invalid or expired Supabase verification session', 'SUPABASE_INVALID');
  }

  const verifiedPhone = extractVerifiedIndianPhoneFromSupabaseUser(sbUser);
  if (!verifiedPhone) {
    throw httpError(
      403,
      'Supabase has not confirmed a valid +91 mobile number for this verification session.',
      'PHONE_NOT_CONFIRMED'
    );
  }

  if (phoneFromRequest) {
    const reqNormalized = normalizePhone(phoneFromRequest);
    if (!reqNormalized || reqNormalized !== verifiedPhone) {
      throw httpError(
        400,
        'Verified mobile number does not match the entered number',
        'PHONE_MISMATCH'
      );
    }
  }

  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    const [userRows] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1 FOR UPDATE`, [
      userId,
    ]);
    if (!userRows.length || !userRows[0].is_active) {
      throw httpError(404, 'Account not found or inactive');
    }

    const [dupPhone] = await conn.execute(
      `SELECT id FROM ${table} WHERE phone = ? AND id <> ? LIMIT 1`,
      [verifiedPhone, userId]
    );
    if (dupPhone.length) {
      throw httpError(
        409,
        'This mobile number is already registered with another account',
        'PHONE_ALREADY_IN_USE'
      );
    }

    const [dupUid] = await conn.execute(
      `SELECT id FROM ${table} WHERE supabase_uid = ? AND id <> ? LIMIT 1`,
      [sbUser.id, userId]
    );
    const linkUid = dupUid.length ? null : sbUser.id;
    const cleanOptionalName = cleanStr(fullName, 120) || null;

    await conn.execute(
      `UPDATE ${table}
       SET phone = ?,
           phone_country_code = '+91',
           mobile_verified = 1,
           mobile_verified_at = NOW(),
           supabase_uid = COALESCE(supabase_uid, ?),
           full_name = COALESCE(?, full_name)
       WHERE id = ?`,
      [verifiedPhone, linkUid, cleanOptionalName, userId]
    );

    const [updatedRows] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
      userId,
    ]);
    return sanitizeSyncedUserRow(updatedRows[0], role);
  });
}

/**
 * Complete new customer or worker registration ONLY AFTER Supabase Phone OTP verification
 * is confirmed server-side against Supabase Auth. Never accepts unverified client flags.
 */
export async function registerVerifiedAccountWithSupabasePhone({
  accessToken,
  role = 'customer',
  fullName,
  email,
  password,
  cityArea = null,
  primaryServiceSlug = 'other',
  customProfession = null,
  cfg = defaultEnv,
  verifyTokenFn = verifySupabaseAccessToken,
  withTransactionFn = withTransaction,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Registration is only permitted for customer or worker roles', 'INVALID_ROLE');
  }
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(401, 'Verified Supabase session token is required', 'ACCESS_TOKEN_REQUIRED');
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

  const sbUser = await verifyTokenFn(cleanToken, { requireFreshUser: true, cfg });
  if (!sbUser || !sbUser.id) {
    throw httpError(401, 'Invalid or expired Supabase verification session', 'SUPABASE_INVALID');
  }

  const verifiedPhone = extractVerifiedIndianPhoneFromSupabaseUser(sbUser);
  if (!verifiedPhone) {
    throw httpError(
      403,
      'Mobile OTP verification must be completed in Supabase before registering.',
      'PHONE_NOT_CONFIRMED'
    );
  }

  const passwordHash = await bcrypt.hash(cleanPassword, 10);
  const table = role === 'worker' ? 'workers' : 'customers';

  return await withTransactionFn(async (conn) => {
    const [dupEmail] = await conn.execute(`SELECT id FROM ${table} WHERE email = ? LIMIT 1 FOR UPDATE`, [
      cleanEmail,
    ]);
    if (dupEmail.length) {
      throw httpError(409, 'An account with this email already exists', 'EMAIL_ALREADY_IN_USE');
    }

    const [dupPhone] = await conn.execute(`SELECT id FROM ${table} WHERE phone = ? LIMIT 1 FOR UPDATE`, [
      verifiedPhone,
    ]);
    if (dupPhone.length) {
      throw httpError(409, 'An account with this mobile number already exists', 'PHONE_ALREADY_IN_USE');
    }

    const [dupUid] = await conn.execute(
      `SELECT id FROM ${table} WHERE supabase_uid = ? LIMIT 1 FOR UPDATE`,
      [sbUser.id]
    );
    const linkUid = dupUid.length ? null : sbUser.id;

    let insertId;
    if (role === 'worker') {
      const [resInsert] = await conn.execute(
        `INSERT INTO workers
         (supabase_uid, email, password_hash, full_name, phone, phone_country_code, mobile_verified, mobile_verified_at, city_area, primary_service_slug, custom_profession)
         VALUES (?, ?, ?, ?, ?, '+91', 1, NOW(), ?, ?, ?)`,
        [
          linkUid,
          cleanEmail,
          passwordHash,
          cleanName,
          verifiedPhone,
          cleanStr(cityArea, 160) || null,
          cleanStr(primaryServiceSlug, 64) || 'other',
          cleanStr(customProfession, 120) || null,
        ]
      );
      insertId = resInsert.insertId;
    } else {
      const [resInsert] = await conn.execute(
        `INSERT INTO customers
         (supabase_uid, email, password_hash, full_name, phone, phone_country_code, mobile_verified, mobile_verified_at)
         VALUES (?, ?, ?, ?, ?, '+91', 1, NOW())`,
        [linkUid, cleanEmail, passwordHash, cleanName, verifiedPhone]
      );
      insertId = resInsert.insertId;
    }

    const [created] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [insertId]);
    return sanitizeSyncedUserRow(created[0], role);
  });
}

/**
 * Reset password in MySQL using a verified Supabase Auth Phone OTP session (Twilio Verify).
 */
export async function resetPasswordWithSupabasePhone({
  role = 'customer',
  phone,
  accessToken,
  newPassword,
  cfg = defaultEnv,
  verifyTokenFn = verifySupabaseAccessToken,
  withTransactionFn = withTransaction,
}) {
  if (!['customer', 'worker'].includes(role)) {
    throw httpError(400, 'Password reset is only available for customer or worker');
  }
  if (!isValidIndianPhone(phone)) {
    throw httpError(400, 'Please enter a valid 10-digit mobile number');
  }
  const cleanPassword = String(newPassword || '');
  if (cleanPassword.length < 6) {
    throw httpError(400, 'New password must be at least 6 characters');
  }
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw httpError(401, 'Verified Supabase session token is required', 'ACCESS_TOKEN_REQUIRED');
  }

  const sbUser = await verifyTokenFn(cleanToken, { requireFreshUser: true, cfg });
  if (!sbUser || !sbUser.id) {
    throw httpError(401, 'Invalid or expired Supabase verification session', 'SUPABASE_INVALID');
  }

  const verifiedPhone = extractVerifiedIndianPhoneFromSupabaseUser(sbUser);
  const cleanPhone = normalizePhone(phone);
  if (!verifiedPhone || verifiedPhone !== cleanPhone) {
    throw httpError(
      403,
      'Verified mobile number does not match the entered number',
      'PHONE_MISMATCH'
    );
  }

  const table = role === 'worker' ? 'workers' : 'customers';
  const newHash = await bcrypt.hash(cleanPassword, 12);

  return await withTransactionFn(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, is_active FROM ${table} WHERE phone = ? LIMIT 1 FOR UPDATE`,
      [cleanPhone]
    );
    if (!rows.length) {
      throw httpError(404, 'No account found with this mobile number');
    }
    if (!rows[0].is_active) {
      throw httpError(403, 'This account has been deactivated by admin');
    }

    await conn.execute(
      `UPDATE ${table}
       SET password_hash = ?,
           mobile_verified = 1,
           mobile_verified_at = COALESCE(mobile_verified_at, NOW())
       WHERE id = ?`,
      [newHash, rows[0].id]
    );

    return { ok: true };
  });
}
