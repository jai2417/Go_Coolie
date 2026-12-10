import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, httpError } from '../utils/helpers.js';

const router = express.Router();

router.use(requireAuth('customer', 'worker', 'admin'));

// GET /api/notifications — Fetch current user's recent notifications & unread count
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const role = req.user.role.toUpperCase();
    const userId = req.user.id;

    const notifications = await query(
      `SELECT id, recipient_role, recipient_id, booking_id, title, message, read_at, created_at
       FROM notifications
       WHERE recipient_role = ? AND recipient_id = ?
       ORDER BY id DESC
       LIMIT 40`,
      [role, userId]
    );

    const unreadRows = await query(
      `SELECT COUNT(*) AS cnt
       FROM notifications
       WHERE recipient_role = ? AND recipient_id = ? AND read_at IS NULL`,
      [role, userId]
    );

    res.json({
      notifications,
      unreadCount: Number(unreadRows[0]?.cnt || 0),
    });
  })
);

// PATCH /api/notifications/read-all — Mark all notifications as read
router.patch(
  '/read-all',
  asyncHandler(async (req, res) => {
    const role = req.user.role.toUpperCase();
    await query(
      `UPDATE notifications
       SET read_at = NOW()
       WHERE recipient_role = ? AND recipient_id = ? AND read_at IS NULL`,
      [role, req.user.id]
    );
    res.json({ ok: true });
  })
);

// PATCH /api/notifications/:id/read — Mark a single notification as read
router.patch(
  '/:id/read',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw httpError(400, 'Invalid notification ID');
    }
    const role = req.user.role.toUpperCase();
    await query(
      `UPDATE notifications
       SET read_at = COALESCE(read_at, NOW())
       WHERE id = ? AND recipient_role = ? AND recipient_id = ?`,
      [id, role, req.user.id]
    );
    res.json({ ok: true });
  })
);

// DELETE /api/notifications/:id — Delete a notification
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw httpError(400, 'Invalid notification ID');
    }
    const role = req.user.role.toUpperCase();
    await query(
      `DELETE FROM notifications WHERE id = ? AND recipient_role = ? AND recipient_id = ?`,
      [id, role, req.user.id]
    );
    res.json({ ok: true });
  })
);

export default router;
