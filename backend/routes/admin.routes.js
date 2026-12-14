import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { createNotification } from '../services/notifications.js';
import { asyncHandler, cleanStr, httpError } from '../utils/helpers.js';

const router = express.Router();

router.use(requireAuth('admin'));

// GET /api/admin/stats — Platform analytics
router.get(
  '/stats',
  asyncHandler(async (_req, res) => {
    const [[counts]] = await Promise.all([
      query(`
        SELECT
          (SELECT COUNT(*) FROM customers) AS total_customers,
          (SELECT COUNT(*) FROM workers) AS total_workers,
          (SELECT COUNT(*) FROM workers WHERE verification_status = 'PENDING') AS pending_verifications,
          (SELECT COUNT(*) FROM workers WHERE verification_status = 'APPROVED') AS verified_workers,
          (SELECT COUNT(*) FROM bookings) AS total_bookings,
          (SELECT COUNT(*) FROM bookings WHERE status = 'ACTIVE') AS active_bookings,
          (SELECT COUNT(*) FROM bookings WHERE status = 'COMPLETED') AS completed_bookings,
          (SELECT COUNT(*) FROM complaints WHERE status IN ('OPEN','IN_REVIEW')) AS open_complaints,
          (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE status = 'COMPLETED') AS gross_revenue,
          (SELECT COALESCE(SUM(commission_amount), 0) FROM payments WHERE status = 'COMPLETED') AS total_commission
      `),
    ]);

    const byStatus = await query(
      `SELECT status, COUNT(*) AS count FROM bookings GROUP BY status`
    );

    const settingsRows = await query('SELECT setting_key, setting_value FROM platform_settings');
    const settings = Object.fromEntries(settingsRows.map((r) => [r.setting_key, r.setting_value]));

    res.json({ stats: counts, bookingsByStatus: byStatus, settings });
  })
);

// GET /api/admin/customers
router.get(
  '/customers',
  asyncHandler(async (_req, res) => {
    const rows = await query(
      `SELECT c.id, c.full_name, c.email, c.phone, c.default_address, c.wallet_balance,
              c.is_active, c.created_at,
              (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = c.id) AS total_bookings
       FROM customers c ORDER BY c.id DESC`
    );
    res.json({ customers: rows });
  })
);

// PATCH /api/admin/customers/:id/status
router.patch(
  '/customers/:id/status',
  asyncHandler(async (req, res) => {
    const isActive = req.body?.is_active ? 1 : 0;
    await query('UPDATE customers SET is_active = ? WHERE id = ?', [isActive, Number(req.params.id)]);
    res.json({ ok: true });
  })
);

// GET /api/admin/workers — Workers with documents
router.get(
  '/workers',
  asyncHandler(async (_req, res) => {
    const workers = await query(
      `SELECT w.id, w.full_name, w.email, w.phone, w.city_area, w.primary_service_slug,
              w.custom_profession, w.experience_level, w.experience_years, w.hourly_rate,
              w.is_available, w.verification_status, w.verification_note, w.rating_avg,
              w.total_jobs, w.is_active, w.created_at,
              s.name AS service_name, s.icon AS service_icon
       FROM workers w
       LEFT JOIN services s ON s.slug = w.primary_service_slug
       ORDER BY CASE w.verification_status
         WHEN 'PENDING' THEN 1
         WHEN 'NEEDS_RESUBMISSION' THEN 2
         WHEN 'APPROVED' THEN 3
         WHEN 'REJECTED' THEN 4
         ELSE 5
       END, w.id DESC`
    );
    const docs = await query('SELECT * FROM worker_documents ORDER BY id DESC');
    const docMap = {};
    for (const d of docs) {
      if (!docMap[d.worker_id]) docMap[d.worker_id] = [];
      docMap[d.worker_id].push({
        ...d,
        file_url: `/api/documents/${d.id}/file`,
      });
    }
    res.json({
      workers: workers.map((w) => ({ ...w, documents: docMap[w.id] || [] })),
    });
  })
);

// PATCH /api/admin/workers/:id/verify — Approve or reject worker verification
router.patch(
  '/workers/:id/verify',
  asyncHandler(async (req, res) => {
    const workerId = Number(req.params.id);
    const status = cleanStr(req.body?.verification_status, 32);
    const note = cleanStr(req.body?.note, 255);
    if (!['APPROVED', 'REJECTED', 'NEEDS_RESUBMISSION', 'PENDING'].includes(status)) {
      throw httpError(400, 'Invalid verification status');
    }

    await withTransaction(async (conn) => {
      await conn.execute(
        'UPDATE workers SET verification_status = ?, verification_note = ? WHERE id = ?',
        [status, note || null, workerId]
      );
      if (status === 'APPROVED') {
        await conn.execute(
          `UPDATE worker_documents SET status = 'APPROVED', reviewed_by = ?, reviewed_at = NOW() WHERE worker_id = ?`,
          [req.user.id, workerId]
        );
      }
      await createNotification(
        {
          recipientRole: 'WORKER',
          recipientId: workerId,
          title: `Verification ${status}`,
          message:
            status === 'APPROVED'
              ? 'Your worker profile & documents are approved! You can now go online and accept jobs.'
              : note || `Admin updated your verification status to ${status}.`,
        },
        conn
      );
    });

    res.json({ ok: true });
  })
);

