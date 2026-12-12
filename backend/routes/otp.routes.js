import express from 'express';
import bcrypt from 'bcryptjs';
import { query, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth, signAppToken } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import {
  assertOtpPurpose,
  assertOtpRole,
  consumeOtpChallenge,
  issueOtpChallenge,
  normalizeOtpPhone,
  verifyOtpChallenge,
} from '../services/otp.js';
import { accountTableForRole, claimVerifiedPhone } from '../services/phoneAccounts.js';
import { sanitizeSyncedUserRow } from '../services/supabasePhone.js';
import { asyncHandler, cleanStr, httpError } from '../utils/helpers.js';

const router = express.Router();

// Cheap in-memory first line of defence; the real per-phone/per-IP limits are DB-backed.
const otpSendLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: Math.max(10, env.otp.maxSendsPerIpPer15Min),
  keyPrefix: 'otp-send',
  message: 'Too many OTP requests. Please wait a few minutes and try again.',
});
const otpVerifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: Math.max(40, env.otp.maxSendsPerIpPer15Min * 2),
  keyPrefix: 'otp-verify-backend',
  message: 'Too many OTP verification attempts. Please try again later.',
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function parseRole(raw) {
  return assertOtpRole(String(raw || 'customer').toLowerCase());
}

function cleanEmailOrNull(raw) {
  const email = cleanStr(raw, 191).toLowerCase();
  if (!email) return null;
  if (!EMAIL_RE.test(email)) throw httpError(400, 'Please enter a valid email address', 'INVALID_EMAIL');
  return email;
}

async function findVerifiedAccount(table, phone) {
  const rows = await query(
    `SELECT id, is_active FROM ${table} WHERE phone = ? AND mobile_verified = 1 LIMIT 1`,
    [phone]
  );
  return rows[0] || null;
}

async function assertAccountExistsForPhone(role, phone) {
  const account = await findVerifiedAccount(accountTableForRole(role), phone);
  if (!account) {
    throw httpError(
      404,
      `No ${role} account is registered with this mobile number. Please create an account first.`,
      'ACCOUNT_NOT_FOUND'
    );
  }
  if (!account.is_active) {
    throw httpError(403, 'This account has been deactivated by admin', 'ACCOUNT_INACTIVE');
  }
  return account;
}

async function assertPhoneAvailableForSignup(role, phone) {
  if (await findVerifiedAccount(accountTableForRole(role), phone)) {
    throw httpError(
      409,
      'An account with this mobile number already exists. Please sign in instead.',
      'PHONE_ALREADY_IN_USE'
    );
  }
}

async function assertEmailAvailable(role, email) {
  if (!email) return;
  const rows = await query(
    `SELECT id FROM ${accountTableForRole(role)} WHERE email = ? LIMIT 1`,
    [email]
  );
  if (rows.length) {
    throw httpError(409, 'An account with this email already exists', 'EMAIL_ALREADY_IN_USE');
  }
}

async function resolveServiceSlug(rawSlug) {
  const slug = cleanStr(rawSlug, 64).toLowerCase();
  if (!slug) return 'other';
  const rows = await query('SELECT slug FROM services WHERE slug = ? LIMIT 1', [slug]);
  return rows.length ? rows[0].slug : 'other';
}

function requireAuthForVerifyMobile(req, res, next) {
  if (req.body?.purpose === 'verify_mobile') {
    return requireAuth('customer', 'worker')(req, res, next);
  }
  return next();
}

