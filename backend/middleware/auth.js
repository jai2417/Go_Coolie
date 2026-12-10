import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { httpError } from '../utils/helpers.js';

export function signAppToken(payload) {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '7d' });
}

export async function verifySupabaseAccessToken(accessToken) {
  if (!accessToken) return null;

  // 1. Try local HMAC verification if SUPABASE_JWT_SECRET is provided
  if (env.supabase.jwtSecret) {
    try {
      const decoded = jwt.verify(accessToken, env.supabase.jwtSecret);
      return {
        id: decoded.sub,
        email: decoded.email || null,
        user_metadata: decoded.user_metadata || {},
      };
    } catch {
      // Fall through to Supabase /auth/v1/user if configured
    }
  }

  // 2. Verify via Supabase Auth REST endpoint if SUPABASE_URL & anon key are configured
  if (env.supabase.url && env.supabase.anonKey) {
    const resp = await fetch(`${env.supabase.url.replace(/\/$/, '')}/auth/v1/user`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: env.supabase.anonKey,
      },
    });
    if (resp.ok) {
      return await resp.json();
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
        decoded = jwt.verify(token, env.jwtSecret);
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