// PATCH /api/admin/documents/:docId/review
router.patch(
  '/documents/:docId/review',
  asyncHandler(async (req, res) => {
    const docId = Number(req.params.docId);
    const status = cleanStr(req.body?.status, 20);
    const reason = cleanStr(req.body?.rejection_reason, 255);
    if (!['APPROVED', 'REJECTED'].includes(status)) {
      throw httpError(400, 'Document review status must be APPROVED or REJECTED');
    }

    await query(
      `UPDATE worker_documents
       SET status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = NOW()
       WHERE id = ?`,
      [status, status === 'REJECTED' ? reason || 'Document unclear' : null, req.user.id, docId]
    );
    res.json({ ok: true });
  })
);

// PATCH /api/admin/workers/:id/status
router.patch(
  '/workers/:id/status',
  asyncHandler(async (req, res) => {
    const isActive = req.body?.is_active ? 1 : 0;
    await query('UPDATE workers SET is_active = ? WHERE id = ?', [isActive, Number(req.params.id)]);
    res.json({ ok: true });
  })
);

// GET /api/admin/bookings
router.get(
  '/bookings',
  asyncHandler(async (_req, res) => {
    const rows = await query(
      `SELECT b.*, s.name AS service_name, s.icon AS service_icon,
              c.full_name AS customer_name, c.phone AS customer_phone,
              w.full_name AS worker_name, w.phone AS worker_phone
       FROM bookings b
       LEFT JOIN services s ON s.slug = b.service_slug
       JOIN customers c ON c.id = b.customer_id
       LEFT JOIN workers w ON w.id = b.worker_id
       ORDER BY b.id DESC LIMIT 100`
    );
    res.json({ bookings: rows });
  })
);

// GET /api/admin/services
router.get(
  '/services',
  asyncHandler(async (_req, res) => {
    const rows = await query('SELECT * FROM services ORDER BY sort_order ASC, id ASC');
    res.json({ services: rows });
  })
);

// POST /api/admin/services
router.post(
  '/services',
  asyncHandler(async (req, res) => {
    const slug = cleanStr(req.body?.slug, 64).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const name = cleanStr(req.body?.name, 120);
    const icon = cleanStr(req.body?.icon || '🔧', 16);
    const description = cleanStr(req.body?.description, 255);

    if (!slug || !name) throw httpError(400, 'Slug and name are required');
    await query(
      `INSERT INTO services (slug, name, icon, description, sort_order)
       VALUES (?, ?, ?, ?, 99)`,
      [slug, name, icon, description || null]
    );
    const services = await query('SELECT * FROM services ORDER BY sort_order ASC, id ASC');
    res.status(201).json({ services });
  })
);

// PATCH /api/admin/services/:id
router.patch(
  '/services/:id',
  asyncHandler(async (req, res) => {
    const isActive = req.body?.is_active ? 1 : 0;
    await query('UPDATE services SET is_active = ? WHERE id = ?', [isActive, Number(req.params.id)]);
    const services = await query('SELECT * FROM services ORDER BY sort_order ASC, id ASC');
    res.json({ services });
  })
);

// PUT /api/admin/settings — Commission & platform config
router.put(
  '/settings',
  asyncHandler(async (req, res) => {
    const comm = Number(req.body?.commission_percent ?? 0);
    if (Number.isNaN(comm) || comm < 0 || comm > 50) {
      throw httpError(400, 'Commission percentage must be between 0 and 50');
    }
    await query(
      `INSERT INTO platform_settings (setting_key, setting_value)
       VALUES ('commission_percent', ?)
       ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
      [String(comm)]
    );
    res.json({ commission_percent: comm });
  })
);

// GET /api/admin/complaints
router.get(
  '/complaints',
  asyncHandler(async (_req, res) => {
    const rows = await query('SELECT * FROM complaints ORDER BY id DESC');
    res.json({ complaints: rows });
  })
);

// PATCH /api/admin/complaints/:id
router.patch(
  '/complaints/:id',
  asyncHandler(async (req, res) => {
    const status = cleanStr(req.body?.status, 20);
    const adminNotes = cleanStr(req.body?.admin_notes, 2000);
    if (!['OPEN', 'IN_REVIEW', 'RESOLVED', 'DISMISSED'].includes(status)) {
      throw httpError(400, 'Invalid complaint status');
    }
    await query(
      'UPDATE complaints SET status = ?, admin_notes = ?, resolved_by = ? WHERE id = ?',
      [status, adminNotes || null, req.user.id, Number(req.params.id)]
    );
    const cRows = await query(
      'SELECT raised_by_role, raised_by_id, booking_id, subject FROM complaints WHERE id = ? LIMIT 1',
      [Number(req.params.id)]
    );
    if (cRows.length) {
      await createNotification({
        recipientRole: cRows[0].raised_by_role,
        recipientId: cRows[0].raised_by_id,
        bookingId: cRows[0].booking_id || null,
        title: `Support Ticket #${req.params.id}: ${status}`,
        message: `${cRows[0].subject}${adminNotes ? ` — ${adminNotes}` : ''}`,
      });
    }
    res.json({ ok: true });
  })
);

export default router;
