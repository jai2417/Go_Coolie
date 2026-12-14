import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { query, pool } from '../config/db.js';
import { signAppToken } from '../middleware/auth.js';

test('End-to-end: direct worker notification, worker amount adjustments, completion & cash confirmation', async (t) => {
  const health = await fetch('http://localhost:5000/api/health').catch(() => null);
  if (!health || !health.ok) {
    t.skip('Backend server is not listening on http://localhost:5000');
    return;
  }

  const uniq = `${Date.now()}_${crypto.randomInt(1000, 9999)}`;
  let custId, workerId, bookingId;

  try {
    const cRes = await query(
      `INSERT INTO customers (email, full_name, phone, mobile_verified, mobile_verified_at)
       VALUES (?, 'Flow Customer', ?, 1, NOW())`,
      [`flow_c_${uniq}@example.com`, `99${String(crypto.randomInt(10000000, 99999999))}`]
    );
    custId = cRes.insertId;

    const wRes = await query(
      `INSERT INTO workers (email, full_name, phone, mobile_verified, mobile_verified_at, city_area, primary_service_slug, hourly_rate, latitude, longitude, is_available, verification_status)
       VALUES (?, 'Flow Worker', ?, 1, NOW(), 'Anna Nagar', 'ac', 400.00, 13.085, 80.210, 0, 'APPROVED')`,
      [`flow_w_${uniq}@example.com`, `98${String(crypto.randomInt(10000000, 99999999))}`]
    );
    workerId = wRes.insertId;

    const custToken = signAppToken({ id: custId, role: 'customer' });
    const workerToken = signAppToken({ id: workerId, role: 'worker' });

    // 1. Customer creates a request specifying workerId (even while worker is offline!)
    const createRes = await fetch('http://localhost:5000/api/bookings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_slug: 'ac',
        problem_description: 'Split AC water leakage',
        address_text: '21 Anna Nagar, Chennai',
        customer_lat: 13.085,
        customer_lng: 80.21,
        worker_id: workerId,
      }),
    });
    assert.equal(createRes.status, 201);
    const createBody = await createRes.json();
    bookingId = createBody.booking.id;
    assert.equal(createBody.booking.worker_id, workerId);

    // 2. Specified worker receives notification immediately and sees it in /api/bookings/worker
    const wNotifRes = await fetch('http://localhost:5000/api/notifications', {
      headers: { Authorization: `Bearer ${workerToken}` },
    });
    assert.equal(wNotifRes.status, 200);
    const wNotifBody = await wNotifRes.json();
    assert.ok(wNotifBody.unreadCount >= 1);
    const directNotif = wNotifBody.notifications.find((n) => n.booking_id === bookingId);
    assert.ok(directNotif, 'Expected notification for specified worker');

    const wJobsRes = await fetch('http://localhost:5000/api/bookings/worker', {
      headers: { Authorization: `Bearer ${workerToken}` },
    });
    assert.equal(wJobsRes.status, 200);
    const wJobsBody = await wJobsRes.json();
    assert.ok(
      wJobsBody.directRequests.some((r) => r.id === bookingId),
      'Direct request must appear for specified worker even when offline'
    );

    // 3. Worker accepts with adjusted labor + parts quote -> Customer notified
    const acceptRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/accept`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoted_amount: 550,
        parts_amount: 100,
        bill_notes: 'Inspection + drain cleaning',
      }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = await acceptRes.json();
    assert.equal(acceptBody.booking.status, 'ACCEPTED');
    assert.equal(acceptBody.booking.arrival_code, null);
    assert.equal(Number(acceptBody.booking.quoted_amount), 550);
    assert.equal(Number(acceptBody.booking.parts_amount), 100);

    // 4. Customer views arrival code on their booking, then worker starts job using that 4-digit PIN
    const custBookingRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}`, {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(custBookingRes.status, 200);
    const custBookingBody = await custBookingRes.json();
    assert.ok(custBookingBody.booking.arrival_code, 'Customer must receive arrival PIN');

    const startRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/start`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ arrival_code: custBookingBody.booking.arrival_code }),
    });
    assert.equal(startRes.status, 200);

    // 5. Worker adjusts amounts mid-job (service, parts, discount, notes)
    const adjustRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/adjust-amount`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoted_amount: 600,
        parts_amount: 250,
        discount_amount: 50,
        bill_notes: 'Replaced drain pipe + loyalty discount',
      }),
    });
    assert.equal(adjustRes.status, 200);
    const adjustBody = await adjustRes.json();
    assert.equal(Number(adjustBody.booking.quoted_amount), 600);
    assert.equal(Number(adjustBody.booking.parts_amount), 250);
    assert.equal(Number(adjustBody.booking.discount_amount), 50);

    // 6. Worker proposes additional charges -> Customer approves
    const extraRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/additional-charges`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ additional_charges: 150, note: 'Gas top-up' }),
    });
    assert.equal(extraRes.status, 200);

    const approveRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/approve-charges`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved: true }),
    });
    assert.equal(approveRes.status, 200);

    // 7. Worker completes job -> total = 600 + 250 + 150 - 50 = 950
    const completeRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/complete`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration_seconds: 1800 }),
    });
    assert.equal(completeRes.status, 200);
    const completeBody = await completeRes.json();
    assert.equal(Number(completeBody.booking.total_amount), 950);

    // 8. Worker adjusts unpaid completed bill (e.g. extra discount ₹50 -> total ₹900)
    const reviseRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/adjust-amount`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ discount_amount: 100, bill_notes: 'Final ₹100 discount' }),
    });
    assert.equal(reviseRes.status, 200);
    const reviseBody = await reviseRes.json();
    assert.equal(Number(reviseBody.booking.total_amount), 900);
    assert.equal(Number(reviseBody.booking.payment.amount), 900);

    // 9. Customer sees notifications and marks read; pays Cash; Worker confirms Cash
    const cNotifRes = await fetch('http://localhost:5000/api/notifications', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(cNotifRes.status, 200);
    const cNotifBody = await cNotifRes.json();
    assert.ok(cNotifBody.unreadCount >= 4, 'Customer should have multiple lifecycle notifications');

    const markAllRes = await fetch('http://localhost:5000/api/notifications/read-all', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(markAllRes.status, 200);

    const payRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/pay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'CASH' }),
    });
    assert.equal(payRes.status, 200);

    // Confirm bill cannot be adjusted once payment is AWAITING_CONFIRMATION
    const lockedRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/adjust-amount`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ discount_amount: 0 }),
    });
    assert.equal(lockedRes.status, 409);

    const confirmRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/confirm-cash`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerToken}` },
    });
    assert.equal(confirmRes.status, 200);
    const confirmBody = await confirmRes.json();
    assert.equal(confirmBody.booking.payment.status, 'COMPLETED');
  } finally {
    if (bookingId) await query('DELETE FROM notifications WHERE booking_id = ?', [bookingId]).catch(() => undefined);
    if (bookingId) await query('DELETE FROM bookings WHERE id = ?', [bookingId]).catch(() => undefined);
    if (workerId) await query('DELETE FROM workers WHERE id = ?', [workerId]).catch(() => undefined);
    if (custId) await query('DELETE FROM customers WHERE id = ?', [custId]).catch(() => undefined);
  }
});

test.after(async () => {
  await pool.end();
});
