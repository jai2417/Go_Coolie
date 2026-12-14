import express from 'express';
import path from 'path';
import { query } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { persistValidatedUpload, upload } from '../middleware/upload.js';
import {
  asyncHandler,
  cleanStr,
  haversineKm,
  httpError,
  isValidIndianPhone,
  normalizePhone,
} from '../utils/helpers.js';

const router = express.Router();

function sanitizeDocumentRow(doc) {
  return {
    ...doc,
    file_url: `/api/documents/${doc.id}/file`,
  };
}

function approximateCoord(val) {
  if (val == null || Number.isNaN(Number(val))) return null;
  // Round to ~500m grid so map pins show approximate neighborhood only
  return Math.round(Number(val) * 200) / 200;
}

// GET /api/workers/discover — Public/Customer discovery of approved, active, available workers
router.get(
  '/discover',
  asyncHandler(async (req, res) => {
    const service = cleanStr(req.query.service, 64);
    const lat = req.query.lat != null && req.query.lat !== '' ? Number(req.query.lat) : null;
    const lng = req.query.lng != null && req.query.lng !== '' ? Number(req.query.lng) : null;

    let sql = `
      SELECT w.id, w.full_name, w.city_area, w.primary_service_slug, w.custom_profession,
             w.experience_level, w.experience_years, w.service_radius_km,
             w.latitude, w.longitude, w.bio, w.hourly_rate, w.avatar_url,
             w.is_available, w.verification_status, w.rating_avg, w.total_jobs, w.trust_points,
             s.name AS service_name, s.icon AS service_icon
      FROM workers w
      LEFT JOIN services s ON s.slug = w.primary_service_slug
      WHERE w.is_active = 1 AND w.is_available = 1 AND w.verification_status = 'APPROVED' AND w.mobile_verified = 1
    `;
    const params = [];

    if (service && service !== 'all') {
      sql += ` AND (
        w.primary_service_slug = ?
        OR EXISTS (
          SELECT 1 FROM worker_services ws
          JOIN services s2 ON s2.id = ws.service_id
          WHERE ws.worker_id = w.id AND s2.slug = ? AND ws.is_active = 1
        )
      )`;
      params.push(service, service);
    }

    sql += ` ORDER BY w.rating_avg DESC, w.total_jobs DESC, w.id DESC`;

    const rows = await query(sql, params);
    const enriched = rows
      .map((w) => {
        const dist = haversineKm(lat, lng, w.latitude, w.longitude);
        const etaMin = dist !== null ? Math.max(5, Math.round(dist * 4 + 3)) : 12;
        const { latitude, longitude, ...safeWorker } = w;
        return {
          ...safeWorker,
          approx_lat: approximateCoord(latitude),
          approx_lng: approximateCoord(longitude),
          distance_km: dist,
          eta_minutes: etaMin,
        };
      })
      .filter((w) => w.distance_km === null || w.distance_km <= Number(w.service_radius_km || 20));

    res.json({ workers: enriched });
  })
);

// GET /api/workers/public/:id — Public approved worker profile + reviews (no exact address or coords)
router.get(
  '/public/:id',
  asyncHandler(async (req, res) => {
    const workerId = Number(req.params.id);
    const rows = await query(
      `SELECT w.id, w.full_name, w.city_area, w.primary_service_slug, w.custom_profession,
              w.experience_level, w.experience_years, w.service_radius_km, w.bio, w.hourly_rate,
              w.avatar_url, w.is_available, w.verification_status, w.rating_avg, w.total_jobs,
              w.trust_points, s.name AS service_name, s.icon AS service_icon
       FROM workers w
       LEFT JOIN services s ON s.slug = w.primary_service_slug
       WHERE w.id = ? AND w.is_active = 1 AND w.verification_status = 'APPROVED' AND w.mobile_verified = 1`,
      [workerId]
    );
    if (!rows.length) throw httpError(404, 'Worker not found');
    const reviews = await query(
      `SELECT r.id, r.rating, r.tags_json, r.comment, r.created_at, c.full_name AS customer_name
       FROM reviews r
       JOIN customers c ON c.id = r.customer_id
       WHERE r.worker_id = ?
       ORDER BY r.id DESC LIMIT 20`,
      [workerId]
    );
    res.json({ worker: rows[0], reviews });
  })
);