// POST /api/otp/send — Send an OTP to an Indian mobile number for a specific purpose
router.post(
  '/send',
  otpSendLimiter,
  requireAuthForVerifyMobile,
  asyncHandler(async (req, res) => {
    const purpose = assertOtpPurpose(String(req.body?.purpose || ''));
    const role = purpose === 'verify_mobile' ? req.user.role : parseRole(req.body?.role);
    const userId = purpose === 'verify_mobile' ? req.user.id : null;
    const phone = normalizeOtpPhone(req.body?.phone);
    const table = accountTableForRole(role);

    // Fail fast before spending an SMS
    if (purpose === 'register') {
      await assertPhoneAvailableForSignup(role, phone);
      await assertEmailAvailable(role, cleanEmailOrNull(req.body?.email));
    } else if (purpose === 'login' || purpose === 'reset_password') {
      await assertAccountExistsForPhone(role, phone);
    } else if (purpose === 'verify_mobile') {
      const taken = await query(
        `SELECT id FROM ${table} WHERE phone = ? AND mobile_verified = 1 AND id <> ? LIMIT 1`,
        [phone, userId]
      );
      if (taken.length) {
        throw httpError(
          409,
          'This mobile number is already registered with another account.',
          'PHONE_ALREADY_IN_USE'
        );
      }
    }

    try {
      const result = await issueOtpChallenge({
        purpose,
        role,
        phone,
        userId,
        ipAddress: clientIp(req),
        cfg: env,
      });
      res.json(result);
    } catch (err) {
      if (err?.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
      throw err;
    }
  })
);

// POST /api/otp/register — Create a customer/worker account after verifying the mobile OTP
router.post(
  '/register',
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const role = parseRole(req.body?.role);
    const phone = normalizeOtpPhone(req.body?.phone);
    const table = accountTableForRole(role);
    const fullName = cleanStr(req.body?.full_name, 120);
    const email = cleanEmailOrNull(req.body?.email);
    const password = req.body?.password ? String(req.body.password) : '';

    if (!fullName) throw httpError(400, 'Full name is required');
    if (password && password.length < 6) {
      throw httpError(400, 'Password must be at least 6 characters');
    }
    if (role === 'worker' && req.body?.primary_service_slug === 'other' && !cleanStr(req.body?.custom_profession, 120)) {
      throw httpError(400, 'Please specify your custom profession');
    }

    // Validate everything that can fail before touching the OTP
    await assertPhoneAvailableForSignup(role, phone);
    await assertEmailAvailable(role, email);
    const serviceSlug = role === 'worker' ? await resolveServiceSlug(req.body?.primary_service_slug) : null;

    const { challengeId } = await verifyOtpChallenge({
      purpose: 'register',
      role,
      phone,
      otp: req.body?.otp,
      cfg: env,
    });
    const passwordHash = password ? await bcrypt.hash(password, 10) : null;

    const userRow = await withTransaction(async (conn) => {
      await consumeOtpChallenge(conn, challengeId);
      if (email) {
        const [dupEmail] = await conn.execute(
          `SELECT id FROM ${table} WHERE email = ? LIMIT 1 FOR UPDATE`,
          [email]
        );
        if (dupEmail.length) {
          throw httpError(409, 'An account with this email already exists', 'EMAIL_ALREADY_IN_USE');
        }
      }
      await claimVerifiedPhone(conn, table, phone, 0);

      let insertId;
      if (role === 'worker') {
        const [ins] = await conn.execute(
          `INSERT INTO workers
             (email, password_hash, full_name, phone, phone_country_code, mobile_verified, mobile_verified_at,
              city_area, primary_service_slug, custom_profession)
           VALUES (?, ?, ?, ?, '+91', 1, NOW(), ?, ?, ?)`,
          [
            email,
            passwordHash,
            fullName,
            phone,
            cleanStr(req.body?.city_area, 160) || null,
            serviceSlug,
            serviceSlug === 'other' ? cleanStr(req.body?.custom_profession, 120) || null : null,
          ]
        );
        insertId = ins.insertId;
        // Keep the many-to-many service list in sync with the primary profession
        await conn.execute(
          `INSERT IGNORE INTO worker_services (worker_id, service_id, quoted_rate, is_active)
           SELECT ?, id, 350.00, 1 FROM services WHERE slug = ? LIMIT 1`,
          [insertId, serviceSlug]
        );
      } else {
        const [ins] = await conn.execute(
          `INSERT INTO customers
             (email, password_hash, full_name, phone, phone_country_code, mobile_verified, mobile_verified_at)
           VALUES (?, ?, ?, ?, '+91', 1, NOW())`,
          [email, passwordHash, fullName, phone]
        );
        insertId = ins.insertId;
      }
      const [created] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [insertId]);
      return created[0];
    });

    const token = signAppToken({ id: userRow.id, role });
    res.status(201).json({ token, role, user: sanitizeSyncedUserRow(userRow, role) });
  })
);

