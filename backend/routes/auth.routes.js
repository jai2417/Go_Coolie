import express from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../config/db.js';
import { env } from '../config/env.js';
import {
  asyncHandler,
  cleanStr,
  httpError,
  isValidIndianPhone,
  normalizePhone,
} from '../utils/helpers.js';
import {
  requireAuth,
  signAppToken,
  verifySupabaseAccessToken,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import {
  loginOrRegisterWithPhoneEmail,
  registerWithPhoneEmail,
  verifyPhoneEmailAndPersist,
} from '../services/phoneEmail.js';
import {
  registerVerifiedAccountWithSupabasePhone,
  resetPasswordWithSupabasePhone,
  sanitizeSyncedUserRow,
  syncSupabaseUserProfile,
  verifySupabasePhoneForAccount,
} from '../services/supabasePhone.js';
import { getOtpPublicConfig } from '../services/otp.js';

const router = express.Router();

const authBurstLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyPrefix: 'auth',
  message: 'Too many authentication attempts. Please try again later.',
});

const otpVerifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyPrefix: 'otp-verify',
  message: 'Too many OTP verification attempts. Please try again later.',
});

// GET /api/auth/providers — Public capability discovery for auth & payment methods
router.get('/providers', (_req, res) => {
  const hasRazorpay = Boolean(
    env.razorpay.keyId && env.razorpay.keySecret && env.razorpay.webhookSecret
  );
  const supabaseConfigured = Boolean(env.supabase.url && env.supabase.anonKey);
  const phoneEmailEnabled = Boolean(env.phoneEmail.clientId);
  const otp = getOtpPublicConfig(env);
  res.json({
    phone_otp_enabled: otp.enabled,
    phone_otp_provider: otp.provider,
    phone_otp_handled_by: otp.handled_by,
    phone_otp_label: otp.provider_label,
    otp_length: otp.otp_length,
    otp_resend_cooldown_seconds: otp.resend_cooldown_seconds,
    otp_expires_in_seconds: otp.expires_in_seconds,
    otp_dev_mode: otp.dev_mode,
    phone_email: {
      enabled: phoneEmailEnabled,
      clientId: env.phoneEmail.clientId,
    },
    supabase_configured: supabaseConfigured,
    online_payments_enabled: hasRazorpay,
  });
});

// POST /api/auth/check-registration — Pre-validate email & mobile uniqueness before sending OTP
router.post(
  '/check-registration',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const { role = 'customer', email, phone } = req.body || {};
    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'Registration is only permitted for customer or worker roles');
    }
    const cleanEmail = cleanStr(email, 191).toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw httpError(400, 'Valid email address is required');
    }

    const table = role === 'worker' ? 'workers' : 'customers';
    const dupEmail = await query(`SELECT id FROM ${table} WHERE email = ? LIMIT 1`, [cleanEmail]);
    if (dupEmail.length) {
      throw httpError(409, 'An account with this email already exists', 'EMAIL_ALREADY_IN_USE');
    }

    let cleanPhone = null;
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      if (!isValidIndianPhone(phone)) {
        throw httpError(400, 'Please enter a valid 10-digit Indian mobile number starting with 6-9');
      }
      cleanPhone = normalizePhone(phone);
      // Only a *verified* owner blocks sign-up; unverified copies are released on verification
      const dupPhone = await query(
        `SELECT id FROM ${table} WHERE phone = ? AND mobile_verified = 1 LIMIT 1`,
        [cleanPhone]
      );
      if (dupPhone.length) {
        throw httpError(409, 'An account with this mobile number already exists', 'PHONE_ALREADY_IN_USE');
      }
    }
    res.json({ available: true, ...(cleanPhone ? { phone: cleanPhone } : {}) });
  })
);

// POST /api/auth/login-phone-email — Passwordless sign-in or registration via Phone.Email OTP
router.post(
  '/login-phone-email',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const {
      role = 'customer',
      user_json_url: userJsonUrl,
      full_name: fullName,
      city_area: cityArea,
      primary_service_slug: primaryServiceSlug,
      custom_profession: customProfession,
    } = req.body || {};

    const result = await loginOrRegisterWithPhoneEmail({
      role,
      userJsonUrl,
      fullName,
      cityArea,
      primaryServiceSlug,
      customProfession,
    });
    const token = signAppToken({
      id: result.user.id,
      role,
      supabase_uid: result.user.supabase_uid || undefined,
    });

    res.json({
      token,
      role,
      user: result.user,
      isNewUser: result.isNewUser,
    });
  })
);

