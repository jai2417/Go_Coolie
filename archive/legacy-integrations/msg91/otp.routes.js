// ARCHIVED LEGACY INTEGRATION (DISABLED) — See docs/integrations/MSG91_LEGACY.md
// Never import or invoke from active application code.

import express from 'express';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import {
  completeMobileVerification,
  getWidgetClientConfig,
  startMobileVerificationChallenge,
} from '../services/msg91Widget.js';
import { asyncHandler } from '../utils/helpers.js';

const router = express.Router();

const otpWidgetLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  keyPrefix: 'msg91-widget',
  message: 'Too many mobile verification attempts. Please wait a few minutes.',
});

router.use(requireAuth('customer', 'worker'));

// GET /api/otp/widget-config — Safe client-side MSG91 widget configuration (never exposes authkey)
router.get('/widget-config', (_req, res) => {
  res.json(getWidgetClientConfig(env));
});

// POST /api/otp/start-challenge — Bind pending mobile verification to authenticated user & enforce cooldown/rate limits
router.post(
  '/start-challenge',
  otpWidgetLimiter,
  asyncHandler(async (req, res) => {
    const ipAddress = req.ip || req.socket?.remoteAddress || 'unknown';
    try {
      const result = await startMobileVerificationChallenge({
        role: req.user.role,
        userId: req.user.id,
        phone: req.body?.phone,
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

// POST /api/otp/verify-widget — Verify MSG91 widget access-token server-side and mark mobile_verified = 1
router.post(
  '/verify-widget',
  otpWidgetLimiter,
  asyncHandler(async (req, res) => {
    const accessToken = req.body?.access_token || req.body?.accessToken || '';
    const phone = req.body?.phone || null;

    const updatedUser = await completeMobileVerification({
      role: req.user.role,
      userId: req.user.id,
      accessToken,
      phoneFromRequest: phone,
      cfg: env,
    });

    res.json({
      ok: true,
      mobile_verified: Boolean(updatedUser.mobile_verified),
      user: updatedUser,
    });
  })
);

export default router;
