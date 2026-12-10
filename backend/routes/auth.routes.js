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
  isPhoneOtpEnabled,
  isSmsProviderConfigured,
  issueOtpChallenge,
  verifyOtpChallenge,
} from '../services/otp.js';
import {
  getWidgetClientConfig,
  isMsg91WidgetConfigured,
  loginOrRegisterWithMsg91Widget,
} from '../services/msg91Widget.js';
import { verifyPhoneEmailAndPersist } from '../services/phoneEmail.js';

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

function sanitizeUserRow(row, role) {
  if (!row) return null;
  const copy = { ...row, role };
  delete copy.password_hash;
  return copy;
}

// GET /api/auth/providers — Public capability discovery for auth & payment methods
router.get('/providers', (_req, res) => {
  const hasRazorpay = Boolean(
    env.razorpay.keyId && env.razorpay.keySecret && env.razorpay.webhookSecret
  );
  const widgetConfig = getWidgetClientConfig(env);
  res.json({
    phone_otp_enabled: isPhoneOtpEnabled(env) || isMsg91WidgetConfigured(env),
    sms_provider_configured: isSmsProviderConfigured(env) || isMsg91WidgetConfigured(env),
    msg91_widget: widgetConfig,
    phone_email: {
      enabled: Boolean(env.phoneEmail.clientId),
      clientId: env.phoneEmail.clientId,
    },
    supabase_configured: Boolean(env.supabase.url && env.supabase.anonKey),
    online_payments_enabled: hasRazorpay,
  });
});

// POST /api/auth/verify-phone — Verify Phone.Email user_json_url server-side & save verified mobile
router.post(
  '/verify-phone',
  requireAuth('customer', 'worker'),
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const userJsonUrl = req.body?.user_json_url;
    const result = await verifyPhoneEmailAndPersist({
      role: req.user.role,
      userId: req.user.id,
      userJsonUrl,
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

// POST /api/auth/login-msg91-widget — Verify MSG91 widget access token and sign in / register
router.post(
  '/login-msg91-widget',
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { role = 'customer', phone, access_token: accessToken, full_name: fullName } =
      req.body || {};
    const userRow = await loginOrRegisterWithMsg91Widget({
      role,
      phone,
      accessToken,
      fullName,
      cfg: env,
    });
    const token = signAppToken({ id: userRow.id, role });
    res.json({ token, role, user: userRow });
  })
);

// POST /api/auth/supabase-sync — Sync verified Supabase user (Google OAuth or Email) with MySQL profile
router.post(
  '/supabase-sync',
  asyncHandler(async (req, res) => {
    const { access_token: accessToken, role = 'customer' } = req.body || {};
    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'Role must be customer or worker', 'INVALID_ROLE');
    }

    const sbUser = await verifySupabaseAccessToken(accessToken);
    if (!sbUser || !sbUser.id) {
      throw httpError(401, 'Invalid or unverified Supabase access token', 'SUPABASE_INVALID');
    }

    const supabaseUid = sbUser.id;
    const email = sbUser.email ? cleanStr(sbUser.email, 191).toLowerCase() : null;
    const fullName =
      cleanStr(
        sbUser.user_metadata?.full_name ||
          sbUser.user_metadata?.name ||
          (email ? email.split('@')[0] : 'GoCoolie User'),
        120
      ) || 'GoCoolie User';
    const avatarUrl = cleanStr(sbUser.user_metadata?.avatar_url || '', 512) || null;
    const table = role === 'worker' ? 'workers' : 'customers';

    // Prevent duplicate profiles by matching supabase_uid OR email
    let existing = await query(`SELECT * FROM ${table} WHERE supabase_uid = ? LIMIT 1`, [supabaseUid]);
    if (!existing.length && email) {
      existing = await query(`SELECT * FROM ${table} WHERE email = ? LIMIT 1`, [email]);
    }

    let userRow;
    if (existing.length) {
      await query(
        `UPDATE ${table}
         SET supabase_uid = COALESCE(supabase_uid, ?),
             email = COALESCE(email, ?),
             full_name = CASE WHEN full_name = '' THEN ? ELSE full_name END,
             avatar_url = COALESCE(avatar_url, ?)
         WHERE id = ?`,
        [supabaseUid, email, fullName, avatarUrl, existing[0].id]
      );
      const updated = await query(`SELECT * FROM ${table} WHERE id = ?`, [existing[0].id]);
      userRow = updated[0];
    } else {
      const insertSql =
        role === 'worker'
          ? `INSERT INTO workers (supabase_uid, email, full_name, avatar_url) VALUES (?, ?, ?, ?)`
          : `INSERT INTO customers (supabase_uid, email, full_name, avatar_url) VALUES (?, ?, ?, ?)`;
      const result = await query(insertSql, [supabaseUid, email, fullName, avatarUrl]);
      const created = await query(`SELECT * FROM ${table} WHERE id = ?`, [result.insertId]);
      userRow = created[0];
    }

    const token = signAppToken({ id: userRow.id, role, supabase_uid: supabaseUid });
    res.json({ token, role, user: sanitizeUserRow(userRow, role) });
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
    res.status(201).json({ token, role, user: sanitizeUserRow(rows[0], role) });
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
    res.json({ token, role, user: sanitizeUserRow(rows[0], role) });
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
      user: sanitizeUserRow(rows[0], 'admin'),
    });
  })
);