// POST /api/auth/register-phone-email — Email+password registration after Phone.Email mobile OTP verification
router.post(
  '/register-phone-email',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const {
      role = 'customer',
      user_json_url: userJsonUrl,
      full_name: fullName,
      email,
      password,
      city_area: cityArea,
      primary_service_slug: primaryServiceSlug,
      custom_profession: customProfession,
    } = req.body || {};

    const result = await registerWithPhoneEmail({
      role,
      userJsonUrl,
      fullName,
      email,
      password,
      cityArea,
      primaryServiceSlug,
      customProfession,
    });
    const token = signAppToken({
      id: result.user.id,
      role,
    });

    res.status(201).json({
      token,
      role,
      user: result.user,
    });
  })
);

// POST /api/auth/verify-phone — Verify Phone.Email user_json_url server-side & save verified mobile
router.post(
  '/verify-phone',
  requireAuth('customer', 'worker'),
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const userJsonUrl = req.body?.user_json_url;
    const fullName = req.body?.full_name || null;
    const result = await verifyPhoneEmailAndPersist({
      role: req.user.role,
      userId: req.user.id,
      userJsonUrl,
      fullName,
    });
    res.json({
      ok: true,
      mobile_verified: true,
      country_code: result.country_code,
      phone: result.phone,
      user: result.user,
    });
  })
);

// POST /api/auth/verify-supabase-phone — Verify Supabase Auth phone OTP session & mark mobile_verified = 1
router.post(
  '/verify-supabase-phone',
  requireAuth('customer', 'worker'),
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const updatedUser = await verifySupabasePhoneForAccount({
      role: req.user.role,
      userId: req.user.id,
      accessToken: req.body?.access_token,
      phoneFromRequest: req.body?.phone || null,
      fullName: req.body?.full_name || null,
      cfg: env,
    });
    res.json({
      ok: true,
      mobile_verified: Boolean(updatedUser.mobile_verified),
      country_code: updatedUser.phone_country_code || '+91',
      phone: updatedUser.phone,
      user: updatedUser,
    });
  })
);

// POST /api/auth/register-verified — Persist customer/worker profile only after verified Supabase phone OTP
router.post(
  '/register-verified',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const {
      access_token: accessToken,
      role = 'customer',
      full_name: fullName,
      email,
      password,
      city_area: cityArea,
      primary_service_slug: primaryServiceSlug,
      custom_profession: customProfession,
    } = req.body || {};

    const userRow = await registerVerifiedAccountWithSupabasePhone({
      accessToken,
      role,
      fullName,
      email,
      password,
      cityArea,
      primaryServiceSlug,
      customProfession,
      cfg: env,
    });
    const token = signAppToken({
      id: userRow.id,
      role,
      supabase_uid: userRow.supabase_uid || undefined,
    });
    res.status(201).json({ token, role, user: userRow });
  })
);

// POST /api/auth/supabase-sync — Sync verified Supabase user (Google OAuth, Email, or Phone OTP) with MySQL profile
router.post(
  '/supabase-sync',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const {
      access_token: accessToken,
      role = 'customer',
      full_name: fullName,
      city_area: cityArea,
      primary_service_slug: primaryServiceSlug,
      custom_profession: customProfession,
    } = req.body || {};
    const userRow = await syncSupabaseUserProfile({
      accessToken,
      role,
      fullName,
      cityArea,
      primaryServiceSlug,
      customProfession,
      cfg: env,
    });
    const token = signAppToken({
      id: userRow.id,
      role,
      supabase_uid: userRow.supabase_uid || undefined,
    });
    res.json({ token, role, user: userRow });
  })
);

