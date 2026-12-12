import { httpError } from '../utils/helpers.js';

/** Map a portal role to its accounts table (never derived from raw user input). */
export function accountTableForRole(role) {
  if (role === 'worker') return 'workers';
  if (role === 'customer') return 'customers';
  throw httpError(400, 'Role must be customer or worker', 'INVALID_ROLE');
}

/**
 * Take ownership of a mobile number that was just proven by OTP.
 *
 * `phone` is UNIQUE per table, and profiles could previously store an *unverified* number.
 * Without this, anyone could block the real owner by typing their number into a profile
 * ("phone squatting"). The verified owner therefore wins: an unverified copy on another
 * account is released, while a verified copy on another account is a genuine conflict.
 * Must run inside a transaction.
 */
export async function claimVerifiedPhone(conn, table, phone, ownerId = 0) {
  const [rows] = await conn.execute(
    `SELECT id, mobile_verified FROM ${table} WHERE phone = ? AND id <> ? LIMIT 1 FOR UPDATE`,
    [phone, Number(ownerId) || 0]
  );
  if (!rows.length) return { released: null };
  if (Number(rows[0].mobile_verified)) {
    throw httpError(
      409,
      'This mobile number is already registered with another account.',
      'PHONE_ALREADY_IN_USE'
    );
  }
  await conn.execute(
    `UPDATE ${table} SET phone = NULL, mobile_verified = 0, mobile_verified_at = NULL WHERE id = ?`,
    [rows[0].id]
  );
  return { released: rows[0].id };
}