// Protected worker portal routes below
router.use(requireAuth('worker'));

// GET /api/workers/profile
router.get(
  '/profile',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT id, supabase_uid, email, full_name, phone_country_code, phone, mobile_verified, mobile_verified_at,
              dob, gender, city_area, primary_service_slug, custom_profession, experience_level,
              experience_years, service_radius_km, home_address, latitude, longitude, bio, hourly_rate,
              upi_id, avatar_url, is_available, verification_status, verification_note,
              rating_avg, total_jobs, trust_points, created_at
       FROM workers WHERE id = ?`,
      [req.user.id]
    );
    if (!rows.length) throw httpError(404, 'Worker profile not found');
    const docs = await query(
      'SELECT * FROM worker_documents WHERE worker_id = ? ORDER BY id DESC',
      [req.user.id]
    );
    const reviews = await query(
      `SELECT r.id, r.rating, r.tags_json, r.comment, r.created_at, c.full_name AS customer_name
       FROM reviews r
       JOIN customers c ON c.id = r.customer_id
       WHERE r.worker_id = ?
       ORDER BY r.id DESC LIMIT 20`,
      [req.user.id]
    );
    res.json({ worker: rows[0], documents: docs.map(sanitizeDocumentRow), reviews });
  })
);

// PUT /api/workers/profile
router.put(
  '/profile',
  asyncHandler(async (req, res) => {
    const {
      full_name,
      phone,
      dob,
      gender,
      city_area,
      primary_service_slug,
      custom_profession,
      experience_level,
      experience_years,
      service_radius_km,
      home_address,
      latitude,
      longitude,
      bio,
      hourly_rate,
      upi_id,
    } = req.body || {};

    const cleanName = cleanStr(full_name, 120);
    if (!cleanName) throw httpError(400, 'Full name is required');

    let cleanPhone = null;
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      if (!isValidIndianPhone(phone)) {
        throw httpError(400, 'Valid 10-digit mobile number is required');
      }
      cleanPhone = normalizePhone(phone);
      const dup = await query(
        'SELECT id FROM workers WHERE phone = ? AND id <> ? LIMIT 1',
        [cleanPhone, req.user.id]
      );
      if (dup.length) {
        throw httpError(409, 'This mobile number is already registered with another worker');
      }
    }

    const rate = hourly_rate != null ? Number(hourly_rate) : 350;
    if (Number.isNaN(rate) || rate < 50 || rate > 10000) {
      throw httpError(400, 'Hourly rate must be between ₹50 and ₹10,000');
    }

    const radius = service_radius_km != null ? Number(service_radius_km) : 5;
    const validExp = ['Beginner', 'Skilled', 'Expert'].includes(experience_level)
      ? experience_level
      : 'Skilled';
    const validGender = ['Male', 'Female', 'Other', 'Prefer not to say'].includes(gender)
      ? gender
      : null;

    const nextLat =
      latitude !== undefined && latitude !== null && latitude !== '' ? Number(latitude) : null;
    const nextLng =
      longitude !== undefined && longitude !== null && longitude !== '' ? Number(longitude) : null;
    const hasCoords = nextLat !== null && nextLng !== null && !Number.isNaN(nextLat) && !Number.isNaN(nextLng);

    const primarySlug = cleanStr(primary_service_slug, 64) || 'other';

    const existingRows = await query(
      'SELECT phone, mobile_verified FROM workers WHERE id = ? LIMIT 1',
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
      `UPDATE workers
       SET full_name = ?,
           phone = COALESCE(?, phone),
           mobile_verified = CASE WHEN ? = 1 THEN 0 ELSE mobile_verified END,
           mobile_verified_at = CASE WHEN ? = 1 THEN NULL ELSE mobile_verified_at END,
           is_available = CASE WHEN ? = 1 THEN 0 ELSE is_available END,
           dob = COALESCE(?, dob),
           gender = COALESCE(?, gender),
           city_area = ?,
           primary_service_slug = ?,
           custom_profession = ?,
           experience_level = ?,
           experience_years = ?,
           service_radius_km = ?,
           home_address = ?,
           latitude = COALESCE(?, latitude),
           longitude = COALESCE(?, longitude),
           location_updated_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE location_updated_at END,
           bio = ?,
           hourly_rate = ?,
           upi_id = ?
       WHERE id = ?`,
      [
        cleanName,
        cleanPhone,
        phoneChanged ? 1 : 0,
        phoneChanged ? 1 : 0,
        phoneChanged ? 1 : 0,
        dob || null,
        validGender,
        cleanStr(city_area, 160) || null,
        primarySlug,
        cleanStr(custom_profession, 120) || null,
        validExp,
        Math.max(0, Math.min(60, Number(experience_years ?? 1))),
        Math.max(1, Math.min(50, Number.isNaN(radius) ? 5 : radius)),
        cleanStr(home_address, 255) || null,
        hasCoords ? nextLat : null,
        hasCoords ? nextLng : null,
        hasCoords ? 1 : 0,
        cleanStr(bio, 500) || null,
        rate,
        cleanStr(upi_id, 120) || null,
        req.user.id,
      ]
    );

    // Keep worker_services synced with primary service & rate
    await query(
      `INSERT INTO worker_services (worker_id, service_id, quoted_rate, is_active)
       SELECT ?, id, ?, 1 FROM services WHERE slug = ? LIMIT 1
       ON CONFLICT (worker_id, service_id) DO UPDATE SET quoted_rate = EXCLUDED.quoted_rate, is_active = 1`,
      [req.user.id, rate, primarySlug]
    );

    const updated = await query('SELECT * FROM workers WHERE id = ?', [req.user.id]);
    const worker = { ...updated[0] };
    delete worker.password_hash;
    res.json({ worker });
  })
);

// PATCH /api/workers/availability
router.patch(
  '/availability',
  asyncHandler(async (req, res) => {
    const isAvailable = req.body?.is_available ? 1 : 0;
    if (isAvailable) {
      const wRows = await query(
        'SELECT phone, mobile_verified FROM workers WHERE id = ? LIMIT 1',
        [req.user.id]
      );
      if (
        !wRows.length ||
        !wRows[0].phone ||
        !isValidIndianPhone(wRows[0].phone) ||
        !wRows[0].mobile_verified
      ) {
        throw httpError(
          403,
          'Please verify your mobile number via OTP before going online to receive service requests.',
          'MOBILE_VERIFICATION_REQUIRED'
        );
      }
    }
    await query('UPDATE workers SET is_available = ? WHERE id = ?', [isAvailable, req.user.id]);
    res.json({ is_available: Boolean(isAvailable) });
  })
);

// POST /api/workers/avatar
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
    await query('UPDATE workers SET avatar_url = ? WHERE id = ?', [url, req.user.id]);
    res.json({ avatar_url: url });
  })
);

// POST /api/workers/documents
router.post(
  '/documents',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const docType = cleanStr(req.body?.doc_type, 40);
    const validTypes = [
      'AADHAAR_FRONT',
      'AADHAAR_BACK',
      'SELFIE_WITH_ID',
      'EXPERIENCE_CERT',
      'SKILL_PROOF',
    ];
    if (!validTypes.includes(docType)) {
      throw httpError(400, 'Invalid document type');
    }
    if (!req.file) {
      throw httpError(400, 'Document file is required');
    }

    const saved = persistValidatedUpload(req.file, {
      targetDir: path.join(env.storage.privateUploadDir, 'documents'),
      allowPdf: true,
    });
    const privateRef = `private:${saved.filename}`;
    await query(
      `INSERT INTO worker_documents (worker_id, doc_type, file_url, file_name, status, rejection_reason)
       VALUES (?, ?, ?, ?, 'PENDING', NULL)
       ON CONFLICT (worker_id, doc_type) DO UPDATE SET
         file_url = EXCLUDED.file_url,
         file_name = EXCLUDED.file_name,
         status = 'PENDING',
         rejection_reason = NULL,
         reviewed_at = NULL`,
      [req.user.id, docType, privateRef, cleanStr(req.file.originalname, 255)]
    );

    // Move worker back to PENDING if they had NEEDS_RESUBMISSION or REJECTED
    await query(
      `UPDATE workers SET verification_status = 'PENDING'
       WHERE id = ? AND verification_status IN ('REJECTED', 'NEEDS_RESUBMISSION')`,
      [req.user.id]
    );

    const docs = await query(
      'SELECT * FROM worker_documents WHERE worker_id = ? ORDER BY id DESC',
      [req.user.id]
    );
    res.status(201).json({ documents: docs.map(sanitizeDocumentRow) });
  })
);

// GET /api/workers/earnings
router.get(
  '/earnings',
  asyncHandler(async (req, res) => {
    const summaryRows = await query(
      `SELECT
         COALESCE(SUM(CASE WHEN p.status = 'COMPLETED' AND p.created_at::date = CURRENT_DATE THEN p.net_worker_amount ELSE 0 END), 0) AS today_earnings,
         COALESCE(SUM(CASE WHEN p.status = 'COMPLETED' AND p.created_at >= (CURRENT_DATE - INTERVAL '7 days') THEN p.net_worker_amount ELSE 0 END), 0) AS week_earnings,
         COALESCE(SUM(CASE WHEN p.status = 'COMPLETED' AND DATE_TRUNC('month', p.created_at) = DATE_TRUNC('month', CURRENT_DATE) THEN p.net_worker_amount ELSE 0 END), 0) AS month_earnings,
         COALESCE(SUM(CASE WHEN p.status = 'COMPLETED' THEN p.net_worker_amount ELSE 0 END), 0) AS total_earnings,
         COALESCE(SUM(CASE WHEN p.status IN ('PENDING', 'AWAITING_CONFIRMATION') THEN p.net_worker_amount ELSE 0 END), 0) AS pending_earnings,
         SUM(CASE WHEN p.status = 'COMPLETED' THEN 1 ELSE 0 END) AS total_paid_jobs
       FROM payments p
       WHERE p.worker_id = ?`,
      [req.user.id]
    );

    const recentJobs = await query(
      `SELECT b.id, b.service_slug, b.custom_service, b.duration_seconds, b.total_amount,
              b.worker_completed_at, s.name AS service_name, s.icon AS service_icon,
              r.rating, p.status AS payment_status, p.method AS payment_method,
              p.commission_amount, p.net_worker_amount
       FROM bookings b
       LEFT JOIN services s ON s.slug = b.service_slug
       LEFT JOIN reviews r ON r.booking_id = b.id
       LEFT JOIN payments p ON p.booking_id = b.id
       WHERE b.worker_id = ? AND b.status = 'COMPLETED'
       ORDER BY b.id DESC LIMIT 20`,
      [req.user.id]
    );

    const weeklyBreakdown = await query(
      `SELECT TO_CHAR(created_at, 'Dy') AS day_label,
              created_at::date AS day_date,
              COALESCE(SUM(net_worker_amount), 0) AS amount
       FROM payments
       WHERE worker_id = ? AND status = 'COMPLETED'
         AND created_at >= (CURRENT_DATE - INTERVAL '6 days')
       GROUP BY created_at::date, TO_CHAR(created_at, 'Dy')
       ORDER BY day_date ASC`,
      [req.user.id]
    );

    res.json({
      summary: summaryRows[0],
      recentJobs,
      weeklyBreakdown,
    });
  })
);

// GET /api/workers/me/services — Worker's offered services & rates
router.get(
  '/me/services',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT ws.id, ws.service_id, s.slug, s.name, s.icon, ws.skills, ws.quoted_rate, ws.is_active
       FROM worker_services ws
       JOIN services s ON s.id = ws.service_id
       WHERE ws.worker_id = ?
       ORDER BY s.sort_order ASC, s.id ASC`,
      [req.user.id]
    );
    res.json({ services: rows });
  })
);

