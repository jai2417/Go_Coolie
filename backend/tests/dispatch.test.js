import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';

import { query, pool } from '../config/db.js';
import { signAppToken } from '../middleware/auth.js';
import { distanceCheck, getBroadcastEligibility } from '../services/dispatch.js';
import { parseScheduledAt } from '../routes/booking.routes.js';

const API = 'http://localhost:5000/api';

// A quiet spot (Kanyakumari) so other local data does not interfere with distance checks
const HERE = { lat: 8.0883, lng: 77.5385 };
const FAR = { lat: 8.55, lng: 77.95 }; // ~68 km away

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function randomPhone(prefix = '9') {
  return `${prefix}${String(crypto.randomInt(100000000, 999999999))}`;
}

test('Dispatch rules: eligibility reasons, radius and schedule parsing', () => {
  assert.deepEqual(
    getBroadcastEligibility({ mobile_verified: 1, verification_status: 'APPROVED', is_available: 1 }),
    { eligible: true, reasons: [] }
  );
  assert.deepEqual(
    getBroadcastEligibility({ mobile_verified: 0, verification_status: 'PENDING', is_available: 0 }).reasons,
    ['MOBILE_NOT_VERIFIED', 'NOT_APPROVED', 'OFFLINE']
  );

  const worker = { latitude: HERE.lat, longitude: HERE.lng, service_radius_km: 5 };
  assert.equal(distanceCheck(worker, HERE.lat + 0.01, HERE.lng).within_radius, true);
  assert.equal(distanceCheck(worker, FAR.lat, FAR.lng).within_radius, false);
  assert.equal(distanceCheck({ ...worker, latitude: null }, FAR.lat, FAR.lng).within_radius, true);
  assert.equal(distanceCheck(worker, null, null).distance_km, null);

  const now = new Date(2026, 11, 11, 12, 0, 0).getTime();
  assert.equal(parseScheduledAt('2026-12-12T09:30', now), '2026-12-12 09:30:00');
  assert.throws(() => parseScheduledAt('2026-12-10T09:30', now), /past/);
  assert.throws(() => parseScheduledAt('2027-06-01T09:30', now), /90 days/);
  assert.throws(() => parseScheduledAt('2026-02-31T09:30', now), /valid/);
  assert.throws(() => parseScheduledAt('tomorrow', now), /valid/);
});

