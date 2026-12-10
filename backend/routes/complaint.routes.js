import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, cleanStr, httpError } from '../utils/helpers.js';

const router = express.Router();

router.use(requireAuth('customer', 'worker'));

// GET /api/complaints/mine
router.get(
  '/mine',
  asyncHandler(async (req, res) => {
    const role = req.user.role.toUpperCase();
    const rows = await query(
      `SELECT * FROM complaints WHERE raised_by_role = ? AND raised_by_id = ? ORDER BY id DESC`,
      [role, req.user.id]
    );
    res.json({ complaints: rows });
  })
);

// POST /api/complaints
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const bookingId = req.body?.booking_id ? Number(req.body.booking_id) : null;
    const subject = cleanStr(req.body?.subject, 160);
    const description = cleanStr(req.body?.description, 2000);

    if (!subject || !description) {
      throw httpError(400, 'Subject and description are required');
    }

    if (bookingId !== null) {
      if (!Number.isInteger(bookingId) || bookingId <= 0) {
        throw httpError(400, 'Invalid booking reference');
      }
      const bRows = await query(
        'SELECT id, customer_id, worker_id FROM bookings WHERE id = ? LIMIT 1',
        [bookingId]
      );
      if (!bRows.length) {
        throw httpError(404, 'Referenced booking not found');
      }
      const isOwner =
        (req.user.role === 'customer' && bRows[0].customer_id === req.user.id) ||
        (req.user.role === 'worker' && bRows[0].worker_id === req.user.id);
      if (!isOwner) {
        throw httpError(403, 'You can only file complaints on your own bookings');
      }
    }

    const role = req.user.role.toUpperCase();
    const result = await query(
      `INSERT INTO complaints (booking_id, raised_by_role, raised_by_id, subject, description)
       VALUES (?, ?, ?, ?, ?)`,
      [bookingId, role, req.user.id, subject, description]
    );

    const created = await query('SELECT * FROM complaints WHERE id = ?', [result.insertId]);
    res.status(201).json({ complaint: created[0] });
  })
);

export default router;