// PUT /api/workers/me/services — Upsert offered services for current worker
router.put(
  '/me/services',
  asyncHandler(async (req, res) => {
    const items = Array.isArray(req.body?.services) ? req.body.services : [];
    for (const item of items) {
      const slug = cleanStr(item?.slug, 64);
      if (!slug) continue;
      const rate = item?.quoted_rate != null ? Number(item.quoted_rate) : null;
      const skills = cleanStr(item?.skills, 255) || null;
      const isActive = item?.is_active === false || item?.is_active === 0 ? 0 : 1;
      await query(
        `INSERT INTO worker_services (worker_id, service_id, skills, quoted_rate, is_active)
         SELECT ?, id, ?, ?, ? FROM services WHERE slug = ? LIMIT 1
         ON CONFLICT (worker_id, service_id) DO UPDATE SET
           skills = EXCLUDED.skills,
           quoted_rate = EXCLUDED.quoted_rate,
           is_active = EXCLUDED.is_active`,
        [req.user.id, skills, rate !== null && !Number.isNaN(rate) ? rate : null, isActive, slug]
      );
    }
    const rows = await query(
      `SELECT ws.id, ws.service_id, s.slug, s.name, s.icon, ws.skills, ws.quoted_rate, ws.is_active
       FROM worker_services ws
       JOIN services s ON s.id = ws.service_id
       WHERE ws.worker_id = ?
       ORDER BY s.sort_order ASC, s.id ASC`,
      [req.user.id]
    );
    res.json({ services: rows });
  })
);