// POST /api/auth/send-otp — Generate & send 6-digit OTP for Customer/Worker phone login
router.post(
  '/send-otp',
  authBurstLimiter,
  asyncHandler(async (req, res) => {
    const { role = 'customer', phone } = req.body || {};
    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'OTP login is only available for customer or worker');
    }
    if (!isValidIndianPhone(phone)) {
      throw httpError(400, 'Please enter a valid 10-digit mobile number');
    }
    const cleanPhone = normalizePhone(phone);
    const ipAddress = req.ip || req.socket?.remoteAddress || 'unknown';

    try {
      const result = await issueOtpChallenge({
        role,
        phone: cleanPhone,
        ipAddress,
        cfg: env,
      });
      res.json(result);
    } catch (err) {
      if (err?.retryAfter) {
        res.setHeader('Retry-After', String(err.retryAfter));
      }
      throw err;
    }
  })
);

// POST /api/auth/verify-otp — Verify 6-digit OTP and sign in / create MySQL profile
router.post(
  '/verify-otp',
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { role = 'customer', phone, otp, full_name } = req.body || {};
    if (!['customer', 'worker'].includes(role)) {
      throw httpError(400, 'Invalid portal role');
    }
    if (!isValidIndianPhone(phone)) {
      throw httpError(400, 'Valid 10-digit mobile number is required');
    }
    const cleanPhone = normalizePhone(phone);
    await verifyOtpChallenge({ role, phone: cleanPhone, otp, cfg: env });

    const table = role === 'worker' ? 'workers' : 'customers';
    let rows = await query(`SELECT * FROM ${table} WHERE phone = ? LIMIT 1`, [cleanPhone]);
    let userRow;
    if (rows.length) {
      if (!rows[0].is_active) {
        throw httpError(403, 'This account has been deactivated by admin');
      }
      userRow = rows[0];
    } else {
      const displayName = cleanStr(full_name, 120) || (role === 'worker' ? 'GoCoolie Partner' : 'GoCoolie Customer');
      const result = await query(
        `INSERT INTO ${table} (full_name, phone) VALUES (?, ?)`,
        [displayName, cleanPhone]
      );
      rows = await query(`SELECT * FROM ${table} WHERE id = ?`, [result.insertId]);
      userRow = rows[0];
    }

    const token = signAppToken({ id: userRow.id, role });
    res.json({ token, role, user: sanitizeUserRow(userRow, role) });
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
    res.json({ role, user: sanitizeUserRow(rows[0], role) });
  })
);

export default router;