// POST /api/otp/login — Passwordless sign-in for an account whose mobile number is verified
router.post(
  '/login',
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const role = parseRole(req.body?.role);
    const phone = normalizeOtpPhone(req.body?.phone);
    const table = accountTableForRole(role);
    await assertAccountExistsForPhone(role, phone);

    const { challengeId } = await verifyOtpChallenge({
      purpose: 'login',
      role,
      phone,
      otp: req.body?.otp,
      cfg: env,
    });

    const userRow = await withTransaction(async (conn) => {
      await consumeOtpChallenge(conn, challengeId);
      const [rows] = await conn.execute(
        `SELECT * FROM ${table} WHERE phone = ? AND mobile_verified = 1 LIMIT 1 FOR UPDATE`,
        [phone]
      );
      if (!rows.length) {
        throw httpError(404, 'No account is registered with this mobile number', 'ACCOUNT_NOT_FOUND');
      }
      if (!rows[0].is_active) {
        throw httpError(403, 'This account has been deactivated by admin', 'ACCOUNT_INACTIVE');
      }
      return rows[0];
    });

    const token = signAppToken({ id: userRow.id, role });
    res.json({ token, role, user: sanitizeSyncedUserRow(userRow, role) });
  })
);

// POST /api/otp/verify-mobile — Verify (or change) the signed-in user's mobile number
router.post(
  '/verify-mobile',
  requireAuth('customer', 'worker'),
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const { role, id: userId } = req.user;
    const phone = normalizeOtpPhone(req.body?.phone);
    const table = accountTableForRole(role);
    const fullName = cleanStr(req.body?.full_name, 120) || null;

    const { challengeId } = await verifyOtpChallenge({
      purpose: 'verify_mobile',
      role,
      phone,
      userId,
      otp: req.body?.otp,
      cfg: env,
    });

    const userRow = await withTransaction(async (conn) => {
      await consumeOtpChallenge(conn, challengeId);
      const [me] = await conn.execute(`SELECT id, is_active FROM ${table} WHERE id = ? LIMIT 1 FOR UPDATE`, [
        userId,
      ]);
      if (!me.length || !me[0].is_active) throw httpError(404, 'Account not found or inactive');
      await claimVerifiedPhone(conn, table, phone, userId);
      await conn.execute(
        `UPDATE ${table}
         SET phone = ?, phone_country_code = '+91', mobile_verified = 1, mobile_verified_at = NOW(),
             full_name = COALESCE(?, full_name)
         WHERE id = ?`,
        [phone, fullName, userId]
      );
      const [updated] = await conn.execute(`SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [userId]);
      return updated[0];
    });

    res.json({
      ok: true,
      mobile_verified: true,
      country_code: '+91',
      phone,
      user: sanitizeSyncedUserRow(userRow, role),
    });
  })
);

// POST /api/otp/reset-password — Reset password after proving ownership of the verified mobile
router.post(
  '/reset-password',
  otpVerifyLimiter,
  asyncHandler(async (req, res) => {
    const role = parseRole(req.body?.role);
    const phone = normalizeOtpPhone(req.body?.phone);
    const table = accountTableForRole(role);
    const newPassword = String(req.body?.new_password || '');
    if (newPassword.length < 6) {
      throw httpError(400, 'New password must be at least 6 characters');
    }
    await assertAccountExistsForPhone(role, phone);

    const { challengeId } = await verifyOtpChallenge({
      purpose: 'reset_password',
      role,
      phone,
      otp: req.body?.otp,
      cfg: env,
    });
    const newHash = await bcrypt.hash(newPassword, 12);

    await withTransaction(async (conn) => {
      await consumeOtpChallenge(conn, challengeId);
      const [rows] = await conn.execute(
        `SELECT id, is_active FROM ${table} WHERE phone = ? AND mobile_verified = 1 LIMIT 1 FOR UPDATE`,
        [phone]
      );
      if (!rows.length) {
        throw httpError(404, 'No account is registered with this mobile number', 'ACCOUNT_NOT_FOUND');
      }
      if (!rows[0].is_active) {
        throw httpError(403, 'This account has been deactivated by admin', 'ACCOUNT_INACTIVE');
      }
      await conn.execute(`UPDATE ${table} SET password_hash = ? WHERE id = ?`, [newHash, rows[0].id]);
    });

    res.json({ ok: true });
  })
);

export default router;
