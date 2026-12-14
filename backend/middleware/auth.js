import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { httpError } from '../utils/helpers.js';

export function signAppToken(payload) {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '7d' });
}

export async function verifySupabaseAccessToken(
  accessToken,
  { requireFreshUser = false, cfg = env, fetchFn = fetch } = {}
) {
  if (!accessToken) return null;

  // When fresh user confirmation is needed (e.g. phone_confirmed_at check) and Supabase REST is configured,
  // query Supabase /auth/v1/user directly for authoritative verification state.
  if (requireFreshUser && cfg.supabase?.url && cfg.supabase?.anonKey) {
    try {
      const resp = await fetchFn(`${cfg.supabase.url.replace(/\/$/, '')}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: cfg.supabase.anonKey,
        },
      });
      if (resp.ok) {
        return await resp.json();
      }
      return null;
    } catch {
      return null;
    }
  }

  // 1. Try local HMAC verification if SUPABASE_JWT_SECRET is provided
  if (cfg.supabase?.jwtSecret) {
    try {
      const decoded = jwt.verify(accessToken, cfg.supabase.jwtSecret);
      const amrMethods = Array.isArray(decoded.amr)
        ? decoded.amr.map((item) => (typeof item === 'string' ? item : item?.method))
        : [];
      const hasPhoneOtpProof =
        Boolean(decoded.phone_confirmed_at) ||
        Boolean(decoded.phone && (amrMethods.includes('otp') || decoded.user_metadata?.phone_verified));
      return {
        id: decoded.sub,
        email: decoded.email || null,
        phone: decoded.phone || null,
        phone_confirmed_at: decoded.phone_confirmed_at || (hasPhoneOtpProof ? new Date().toISOString() : null),
        user_metadata: decoded.user_metadata || {},
        app_metadata: decoded.app_metadata || {},
      };
    } catch {
      // Fall through to Supabase /auth/v1/user if configured
    }
  }

  // 2. Verify via Supabase Auth REST endpoint if SUPABASE_URL & anon key are configured
  if (cfg.supabase?.url && cfg.supabase?.anonKey) {
    try {
      const resp = await fetchFn(`${cfg.supabase.url.replace(/\/$/, '')}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: cfg.supabase.anonKey,
        },
      });
      if (resp.ok) {
        return await resp.json();
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function requireAuth(...allowedRoles) {
  return async (req, _res, next) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) {
        return next(httpError(401, 'Authentication required', 'UNAUTHORIZED'));
      }

      let decoded;
      try {
        decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
      } catch {
        return next(httpError(401, 'Invalid or expired session token', 'INVALID_TOKEN'));
      }

      if (allowedRoles.length && !allowedRoles.includes(decoded.role)) {
        return next(httpError(403, 'Insufficient permissions for this portal', 'FORBIDDEN'));
      }

      // Verify user still exists and is active
      if (decoded.role === 'customer') {
        const rows = await query('SELECT id, is_active FROM customers WHERE id = ?', [decoded.id]);
        if (!rows.length || !rows[0].is_active) {
          return next(httpError(401, 'Customer account is inactive or missing', 'UNAUTHORIZED'));
        }
      } else if (decoded.role === 'worker') {
        const rows = await query('SELECT id, is_active FROM workers WHERE id = ?', [decoded.id]);
        if (!rows.length || !rows[0].is_active) {
          return next(httpError(401, 'Worker account is inactive or missing', 'UNAUTHORIZED'));
        }
      } else if (decoded.role === 'admin') {
        const rows = await query('SELECT id, is_active FROM admin_users WHERE id = ?', [decoded.id]);
        if (!rows.length || !rows[0].is_active) {
          return next(httpError(401, 'Admin account is inactive or missing', 'UNAUTHORIZED'));
        }
      }

      req.user = decoded;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