test('Live: a customer request reaches every matching online worker — and only them', async (t) => {
  const health = await fetch(`${API}/health`).catch(() => null);
  if (!health || !health.ok) {
    t.skip('Backend server is not listening on http://localhost:5000');
    return;
  }

  const uniq = `${Date.now()}_${crypto.randomInt(1000, 9999)}`;
  const workerIds = {};
  let customerId;
  const bookingIds = [];

  const mkWorker = async (key, { slug = 'plumb', online = 1, status = 'APPROVED', at = HERE, radius = 10, verified = 1 }) => {
    const r = await query(
      `INSERT INTO workers
         (email, full_name, phone, mobile_verified, mobile_verified_at, city_area, primary_service_slug,
          hourly_rate, latitude, longitude, service_radius_km, is_available, verification_status)
       VALUES (?, ?, ?, ?, IF(? = 1, NOW(), NULL), 'Kanyakumari', ?, 400, ?, ?, ?, ?, ?)`,
      [`disp_${key}_${uniq}@example.com`, `Worker ${key}`, randomPhone('8'), verified, verified, slug, at.lat, at.lng, radius, online, status]
    );
    workerIds[key] = r.insertId;
    return r.insertId;
  };

  try {
    const c = await query(
      `INSERT INTO customers (email, full_name, phone, mobile_verified, mobile_verified_at)
       VALUES (?, 'Dispatch Customer', ?, 1, NOW())`,
      [`disp_c_${uniq}@example.com`, randomPhone('7')]
    );
    customerId = c.insertId;
    const custToken = signAppToken({ id: customerId, role: 'customer' });

    await mkWorker('match', {});
    await mkWorker('offline', { online: 0 });
    await mkWorker('pending', { status: 'PENDING' });
    await mkWorker('otherService', { slug: 'elec' });
    await mkWorker('tooFar', { at: FAR, radius: 5 });
    const multi = await mkWorker('multiService', { slug: 'elec' });
    await query(
      `INSERT INTO worker_services (worker_id, service_id, quoted_rate, is_active)
       SELECT ?, id, 450, 1 FROM services WHERE slug = 'plumb'`,
      [multi]
    );
    const tok = (key) => signAppToken({ id: workerIds[key], role: 'worker' });

    // 1. Customer posts a broadcast plumbing request
    const created = await api('/bookings', {
      method: 'POST',
      token: custToken,
      body: {
        service_slug: 'plumb',
        problem_description: 'Kitchen sink leaking',
        address_text: '12 Beach Road, Kanyakumari, Tamil Nadu',
        customer_lat: HERE.lat,
        customer_lng: HERE.lng,
      },
    });
    assert.equal(created.status, 201);
    const bookingId = created.data.booking.id;
    bookingIds.push(bookingId);
    assert.equal(created.data.dispatch.mode, 'broadcast');
    assert.ok(created.data.dispatch.notified_workers >= 2, 'both matching workers are notified');
    assert.match(String(created.data.booking.arrival_code), /^\d{4}$/, 'customer gets their arrival PIN');

    // 2. Exactly the matching workers got an in-app notification
    const notified = await query(
      `SELECT recipient_id FROM notifications WHERE booking_id = ? AND recipient_role = 'WORKER'`,
      [bookingId]
    );
    const notifiedIds = new Set(notified.map((n) => n.recipient_id));
    assert.ok(notifiedIds.has(workerIds.match));
    assert.ok(notifiedIds.has(workerIds.multiService), 'offered (non-primary) services count');
    for (const key of ['offline', 'pending', 'otherService', 'tooFar']) {
      assert.equal(notifiedIds.has(workerIds[key]), false, `${key} worker must not be notified`);
    }

    // 3. The matching worker sees it on the dashboard, with customer details redacted
    const matchView = await api('/bookings/worker', { token: tok('match') });
    assert.equal(matchView.status, 200);
    assert.equal(matchView.data.broadcast.eligible, true);
    const seen = matchView.data.openRequests.find((b) => b.id === bookingId);
    assert.ok(seen, 'request appears in the worker inbox');
    assert.equal(seen.customer_phone, null);
    assert.equal(seen.customer_lat, null);
    assert.equal(seen.arrival_code, null);
    assert.equal(seen.distance_km, 0);

    // 4. Workers who cannot receive it are told why (and that requests are waiting)
    const offlineView = await api('/bookings/worker', { token: tok('offline') });
    assert.equal(offlineView.data.openRequests.some((b) => b.id === bookingId), false);
    assert.deepEqual(offlineView.data.broadcast.blocked_reasons, ['OFFLINE']);
    assert.ok(offlineView.data.broadcast.hidden_open_requests >= 1);
    const pendingView = await api('/bookings/worker', { token: tok('pending') });
    assert.deepEqual(pendingView.data.broadcast.blocked_reasons, ['NOT_APPROVED']);
    const farView = await api('/bookings/worker', { token: tok('tooFar') });
    assert.equal(farView.data.openRequests.some((b) => b.id === bookingId), false);

    // 5. Customer sees live dispatch status
    const custView = await api(`/bookings/${bookingId}`, { token: custToken });
    assert.equal(custView.data.booking.dispatch.mode, 'broadcast');
    assert.ok(custView.data.booking.dispatch.eligible_workers >= 2);

    // 6. Going online makes the waiting request appear for the offline worker
    const online = await api('/workers/availability', { method: 'PATCH', token: tok('offline'), body: { is_available: true } });
    assert.equal(online.status, 200);
    const nowOnline = await api('/bookings/worker', { token: tok('offline') });
    assert.ok(nowOnline.data.openRequests.some((b) => b.id === bookingId));

    // 7. Quoting on a broadcast request never leaks the customer's contact details
    const quote = await api(`/bookings/${bookingId}/quotations`, {
      method: 'POST',
      token: tok('match'),
      body: { labor_rate: 500, parts_estimate: 100, notes: 'Replace trap' },
    });
    assert.equal(quote.status, 201);
    assert.equal(quote.data.booking.customer_phone, null);
    assert.equal(quote.data.booking.customer_email, null);
    assert.equal(quote.data.booking.customer_lat, null);

    // 8. Another worker accepts directly: the competing quote is closed and that worker is told
    const accept = await api(`/bookings/${bookingId}/accept`, {
      method: 'PATCH',
      token: tok('multiService'),
      body: { quoted_amount: 450 },
    });
    assert.equal(accept.status, 200);
    assert.equal(accept.data.booking.status, 'ACCEPTED');
    const [q] = await query('SELECT status FROM worker_quotations WHERE booking_id = ? AND worker_id = ?', [
      bookingId,
      workerIds.match,
    ]);
    assert.equal(q.status, 'REJECTED');
    const [assignedNote] = await query(
      `SELECT id FROM notifications WHERE booking_id = ? AND recipient_role = 'WORKER' AND recipient_id = ? AND title LIKE 'Booking #% Assigned'`,
      [bookingId, workerIds.match]
    );
    assert.ok(assignedNote, 'losing quoter is notified');
    const gone = await api('/bookings/worker', { token: tok('match') });
    assert.equal(gone.data.openRequests.some((b) => b.id === bookingId), false);

    // 9. Direct request to an offline worker still reaches them; declining re-broadcasts
    //    to others but never back to the worker who declined
    await api('/workers/availability', { method: 'PATCH', token: tok('match'), body: { is_available: false } });
    const direct = await api('/bookings', {
      method: 'POST',
      token: custToken,
      body: {
        service_slug: 'plumb',
        problem_description: 'Bathroom tap replacement',
        address_text: '12 Beach Road, Kanyakumari, Tamil Nadu',
        customer_lat: HERE.lat,
        customer_lng: HERE.lng,
        worker_id: workerIds.match,
      },
    });
    assert.equal(direct.status, 201);
    const directId = direct.data.booking.id;
    bookingIds.push(directId);
    assert.equal(direct.data.dispatch.mode, 'direct');
    const directInbox = await api('/bookings/worker', { token: tok('match') });
    assert.ok(directInbox.data.directRequests.some((b) => b.id === directId));

    await api('/workers/availability', { method: 'PATCH', token: tok('match'), body: { is_available: true } });
    const decline = await api(`/bookings/${directId}/reject`, {
      method: 'PATCH',
      token: tok('match'),
      body: { reason: 'Busy today' },
    });
    assert.equal(decline.status, 200);
    const afterDecline = await api('/bookings/worker', { token: tok('match') });
    assert.equal(afterDecline.data.openRequests.some((b) => b.id === directId), false);
    const otherSees = await api('/bookings/worker', { token: tok('offline') });
    assert.ok(otherSees.data.openRequests.some((b) => b.id === directId), 'returned to the nearby pool');
    const reNotified = await query(
      `SELECT recipient_id FROM notifications WHERE booking_id = ? AND recipient_role = 'WORKER' AND title LIKE 'New %'`,
      [directId]
    );
    assert.ok(reNotified.some((n) => n.recipient_id === workerIds.offline));
    assert.equal(reNotified.filter((n) => n.recipient_id === workerIds.match).length, 1, 'only the original direct ping');

    // 10. Scheduled requests are validated instead of crashing the API
    const past = await api('/bookings', {
      method: 'POST',
      token: custToken,
      body: {
        service_slug: 'plumb',
        problem_description: 'Past slot',
        address_text: 'Kanyakumari',
        scheduled_type: 'SCHEDULED',
        scheduled_at: '2020-01-01T10:00',
      },
    });
    assert.equal(past.status, 400);
    assert.equal(past.data.code, 'INVALID_SCHEDULE');
  } finally {
    for (const id of bookingIds) {
      await query('DELETE FROM notifications WHERE booking_id = ?', [id]).catch(() => undefined);
      await query('DELETE FROM bookings WHERE id = ?', [id]).catch(() => undefined);
    }
    for (const id of Object.values(workerIds)) {
      await query("DELETE FROM notifications WHERE recipient_role = 'WORKER' AND recipient_id = ?", [id]).catch(
        () => undefined
      );
      await query('DELETE FROM workers WHERE id = ?', [id]).catch(() => undefined);
    }
    if (customerId) {
      await query("DELETE FROM notifications WHERE recipient_role = 'CUSTOMER' AND recipient_id = ?", [
        customerId,
      ]).catch(() => undefined);
      await query('DELETE FROM customers WHERE id = ?', [customerId]).catch(() => undefined);
    }
  }
});

test.after(async () => {
  await pool.end();
});