// POST /api/auth/register — Email & password registration (Customer or Worker only)
router.post(
  '/register',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const {
      role = 'customer',
      full_name,
      email,
      password,
      phone,
      city_area,
      primary_service_slug,
      custom_profession,
    } = req.body || {};

    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'Registration is only permitted for customer or worker roles');
    }

    const cleanName = cleanStr(full_name, 120);
    const cleanEmail = cleanStr(email, 191).toLowerCase();
    const cleanPassword = String(password || '');

    if (!cleanName) throw httpError(400, 'Full name is required');
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw httpError(400, 'Valid email address is required');
    }
    if (cleanPassword.length < 6) {
      throw httpError(400, 'Password must be at least 6 characters');
    }

    let cleanPhone = null;
    if (phone && String(phone).trim()) {
      if (!isValidIndianPhone(phone)) {
        throw httpError(400, 'Please enter a valid 10-digit Indian mobile number');
      }
      cleanPhone = normalizePhone(phone);
    }

    const table = role === 'worker' ? 'workers' : 'customers';
    const dupEmail = await query(`SELECT id FROM ${table} WHERE email = ? LIMIT 1`, [cleanEmail]);
    if (dupEmail.length) {
      throw httpError(409, 'An account with this email already exists');
    }
    if (cleanPhone) {
      const dupPhone = await query(`SELECT id FROM ${table} WHERE phone = ? LIMIT 1`, [cleanPhone]);
      if (dupPhone.length) {
        throw httpError(409, 'An account with this mobile number already exists');
      }
    }

    const passwordHash = await bcrypt.hash(cleanPassword, 10);

    let insertId;
    if (role === 'worker') {
      const resInsert = await query(
        `INSERT INTO workers
         (email, password_hash, full_name, phone, city_area, primary_service_slug, custom_profession)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          cleanEmail,
          passwordHash,
          cleanName,
          cleanPhone,
          cleanStr(city_area, 160) || null,
          cleanStr(primary_service_slug, 64) || 'other',
          cleanStr(custom_profession, 120) || null,
        ]
      );
      insertId = resInsert.insertId;
    } else {
      const resInsert = await query(
        `INSERT INTO customers (email, password_hash, full_name, phone) VALUES (?, ?, ?, ?)`,
        [cleanEmail, passwordHash, cleanName, cleanPhone]
      );
      insertId = resInsert.insertId;
    }

    const rows = await query(`SELECT * FROM ${table} WHERE id = ?`, [insertId]);
    const token = signAppToken({ id: insertId, role });
    res.status(201).json({ token, role, user: sanitizeSyncedUserRow(rows[0], role) });
  })
);

// POST /api/auth/login — Email & password login (Customer or Worker)
router.post(
  '/login',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const { role = 'customer', email, password } = req.body || {};
    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'Invalid portal role');
    }

    const cleanEmail = cleanStr(email, 191).toLowerCase();
    const cleanPassword = String(password || '');
    if (!cleanEmail || !cleanPassword) {
      throw httpError(400, 'Email and password are required');
    }

    const table = role === 'worker' ? 'workers' : 'customers';
    const rows = await query(`SELECT * FROM ${table} WHERE email = ? LIMIT 1`, [cleanEmail]);
    if (!rows.length) {
      throw httpError(401, 'Invalid email or password');
    }
    if (!rows[0].password_hash) {
      if (rows[0].supabase_uid) {
        throw httpError(
          400,
          'This email is registered via Google Sign-In. Please click "Continue with Google" below.',
          'USE_GOOGLE_SIGNIN'
        );
      }
      throw httpError(401, 'Invalid email or password');
    }
    if (!rows[0].is_active) {
      throw httpError(403, 'This account has been deactivated by admin');
    }

    const ok = await bcrypt.compare(cleanPassword, rows[0].password_hash);
    if (!ok) {
      throw httpError(401, 'Invalid email or password');
    }

    const token = signAppToken({ id: rows[0].id, role });
    res.json({ token, role, user: sanitizeSyncedUserRow(rows[0], role) });
  })
);

// POST /api/auth/admin/login — Protected Admin-only login
router.post(
  '/admin/login',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const cleanEmail = cleanStr(req.body?.email, 191).toLowerCase();
    const cleanPassword = String(req.body?.password || '');
    if (!cleanEmail || !cleanPassword) {
      throw httpError(400, 'Email and password are required');
    }

    const rows = await query('SELECT * FROM admin_users WHERE email = ? LIMIT 1', [cleanEmail]);
    if (!rows.length || !rows[0].is_active) {
      throw httpError(401, 'Invalid admin credentials');
    }

    const ok = await bcrypt.compare(cleanPassword, rows[0].password_hash);
    if (!ok) {
      throw httpError(401, 'Invalid admin credentials');
    }

    const token = signAppToken({ id: rows[0].id, role: 'admin', adminRole: rows[0].role });
    res.json({
      token,
      role: 'admin',
      user: sanitizeSyncedUserRow(rows[0], 'admin'),
    });
  })
);

// POST /api/auth/change-password — Authenticated password change for customer, worker, or admin
router.post(
  '/change-password',
  requireAuth('customer', 'worker', 'admin'),
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const { id, role } = req.user;
    const currentPassword = String(req.body?.current_password || '');
    const newPassword = String(req.body?.new_password || '');
    const minLen = role === 'admin' ? 8 : 6;

    if (newPassword.length < minLen) {
      throw httpError(400, `New password must be at least ${minLen} characters`);
    }

    const table = role === 'admin' ? 'admin_users' : role === 'worker' ? 'workers' : 'customers';
    const rows = await query(`SELECT id, password_hash FROM ${table} WHERE id = ? LIMIT 1`, [id]);
    if (!rows.length) {
      throw httpError(404, 'Account not found');
    }

    if (rows[0].password_hash) {
      if (!currentPassword) {
        throw httpError(400, 'Current password is required');
      }
      const matches = await bcrypt.compare(currentPassword, rows[0].password_hash);
      if (!matches) {
        throw httpError(401, 'Current password is incorrect');
      }
      if (currentPassword === newPassword) {
        throw httpError(400, 'New password must be different from your current password');
      }
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await query(`UPDATE ${table} SET password_hash = ? WHERE id = ?`, [newHash, id]);
    res.json({ ok: true, has_password: true });
  })
);

// POST /api/auth/sync-supabase-password — Sync password hash into MySQL after Supabase recovery
router.post(
  '/sync-supabase-password',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const { access_token: accessToken, role = 'customer', new_password: newPasswordRaw } =
      req.body || {};
    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'Role must be customer or worker');
    }
    const newPassword = String(newPasswordRaw || '');
    if (newPassword.length < 6) {
      throw httpError(400, 'New password must be at least 6 characters');
    }

    const sbUser = await verifySupabaseAccessToken(accessToken);
    if (!sbUser || !sbUser.id) {
      throw httpError(401, 'Invalid or expired recovery session');
    }

    const table = role === 'worker' ? 'workers' : 'customers';
    const email = sbUser.email ? cleanStr(sbUser.email, 191).toLowerCase() : null;
    let rows = await query(`SELECT id FROM ${table} WHERE supabase_uid = ? LIMIT 1`, [sbUser.id]);
    if (!rows.length && email) {
      rows = await query(`SELECT id FROM ${table} WHERE email = ? LIMIT 1`, [email]);
    }
    if (!rows.length) {
      throw httpError(404, 'No matching GoCoolie account found for this email');
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await query(
      `UPDATE ${table} SET password_hash = ?, supabase_uid = COALESCE(supabase_uid, ?) WHERE id = ?`,
      [newHash, sbUser.id, rows[0].id]
    );
    res.json({ ok: true });
  })
);

// POST /api/auth/forgot-password/supabase-phone-reset — Reset password via verified Supabase Phone OTP session
router.post(
  '/forgot-password/supabase-phone-reset',
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { role = 'customer', phone, access_token: accessToken, new_password: newPassword } =
      req.body || {};
    const result = await resetPasswordWithSupabasePhone({
      role,
      phone,
      accessToken,
      newPassword,
      cfg: env,
    });
    res.json(result);
  })
);

// GET /api/auth/me — Current authenticated user profile
router.get(
  '/me',
  requireAuth('customer', 'worker', 'admin'),
  asyncHandler(async (req, res) => {
    const { id, role } = req.user;
    const table = role === 'admin' ? 'admin_users' : role === 'worker' ? 'workers' : 'customers';
    const rows = await query(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [id]);
    if (!rows.length) {
      throw httpError(404, 'Profile not found');
    }
    res.json({ role, user: sanitizeSyncedUserRow(rows[0], role) });
  })
);

export default router;
