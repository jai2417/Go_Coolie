import express from 'express';
import path from 'path';
import { query, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { persistValidatedUpload, upload } from '../middleware/upload.js';
import {
  asyncHandler,
  cleanStr,
  httpError,
  isValidIndianPhone,
  normalizePhone,
} from '../utils/helpers.js';

const router = express.Router();

router.use(requireAuth('customer'));

// GET /api/customers/profile
router.get(
  '/profile',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT id, supabase_uid, email, full_name, phone_country_code, phone, mobile_verified, mobile_verified_at,
              gender, age, avatar_url, default_address, latitude, longitude, wallet_balance, created_at
       FROM customers WHERE id = ?`,
      [req.user.id]
    );
    if (!rows.length) throw httpError(404, 'Customer not found');
    const addresses = await query(
      'SELECT * FROM customer_addresses WHERE customer_id = ? ORDER BY is_default DESC, id DESC',
      [req.user.id]
    );
    res.json({ customer: rows[0], addresses });
  })
);

// PUT /api/customers/profile
router.put(
  '/profile',
  asyncHandler(async (req, res) => {
    const { full_name, phone, gender, age, default_address, latitude, longitude } = req.body || {};
    const cleanName = cleanStr(full_name, 120);
    if (!cleanName) throw httpError(400, 'Full name is required');

    let cleanPhone = null;
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      if (!isValidIndianPhone(phone)) {
        throw httpError(400, 'Please enter a valid 10-digit mobile number starting with 6-9');
      }
      cleanPhone = normalizePhone(phone);
      const dup = await query(
        'SELECT id FROM customers WHERE phone = ? AND id <> ? LIMIT 1',
        [cleanPhone, req.user.id]
      );
      if (dup.length) {
        throw httpError(409, 'This mobile number is already linked to another customer account');
      }
    }

    const validGender = ['Male', 'Female', 'Other', 'Prefer not to say'].includes(gender)
      ? gender
      : null;
    const numAge = age !== undefined && age !== null && age !== '' ? Number(age) : null;
    if (numAge !== null && (Number.isNaN(numAge) || numAge < 13 || numAge > 120)) {
      throw httpError(400, 'Age must be between 13 and 120');
    }

    const existingRows = await query(
      'SELECT phone, mobile_verified FROM customers WHERE id = ? LIMIT 1',
      [req.user.id]
    );
    const currentPhone = existingRows[0]?.phone || null;
    const isCurrentlyVerified = Boolean(existingRows[0]?.mobile_verified);
    const phoneChanged = Boolean(cleanPhone && cleanPhone !== currentPhone);

    if (isCurrentlyVerified && phoneChanged) {
      throw httpError(
        409,
        'Your verified mobile number cannot be overwritten directly. Please verify the new number via OTP.',
        'VERIFIED_PHONE_LOCKED'
      );
    }

    await query(
      `UPDATE customers
       SET full_name = ?,
           phone = COALESCE(?, phone),
           mobile_verified = CASE WHEN ? = 1 THEN 0 ELSE mobile_verified END,
           mobile_verified_at = CASE WHEN ? = 1 THEN NULL ELSE mobile_verified_at END,
           gender = ?,
           age = ?,
           default_address = COALESCE(?, default_address),
           latitude = COALESCE(?, latitude),
           longitude = COALESCE(?, longitude)
       WHERE id = ?`,
      [
        cleanName,
        cleanPhone,
        phoneChanged ? 1 : 0,
        phoneChanged ? 1 : 0,
        validGender,
        numAge,
        default_address ? cleanStr(default_address, 255) : null,
        latitude !== undefined && latitude !== null && latitude !== '' ? Number(latitude) : null,
        longitude !== undefined && longitude !== null && longitude !== '' ? Number(longitude) : null,
        req.user.id,
      ]
    );

    const updated = await query(
      `SELECT id, supabase_uid, email, full_name, phone_country_code, phone, mobile_verified, mobile_verified_at,
              gender, age, avatar_url, default_address, latitude, longitude, wallet_balance, created_at
       FROM customers WHERE id = ?`,
      [req.user.id]
    );
    res.json({ customer: updated[0] });
  })
);

// POST /api/customers/avatar
router.post(
  '/avatar',
  upload.single('avatar'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw httpError(400, 'Avatar image file is required');
    const saved = persistValidatedUpload(req.file, {
      targetDir: path.join(env.storage.publicUploadDir, 'avatars'),
      allowPdf: false,
    });
    const url = `/uploads/avatars/${saved.filename}`;
    await query('UPDATE customers SET avatar_url = ? WHERE id = ?', [url, req.user.id]);
    res.json({ avatar_url: url });
  })
);

// POST /api/customers/addresses
router.post(
  '/addresses',
  asyncHandler(async (req, res) => {
    const label = cleanStr(req.body?.label || 'Home', 60);
    const addressLine = cleanStr(req.body?.address_line, 255);
    const lat = req.body?.latitude != null ? Number(req.body.latitude) : null;
    const lng = req.body?.longitude != null ? Number(req.body.longitude) : null;
    const isDefault = Boolean(req.body?.is_default);

    if (!addressLine) throw httpError(400, 'Address line is required');

    await withTransaction(async (conn) => {
      if (isDefault) {
        await conn.execute('UPDATE customer_addresses SET is_default = 0 WHERE customer_id = ?', [
          req.user.id,
        ]);
        await conn.execute(
          'UPDATE customers SET default_address = ?, latitude = COALESCE(?, latitude), longitude = COALESCE(?, longitude) WHERE id = ?',
          [addressLine, lat, lng, req.user.id]
        );
      }
      await conn.execute(
        'INSERT INTO customer_addresses (customer_id, label, address_line, latitude, longitude, is_default) VALUES (?, ?, ?, ?, ?, ?)',
        [req.user.id, label, addressLine, lat, lng, isDefault ? 1 : 0]
      );
    });

    const addresses = await query(
      'SELECT * FROM customer_addresses WHERE customer_id = ? ORDER BY is_default DESC, id DESC',
      [req.user.id]
    );
    res.status(201).json({ addresses });
  })
);

// DELETE /api/customers/addresses/:id
router.delete(
  '/addresses/:id',
  asyncHandler(async (req, res) => {
    await query('DELETE FROM customer_addresses WHERE id = ? AND customer_id = ?', [
      Number(req.params.id),
      req.user.id,
    ]);
    const addresses = await query(
      'SELECT * FROM customer_addresses WHERE customer_id = ? ORDER BY is_default DESC, id DESC',
      [req.user.id]
    );
    res.json({ addresses });
  })
);

// GET /api/customers/wallet
router.get(
  '/wallet',
  asyncHandler(async (req, res) => {
    const cust = await query('SELECT wallet_balance FROM customers WHERE id = ?', [req.user.id]);
    const tx = await query(
      'SELECT * FROM wallet_transactions WHERE customer_id = ? ORDER BY id DESC LIMIT 30',
      [req.user.id]
    );
    res.json({ balance: Number(cust[0]?.wallet_balance || 0), transactions: tx });
  })
);

// POST /api/customers/wallet/topup — Disabled: wallet funds require verified payment gateway webhook
router.post(
  '/wallet/topup',
  asyncHandler(async (_req, _res) => {
    throw httpError(
      503,
      'Direct wallet top-up is disabled. Wallet credits are applied only after a verified payment gateway webhook.',
      'WALLET_TOPUP_DISABLED'
    );
  })
);

export default router;
