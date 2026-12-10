import { env } from '../config/env.js';

/**
 * Apply baseline HTTP security headers without altering API payloads.
 */
export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self)');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  if (env.isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

/**
 * Lightweight sliding-window rate limiter for general/sensitive routes.
 * Note: OTP send/verify uses MySQL-backed `otp_challenges` for multi-instance enforcement.
 */
export function createRateLimiter({ windowMs, max, keyPrefix = 'rl', message = 'Too many requests, please try again later.' }) {
  const buckets = new Map();

  // Periodic cleanup to keep memory bounded
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }, Math.max(30_000, windowMs));
  cleanupTimer.unref();

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: message,
        code: 'RATE_LIMITED',
        retry_after_seconds: retryAfterSec,
      });
    }
    return next();
  };
}

/**
 * Safe request logger that omits sensitive headers, tokens, OTPs, and request bodies.
 */
export function safeRequestLogger(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - start;
    // Strip query string from logged URL so signed URLs / tokens never appear in logs
    const safePath = String(req.originalUrl || req.url || '').split('?')[0];
    console.log(`[HTTP] ${req.method} ${safePath} -> ${res.statusCode} (${durationMs}ms)`);
  });
  next();
}
