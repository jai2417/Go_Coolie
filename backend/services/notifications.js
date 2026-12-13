import { query } from '../config/db.js';
import { cleanStr } from '../utils/helpers.js';
import { findEligibleWorkersForRequest } from './dispatch.js';

/**
 * Persist an in-app notification for a Customer, Worker, or Admin.
 * Uses the provided transaction connection when available.
 */
export async function createNotification(
  { recipientRole, recipientId, bookingId = null, title, message },
  conn = null
) {
  const role = String(recipientRole || '').toUpperCase();
  if (!['CUSTOMER', 'WORKER', 'ADMIN'].includes(role) || !recipientId) return null;

  const cleanTitle = cleanStr(title, 160);
  const cleanMsg = cleanStr(message, 1500);
  if (!cleanTitle || !cleanMsg) return null;

  const sql = `INSERT INTO notifications (recipient_role, recipient_id, booking_id, title, message)
               VALUES (?, ?, ?, ?, ?)`;
  const params = [role, Number(recipientId), bookingId ? Number(bookingId) : null, cleanTitle, cleanMsg];

  if (conn && typeof conn.execute === 'function') {
    const [res] = await conn.execute(sql, params);
    return res.insertId;
  }
  const res = await query(sql, params);
  return res.insertId;
}

/**
 * Notify every eligible worker (online, approved, mobile-verified, matching service, inside
 * their service radius) about a broadcast booking request. Returns the number notified.
 */
export async function notifyEligibleWorkersForBroadcast(
  {
    bookingId,
    serviceSlug,
    serviceName,
    customerName,
    customerLat,
    customerLng,
    addressText,
    scheduledType,
    excludeWorkerIds = [],
  },
  conn = null
) {
  const eligible = await findEligibleWorkersForRequest(
    { serviceSlug, customerLat, customerLng, excludeWorkerIds },
    conn
  );

  const areaHint = String(addressText || '')
    .split(',')
    .slice(-2)
    .join(',')
    .trim() || 'your area';

  for (const w of eligible) {
    const distanceText = w.distance_km != null ? ` (${w.distance_km} km away)` : '';
    await createNotification(
      {
        recipientRole: 'WORKER',
        recipientId: w.id,
        bookingId,
        title: `New ${serviceName || serviceSlug} Request #${bookingId}`,
        message: `${customerName} needs ${serviceName || serviceSlug} (${scheduledType === 'SCHEDULED' ? 'Scheduled' : 'ASAP'}) near ${areaHint}${distanceText}. Tap to quote or accept.`,
      },
      conn
    );
  }

  return eligible.length;
}
