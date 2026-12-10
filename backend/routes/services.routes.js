import express from 'express';
import { query } from '../config/db.js';
import { asyncHandler } from '../utils/helpers.js';

const router = express.Router();

// GET /api/services — List active household service categories
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const rows = await query(
      'SELECT id, slug, name, icon, description, sort_order FROM services WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
    );
    res.json({ services: rows });
  })
);

export default router;