// GET /api/workers/me/availability — Worker's availability slots
router.get(
  '/me/availability',
  asyncHandler(async (req, res) => {
    const slots = await query(
      `SELECT id, available_date, weekday, start_time, end_time, is_available
       FROM worker_availability
       WHERE worker_id = ?
       ORDER BY available_date ASC, weekday ASC, start_time ASC`,
      [req.user.id]
    );
    res.json({ slots });
  })
);

// PUT /api/workers/me/availability — Replace worker's availability slots
router.put(
  '/me/availability',
  asyncHandler(async (req, res) => {
    const slots = Array.isArray(req.body?.slots) ? req.body.slots : [];
    await query('DELETE FROM worker_availability WHERE worker_id = ?', [req.user.id]);
    for (const slot of slots) {
      if (!slot?.start_time || !slot?.end_time) continue;
      const weekday =
        slot.weekday !== undefined && slot.weekday !== null && slot.weekday !== ''
          ? Math.max(0, Math.min(6, Number(slot.weekday)))
          : null;
      await query(
        `INSERT INTO worker_availability (worker_id, available_date, weekday, start_time, end_time, is_available)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          req.user.id,
          slot.available_date || null,
          weekday,
          String(slot.start_time),
          String(slot.end_time),
          slot.is_available === false || slot.is_available === 0 ? 0 : 1,
        ]
      );
    }
    const saved = await query(
      `SELECT id, available_date, weekday, start_time, end_time, is_available
       FROM worker_availability
       WHERE worker_id = ?
       ORDER BY available_date ASC, weekday ASC, start_time ASC`,
      [req.user.id]
    );
    res.json({ slots: saved });
  })
);

export default router;
