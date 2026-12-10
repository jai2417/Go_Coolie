import { query } from '../config/db.js';
import { cleanStr, haversineKm } from '../utils/helpers.js';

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
 * Notify all eligible, online, verified workers within radius about a broadcast booking request.
 */
export async function notifyEligibleWorkersForBroadcast(
  { bookingId, serviceSlug, serviceName, customerName, customerLat, customerLng, addressText, scheduledType },
  conn = null
) {
  const exec = conn && typeof conn.execute === 'function'
    ? async (sql, params) => {
        const [rows] = await conn.execute(sql, params);
        return rows;
      }
    : query;

  const workers = await exec(
    `SELECT w.id, w.latitude, w.longitude, w.service_radius_km
     FROM workers w
     WHERE w.is_active = 1
       AND w.is_available = 1
       AND w.verification_status = 'APPROVED'
       AND w.mobile_verified = 1
       AND (
         w.primary_service_slug = ?
         OR w.primary_service_slug = 'other'
         OR EXISTS (
           SELECT 1 FROM worker_services ws
           JOIN services s2 ON s2.id = ws.service_id
           WHERE ws.worker_id = w.id AND s2.slug = ? AND ws.is_active = 1
         )
       )`,
    [serviceSlug, serviceSlug]
  );

  const areaHint = String(addressText || '')
    .split(',')
    .slice(-2)
    .join(',')
    .trim() || 'your area';

  const eligible = workers.filter((w) => {
    const dist = haversineKm(w.latitude, w.longitude, customerLat, customerLng);
    return dist === null || dist <= Number(w.service_radius_km || 20);
  });

  for (const w of eligible) {
    await createNotification(
      {
        recipientRole: 'WORKER',
        recipientId: w.id,
        bookingId,
        title: `New ${serviceName || serviceSlug} Request #${bookingId}`,
        message: `${customerName} needs ${serviceName || serviceSlug} (${scheduledType === 'SCHEDULED' ? 'Scheduled' : 'ASAP'}) near ${areaHint}. Tap to quote or accept.`,
      },
      conn
    );
  }

  return eligible.length;
}
