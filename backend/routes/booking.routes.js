import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import {
  createNotification,
  notifyEligibleWorkersForBroadcast,
} from '../services/notifications.js';
import {
  distanceCheck,
  findEligibleWorkersForRequest,
  getBroadcastEligibility,
  serviceMatchSql,
} from '../services/dispatch.js';
import {
  asyncHandler,
  cleanStr,
  generateArrivalCode,
  haversineKm,
  httpError,
  isValidIndianPhone,
} from '../utils/helpers.js';

const router = express.Router();
const paymentLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyPrefix: 'pay',
  message: 'Too many payment requests. Please slow down.',
});

function redactUnassignedBooking(booking, workerId) {
  const areaHint = String(booking.address_text || '')
    .split(',')
    .slice(-2)
    .join(',')
    .trim();
  const copy = {
    ...booking,
    customer_phone: null,
    customer_email: null,
    arrival_code: null,
    address_text: areaHint || 'Approximate service area (shared after acceptance)',
    customer_lat: null,
    customer_lng: null,
  };
  if (Array.isArray(copy.quotations)) {
    copy.quotations = copy.quotations.filter((q) => q.worker_id === workerId);
  }
  return copy;
}

function parseCoordinate(raw, limit) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

/**
 * Accepts the browser's datetime-local value ("YYYY-MM-DDTHH:mm") and returns a MySQL
 * DATETIME string, rejecting malformed, past or far-future times with a clear 400.
 */
export function parseScheduledAt(raw, nowMs = Date.now()) {
  const value = cleanStr(raw, 32);
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/);
  const parsed = match ? new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:00`) : null;
  const sameCalendarDay =
    parsed &&
    !Number.isNaN(parsed.getTime()) &&
    parsed.getFullYear() === Number(match[1]) &&
    parsed.getMonth() + 1 === Number(match[2]) &&
    parsed.getDate() === Number(match[3]);
  if (!match || !sameCalendarDay) {
    throw httpError(400, 'Please pick a valid preferred date and time', 'INVALID_SCHEDULE');
  }
  if (parsed.getTime() < nowMs - 60 * 60 * 1000) {
    throw httpError(400, 'The preferred time is in the past. Please pick a future time.', 'INVALID_SCHEDULE');
  }
  if (parsed.getTime() > nowMs + 90 * 24 * 60 * 60 * 1000) {
    throw httpError(400, 'Bookings can be scheduled up to 90 days ahead', 'INVALID_SCHEDULE');
  }
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:00`;
}

/** Workers who declined this request as a direct request — they should not get it again. */
async function getDeclinedWorkerIds(bookingId, conn = null) {
  const sql = `SELECT DISTINCT changed_by_id FROM booking_status_history
               WHERE booking_id = ? AND changed_by_role = 'WORKER'
                 AND from_status = 'REQUESTED' AND to_status = 'REQUESTED' AND changed_by_id IS NOT NULL`;
  const rows =
    conn && typeof conn.execute === 'function'
      ? (await conn.execute(sql, [bookingId]))[0]
      : await query(sql, [bookingId]);
  return rows.map((r) => Number(r.changed_by_id));
}

/** Live "who can see my request" summary for the customer while a booking is REQUESTED. */
async function buildDispatchSummary(booking) {
  if (!booking || booking.status !== 'REQUESTED') return null;
  if (booking.worker_id) {
    return { mode: 'direct', worker_name: booking.worker_name || null };
  }
  const eligible = await findEligibleWorkersForRequest({
    serviceSlug: booking.service_slug,
    customerLat: booking.customer_lat,
    customerLng: booking.customer_lng,
    excludeWorkerIds: await getDeclinedWorkerIds(booking.id),
  });
  return { mode: 'broadcast', eligible_workers: eligible.length };
}

async function recordHistory(conn, bookingId, fromStatus, toStatus, role, userId, note = null) {
  await conn.execute(
    `INSERT INTO booking_status_history (booking_id, from_status, to_status, changed_by_role, changed_by_id, note)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [bookingId, fromStatus, toStatus, role, userId, note]
  );
}

async function getCommissionPercent(conn = null) {
  if (conn && typeof conn.execute === 'function') {
    const [rows] = await conn.execute(
      `SELECT setting_value FROM platform_settings WHERE setting_key = 'commission_percent'`
    );
    return Number(rows[0]?.setting_value || 0);
  }
  const rows = await query(
    `SELECT setting_value FROM platform_settings WHERE setting_key = 'commission_percent'`
  );
  return Number(rows[0]?.setting_value || 0);
}

function computeBookingTotal(booking, overrides = {}) {
  const baseAmount =
    overrides.quoted_amount !== undefined
      ? Number(overrides.quoted_amount || 0)
      : Number(booking.quoted_amount || 0);
  const partsAmount =
    overrides.parts_amount !== undefined
      ? Number(overrides.parts_amount || 0)
      : Number(booking.parts_amount || 0);
  const discountAmount =
    overrides.discount_amount !== undefined
      ? Number(overrides.discount_amount || 0)
      : Number(booking.discount_amount || 0);
  const approvedExtra = booking.additional_charges_approved
    ? Number(booking.additional_charges || 0)
    : 0;
  const raw = baseAmount + partsAmount + approvedExtra - discountAmount;
  return Math.max(0, Math.round(raw * 100) / 100);
}

export function sanitizeBookingForViewer(booking, viewerRole = null) {
  if (!booking) return booking;
  if (viewerRole === 'worker') {
    return { ...booking, arrival_code: null };
  }
  return booking;
}

export function assertValidArrivalCode(expectedCode, providedCode) {
  const expected = cleanStr(expectedCode, 8);
  if (!expected) return;
  const provided = cleanStr(providedCode, 8);
  if (!provided) {
    throw httpError(
      400,
      'Please enter the 4-digit arrival PIN shown in the customer app to start work',
      'ARRIVAL_CODE_REQUIRED'
    );
  }
  if (provided !== expected) {
    throw httpError(
      400,
      'Arrival PIN does not match. Ask the customer for the 4-digit code shown in their app.',
      'ARRIVAL_CODE_MISMATCH'
    );
  }
}

async function getFullBooking(bookingId, viewerRole = null) {
  const rows = await query(
    `SELECT b.*,
            s.name AS service_name, s.icon AS service_icon,
            c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.avatar_url AS customer_avatar,
            w.full_name AS worker_name, w.phone AS worker_phone, w.hourly_rate AS worker_hourly_rate,
            w.upi_id AS worker_upi_id, w.avatar_url AS worker_avatar, w.rating_avg AS worker_rating,
            w.latitude AS worker_lat, w.longitude AS worker_lng, w.primary_service_slug AS worker_service,
            w.custom_profession AS worker_custom_profession, w.experience_years AS worker_experience_years
     FROM bookings b
     LEFT JOIN services s ON s.slug = b.service_slug
     JOIN customers c ON c.id = b.customer_id
     LEFT JOIN workers w ON w.id = b.worker_id
     WHERE b.id = ?`,
    [bookingId]
  );
  if (!rows.length) return null;

  const history = await query(
    'SELECT * FROM booking_status_history WHERE booking_id = ? ORDER BY id ASC',
    [bookingId]
  );
  const quotations = await query(
    `SELECT q.*, w.full_name AS worker_name, w.rating_avg AS worker_rating, w.experience_years, w.verification_status
     FROM worker_quotations q
     JOIN workers w ON w.id = q.worker_id
     WHERE q.booking_id = ?
     ORDER BY q.id DESC`,
    [bookingId]
  );
  const payment = await query('SELECT * FROM payments WHERE booking_id = ? LIMIT 1', [bookingId]);
  const review = await query('SELECT * FROM reviews WHERE booking_id = ? LIMIT 1', [bookingId]);
  const commissionPercent = await getCommissionPercent();

  return sanitizeBookingForViewer(
    {
      ...rows[0],
      commission_percent: commissionPercent,
      history,
      quotations,
      payment: payment[0] || null,
      review: review[0] || null,
    },
    viewerRole
  );
}

// POST /api/bookings — Customer creates a service request (MANDATORY: verified customer mobile number!)
router.post(
  '/',
  requireAuth('customer'),
  asyncHandler(async (req, res) => {
    const custRows = await query(
      'SELECT id, full_name, phone, mobile_verified FROM customers WHERE id = ?',
      [req.user.id]
    );
    if (!custRows.length) throw httpError(404, 'Customer account not found');

    if (!custRows[0].phone || !isValidIndianPhone(custRows[0].phone) || !custRows[0].mobile_verified) {
      throw httpError(
        403,
        'Mobile number verification is required before submitting a service request. Please verify your mobile in Profile.',
        'MOBILE_VERIFICATION_REQUIRED'
      );
    }

    const {
      service_slug,
      custom_service,
      problem_description,
      notes,
      scheduled_type = 'NOW',
      scheduled_at,
      address_text,
      customer_lat,
      customer_lng,
      worker_id,
    } = req.body || {};

    const cleanSlug = cleanStr(service_slug, 64);
    const cleanProblem = cleanStr(problem_description, 2000);
    const cleanAddress = cleanStr(address_text, 255);

    if (!cleanSlug) throw httpError(400, 'Please select a service category');
    if (!cleanProblem) throw httpError(400, 'Please describe the service problem');
    if (!cleanAddress) throw httpError(400, 'Service address is required');

    const schedType = scheduled_type === 'SCHEDULED' ? 'SCHEDULED' : 'NOW';
    if (schedType === 'SCHEDULED' && !scheduled_at) {
      throw httpError(400, 'Please select a preferred date and time');
    }
    const scheduledAtSql = schedType === 'SCHEDULED' ? parseScheduledAt(scheduled_at) : null;

    let selectedWorkerId = null;
    let selectedWorkerRate = null;
    if (worker_id != null && worker_id !== '') {
      const wRows = await query(
        'SELECT id, hourly_rate, is_active, verification_status, mobile_verified FROM workers WHERE id = ? LIMIT 1',
        [Number(worker_id)]
      );
      if (
        !wRows.length ||
        !wRows[0].is_active ||
        wRows[0].verification_status !== 'APPROVED' ||
        !wRows[0].mobile_verified
      ) {
        throw httpError(404, 'Selected worker is not verified or available');
      }
      selectedWorkerId = wRows[0].id;
      selectedWorkerRate = Number(wRows[0].hourly_rate || 350);
    }

    const svcRows = await query('SELECT name FROM services WHERE slug = ? LIMIT 1', [cleanSlug]);
    const serviceLabel = cleanStr(custom_service, 120) || svcRows[0]?.name || cleanSlug;
    const latNum = parseCoordinate(customer_lat, 90);
    const lngNum = parseCoordinate(customer_lng, 180);
    let notifiedWorkers = 0;

    const bookingId = await withTransaction(async (conn) => {
      const [result] = await conn.execute(
        `INSERT INTO bookings
         (customer_id, worker_id, service_slug, custom_service, problem_description, notes,
          scheduled_type, scheduled_at, address_text, customer_lat, customer_lng, status, arrival_code, quoted_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'REQUESTED', ?, ?)`,
        [
          req.user.id,
          selectedWorkerId,
          cleanSlug,
          cleanStr(custom_service, 120) || null,
          cleanProblem,
          cleanStr(notes, 500) || null,
          schedType,
          scheduledAtSql,
          cleanAddress,
          latNum,
          lngNum,
          generateArrivalCode(),
          selectedWorkerRate,
        ]
      );
      const newId = result.insertId;

      await recordHistory(
        conn,
        newId,
        null,
        'REQUESTED',
        'CUSTOMER',
        req.user.id,
        selectedWorkerId ? 'Requested specific worker' : 'Broadcast to nearby workers'
      );

      if (selectedWorkerId) {
        await createNotification(
          {
            recipientRole: 'WORKER',
            recipientId: selectedWorkerId,
            bookingId: newId,
            title: `New Direct Request #${newId}`,
            message: `${custRows[0].full_name} requested you for ${serviceLabel} (${
              schedType === 'SCHEDULED' ? `Scheduled: ${scheduledAtSql.slice(0, 16)}` : 'ASAP'
            }) at ${cleanAddress}.`,
          },
          conn
        );
        notifiedWorkers = 1;
      } else {
        notifiedWorkers = await notifyEligibleWorkersForBroadcast(
          {
            bookingId: newId,
            serviceSlug: cleanSlug,
            serviceName: serviceLabel,
            customerName: custRows[0].full_name,
            customerLat: latNum,
            customerLng: lngNum,
            addressText: cleanAddress,
            scheduledType: schedType,
          },
          conn
        );
      }

      return newId;
    });

    // The requesting customer is the viewer here (they need their arrival PIN)
    const full = await getFullBooking(bookingId, 'customer');
    res.status(201).json({
      booking: full,
      dispatch: {
        mode: selectedWorkerId ? 'direct' : 'broadcast',
        notified_workers: notifiedWorkers,
      },
    });
  })
);

// GET /api/bookings/customer — List customer's bookings
router.get(
  '/customer',
  requireAuth('customer'),
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT b.*, s.name AS service_name, s.icon AS service_icon,
              w.full_name AS worker_name, w.hourly_rate AS worker_hourly_rate,
              w.rating_avg AS worker_rating, w.phone AS worker_phone,
              (SELECT COUNT(*) FROM worker_quotations q WHERE q.booking_id = b.id AND q.status = 'PENDING') AS pending_quotes_count
       FROM bookings b
       LEFT JOIN services s ON s.slug = b.service_slug
       LEFT JOIN workers w ON w.id = b.worker_id
       WHERE b.customer_id = ?
       ORDER BY b.id DESC`,
      [req.user.id]
    );
    res.json({ bookings: rows });
  })
);

// GET /api/bookings/worker — List worker's assigned jobs + direct REQUESTED + nearby open REQUESTED jobs
router.get(
  '/worker',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const wRows = await query(
      `SELECT id, primary_service_slug, is_available, verification_status, mobile_verified,
              latitude, longitude, service_radius_km
       FROM workers WHERE id = ?`,
      [req.user.id]
    );
    if (!wRows.length) throw httpError(404, 'Worker not found');
    const worker = wRows[0];

    // Direct requests specifically targeted at this worker (shown regardless of online toggle so worker never misses a direct request)
    const directRows = await query(
      `SELECT b.*, s.name AS service_name, s.icon AS service_icon,
              c.full_name AS customer_name,
              (SELECT COUNT(*) FROM worker_quotations q WHERE q.booking_id = b.id AND q.worker_id = ?) AS already_quoted
       FROM bookings b
       LEFT JOIN services s ON s.slug = b.service_slug
       JOIN customers c ON c.id = b.customer_id
       WHERE b.worker_id = ? AND b.status = 'REQUESTED'
       ORDER BY b.id DESC`,
      [req.user.id, req.user.id]
    );
    const directRequests = directRows.map((b) =>
      sanitizeBookingForViewer(
        {
          ...b,
          is_direct_request: true,
          distance_km: haversineKm(worker.latitude, worker.longitude, b.customer_lat, b.customer_lng),
        },
        'worker'
      )
    );

    // Accepted / Active / Completed / Cancelled jobs owned by this worker
    const myJobRows = await query(
      `SELECT b.*, s.name AS service_name, s.icon AS service_icon,
              c.full_name AS customer_name, c.phone AS customer_phone,
              p.status AS payment_status, p.method AS payment_method
       FROM bookings b
       LEFT JOIN services s ON s.slug = b.service_slug
       JOIN customers c ON c.id = b.customer_id
       LEFT JOIN payments p ON p.booking_id = b.id
       WHERE b.worker_id = ? AND b.status <> 'REQUESTED'
       ORDER BY CASE b.status
         WHEN 'ACTIVE' THEN 1
         WHEN 'ACCEPTED' THEN 2
         WHEN 'COMPLETED' THEN 3
         WHEN 'CANCELLED_BY_CUSTOMER' THEN 4
         WHEN 'CANCELLED_BY_WORKER' THEN 5
         ELSE 6
       END, b.id DESC`,
      [req.user.id]
    );
    const myJobs = myJobRows.map((b) => sanitizeBookingForViewer(b, 'worker'));

    // Open broadcast requests matching this worker's services & radius (same rules as dispatch,
    // see services/dispatch.js). Requests this worker already declined are not shown again.
    const openRows = await query(
      `SELECT b.*, s.name AS service_name, s.icon AS service_icon,
              c.full_name AS customer_name,
              (SELECT COUNT(*) FROM worker_quotations q WHERE q.booking_id = b.id AND q.worker_id = ?) AS already_quoted
       FROM bookings b
       LEFT JOIN services s ON s.slug = b.service_slug
       JOIN customers c ON c.id = b.customer_id
       JOIN workers w ON w.id = ?
       WHERE b.status = 'REQUESTED'
         AND b.worker_id IS NULL
         AND ${serviceMatchSql('b.service_slug')}
         AND NOT EXISTS (
           SELECT 1 FROM booking_status_history h
           WHERE h.booking_id = b.id AND h.changed_by_role = 'WORKER' AND h.changed_by_id = w.id
             AND h.from_status = 'REQUESTED' AND h.to_status = 'REQUESTED'
         )
       ORDER BY b.id DESC`,
      [req.user.id, req.user.id]
    );
    const matchingOpen = openRows
      .map((b) => {
        const { distance_km: dist, within_radius: within } = distanceCheck(
          worker,
          b.customer_lat,
          b.customer_lng
        );
        return { booking: b, dist, within };
      })
      .filter((m) => m.within);

    const eligibility = getBroadcastEligibility(worker);
    const broadcastRequests = eligibility.eligible
      ? matchingOpen.map(({ booking, dist }) => ({
          ...redactUnassignedBooking(booking, req.user.id),
          is_direct_request: false,
          distance_km: dist,
        }))
      : [];

    const openRequests = [...directRequests, ...broadcastRequests];

    res.json({
      myJobs,
      openRequests,
      directRequests,
      broadcast: {
        eligible: eligibility.eligible,
        blocked_reasons: eligibility.reasons,
        // Requests waiting nearby that this worker cannot see until the reasons above are fixed
        hidden_open_requests: eligibility.eligible ? 0 : matchingOpen.length,
        service_radius_km: Number(worker.service_radius_km || 0) || null,
        has_location: worker.latitude != null && worker.longitude != null,
      },
    });
  })
);

// GET /api/bookings/:id — Shared booking detail (Customer, assigned/eligible Worker, or Admin)
router.get(
  '/:id',
  requireAuth('customer', 'worker', 'admin'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const booking = await getFullBooking(bookingId, req.user.role);
    if (!booking) throw httpError(404, 'Booking not found');

    if (req.user.role === 'customer' && booking.customer_id !== req.user.id) {
      throw httpError(403, 'Access denied');
    }
    if (req.user.role === 'customer') {
      return res.json({ booking: { ...booking, dispatch: await buildDispatchSummary(booking) } });
    }
    if (req.user.role === 'worker') {
      if (booking.worker_id === req.user.id) {
        return res.json({ booking });
      }
      if (booking.status !== 'REQUESTED' || booking.worker_id !== null) {
        throw httpError(403, 'Access denied');
      }
      const wRows = await query(
        'SELECT is_active, verification_status FROM workers WHERE id = ? LIMIT 1',
        [req.user.id]
      );
      if (!wRows.length || !wRows[0].is_active || wRows[0].verification_status !== 'APPROVED') {
        throw httpError(403, 'Account verification is required to view open requests');
      }
      return res.json({ booking: redactUnassignedBooking(booking, req.user.id) });
    }

    res.json({ booking });
  })
);

// POST /api/bookings/:id/quotations — Approved worker submits/updates their controlled quotation
router.post(
  '/:id/quotations',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const { labor_rate, estimated_total, parts_estimate = 0, notes } = req.body || {};

    const labor = Number(labor_rate);
    const parts = Math.max(0, Number(parts_estimate || 0));
    const estTotal =
      estimated_total != null && estimated_total !== ''
        ? Number(estimated_total)
        : Math.round((labor + parts) * 100) / 100;

    if (Number.isNaN(labor) || labor <= 0) throw httpError(400, 'Valid labor rate is required');
    if (Number.isNaN(parts) || parts < 0) throw httpError(400, 'Parts estimate must be 0 or higher');
    if (Number.isNaN(estTotal) || estTotal <= 0) throw httpError(400, 'Valid estimated total is required');

    const wRows = await query(
      'SELECT full_name, is_active, verification_status, mobile_verified FROM workers WHERE id = ? LIMIT 1',
      [req.user.id]
    );
    if (
      !wRows.length ||
      !wRows[0].is_active ||
      wRows[0].verification_status !== 'APPROVED' ||
      !wRows[0].mobile_verified
    ) {
      throw httpError(403, 'Only mobile-verified and admin-approved workers can submit quotations');
    }

    const bRows = await query('SELECT * FROM bookings WHERE id = ?', [bookingId]);
    if (!bRows.length) throw httpError(404, 'Booking not found');
    const booking = bRows[0];
    if (booking.status !== 'REQUESTED') {
      throw httpError(400, 'Quotations can only be submitted for REQUESTED bookings');
    }
    if (booking.worker_id !== null && booking.worker_id !== req.user.id) {
      throw httpError(403, 'This booking is assigned to another worker');
    }

    await withTransaction(async (conn) => {
      await conn.execute(
        `INSERT INTO worker_quotations (booking_id, worker_id, labor_rate, estimated_total, parts_estimate, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
         ON CONFLICT (booking_id, worker_id) DO UPDATE SET
           labor_rate = EXCLUDED.labor_rate,
           estimated_total = EXCLUDED.estimated_total,
           parts_estimate = EXCLUDED.parts_estimate,
           notes = EXCLUDED.notes,
           status = 'PENDING'`,
        [bookingId, req.user.id, labor, estTotal, parts, cleanStr(notes, 300) || null]
      );

      // If this was a direct request, also reflect the worker's proposed quote on the booking preview
      if (booking.worker_id === req.user.id) {
        await conn.execute(
          `UPDATE bookings SET quoted_amount = ?, parts_amount = ? WHERE id = ?`,
          [labor, parts, bookingId]
        );
      }

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Quotation Received for Booking #${bookingId}`,
          message: `${wRows[0].full_name} sent a quote of ₹${estTotal} (Service ₹${labor}${
            parts > 0 ? ` + Parts ₹${parts}` : ''
          }). Tap to review and confirm.`,
        },
        conn
      );
    });

    const full = await getFullBooking(bookingId, 'worker');
    // A quoting worker on an unassigned (broadcast) request must not receive the customer's
    // contact details, exact address or GPS before the customer picks them.
    const visible = full.worker_id === req.user.id ? full : redactUnassignedBooking(full, req.user.id);
    res.status(201).json({ booking: visible });
  })
);

// PATCH /api/bookings/:id/quotations/:qid/select — Customer selects a worker quotation (moves to ACCEPTED)
router.patch(
  '/:id/quotations/:qid/select',
  requireAuth('customer'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const qid = Number(req.params.qid);

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.customer_id !== req.user.id) throw httpError(403, 'Access denied');
      if (booking.status !== 'REQUESTED') {
        throw httpError(400, 'Quotation can only be selected while booking is REQUESTED');
      }

      const [qRows] = await conn.execute(
        'SELECT * FROM worker_quotations WHERE id = ? AND booking_id = ?',
        [qid, bookingId]
      );
      if (!qRows.length) throw httpError(404, 'Quotation not found');
      const quote = qRows[0];

      const [otherQuotes] = await conn.execute(
        `SELECT worker_id FROM worker_quotations WHERE booking_id = ? AND id <> ?`,
        [bookingId, qid]
      );

      await conn.execute(`UPDATE worker_quotations SET status = 'REJECTED' WHERE booking_id = ? AND id <> ?`, [
        bookingId,
        qid,
      ]);
      await conn.execute(`UPDATE worker_quotations SET status = 'ACCEPTED' WHERE id = ?`, [qid]);
      await conn.execute(
        `UPDATE bookings SET worker_id = ?, quoted_amount = ?, parts_amount = ?, status = 'ACCEPTED' WHERE id = ?`,
        [quote.worker_id, quote.labor_rate || quote.estimated_total, quote.parts_estimate || 0, bookingId]
      );
      await recordHistory(
        conn,
        bookingId,
        'REQUESTED',
        'ACCEPTED',
        'CUSTOMER',
        req.user.id,
        `Selected quotation ₹${quote.estimated_total} (Service ₹${quote.labor_rate}, Parts ₹${quote.parts_estimate || 0})`
      );

      await createNotification(
        {
          recipientRole: 'WORKER',
          recipientId: quote.worker_id,
          bookingId,
          title: `Quotation Accepted! Booking #${bookingId}`,
          message: `The customer accepted your quote of ₹${quote.estimated_total}. Head to ${booking.address_text} and ask for the 4-digit arrival code.`,
        },
        conn
      );

      for (const oq of otherQuotes) {
        await createNotification(
          {
            recipientRole: 'WORKER',
            recipientId: oq.worker_id,
            bookingId,
            title: `Booking #${bookingId} Assigned`,
            message: `The customer selected another worker's quotation for Booking #${bookingId}.`,
          },
          conn
        );
      }
    });

    const full = await getFullBooking(bookingId);
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/accept — Worker accepts a REQUESTED booking (with worker-controlled quote & parts)
router.patch(
  '/:id/accept',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const customQuote = req.body?.quoted_amount != null && req.body.quoted_amount !== '' ? Number(req.body.quoted_amount) : null;
    const partsAmt = req.body?.parts_amount != null && req.body.parts_amount !== '' ? Math.max(0, Number(req.body.parts_amount)) : 0;
    const billNotes = cleanStr(req.body?.bill_notes || req.body?.note, 255) || null;

    if (customQuote !== null && (Number.isNaN(customQuote) || customQuote <= 0)) {
      throw httpError(400, 'Quoted service amount must be greater than ₹0');
    }
    if (Number.isNaN(partsAmt) || partsAmt < 0) {
      throw httpError(400, 'Parts amount cannot be negative');
    }

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];

      if (booking.status !== 'REQUESTED') {
        throw httpError(400, `Cannot accept booking in status ${booking.status}`);
      }
      if (booking.worker_id !== null && booking.worker_id !== req.user.id) {
        throw httpError(403, 'This booking was assigned to another worker');
      }

      const [wRows] = await conn.execute(
        'SELECT full_name, hourly_rate, is_active, verification_status, mobile_verified FROM workers WHERE id = ? FOR UPDATE',
        [req.user.id]
      );
      if (
        !wRows.length ||
        !wRows[0].is_active ||
        wRows[0].verification_status !== 'APPROVED' ||
        !wRows[0].mobile_verified
      ) {
        throw httpError(
          403,
          'Only mobile-verified and admin-approved workers can accept bookings',
          'WORKER_NOT_APPROVED'
        );
      }

      const quotedAmount =
        customQuote && !Number.isNaN(customQuote) && customQuote > 0
          ? customQuote
          : Number(wRows[0]?.hourly_rate || 350);

      await conn.execute(
        `UPDATE bookings
         SET worker_id = ?, quoted_amount = ?, parts_amount = ?, bill_notes = COALESCE(?, bill_notes), status = 'ACCEPTED'
         WHERE id = ?`,
        [req.user.id, quotedAmount, partsAmt, billNotes, bookingId]
      );
      await recordHistory(
        conn,
        bookingId,
        'REQUESTED',
        'ACCEPTED',
        'WORKER',
        req.user.id,
        `Worker accepted with quote ₹${quotedAmount}${partsAmt > 0 ? ` + parts ₹${partsAmt}` : ''}`
      );

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Worker Accepted Booking #${bookingId}`,
          message: `${wRows[0].full_name} accepted your request at ₹${quotedAmount}${
            partsAmt > 0 ? ` (+ ₹${partsAmt} parts est.)` : ''
          }. Share arrival code ${booking.arrival_code} when they arrive.`,
        },
        conn
      );

      // Close out competing quotations (same as when the customer picks a quote) and tell
      // those workers the request is taken, so it does not linger as "pending" for them.
      const [otherQuotes] = await conn.execute(
        `SELECT worker_id FROM worker_quotations
         WHERE booking_id = ? AND worker_id <> ? AND status = 'PENDING'`,
        [bookingId, req.user.id]
      );
      await conn.execute(
        `UPDATE worker_quotations
         SET status = CASE WHEN worker_id = ? THEN 'ACCEPTED' ELSE 'REJECTED' END
         WHERE booking_id = ? AND status = 'PENDING'`,
        [req.user.id, bookingId]
      );
      for (const oq of otherQuotes) {
        await createNotification(
          {
            recipientRole: 'WORKER',
            recipientId: oq.worker_id,
            bookingId,
            title: `Booking #${bookingId} Assigned`,
            message: `Another worker accepted Booking #${bookingId} before your quotation was chosen.`,
          },
          conn
        );
      }
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/reject — Worker rejects a directly assigned REQUESTED booking
router.patch(
  '/:id/reject',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const reason = cleanStr(req.body?.reason, 200);

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.status !== 'REQUESTED') {
        throw httpError(400, 'Only REQUESTED bookings can be rejected');
      }
      if (booking.worker_id !== req.user.id) {
        throw httpError(403, 'You can only reject bookings assigned to you');
      }

      const [wRows] = await conn.execute('SELECT full_name FROM workers WHERE id = ?', [req.user.id]);
      const workerName = wRows[0]?.full_name || 'Assigned worker';

      // Release back to open pool so another worker can accept
      await conn.execute('UPDATE bookings SET worker_id = NULL, quoted_amount = NULL WHERE id = ?', [bookingId]);
      await recordHistory(
        conn,
        bookingId,
        'REQUESTED',
        'REQUESTED',
        'WORKER',
        req.user.id,
        reason || 'Worker declined; returned to nearby pool'
      );

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Request #${bookingId} Opened to Nearby Workers`,
          message: `${workerName} could not take your direct request${reason ? ` (${reason})` : ''}. It is now broadcast to nearby verified workers.`,
        },
        conn
      );

      const [custRows] = await conn.execute('SELECT full_name FROM customers WHERE id = ?', [booking.customer_id]);
      const [svcRows] = await conn.execute('SELECT name FROM services WHERE slug = ? LIMIT 1', [
        booking.service_slug,
      ]);
      await notifyEligibleWorkersForBroadcast(
        {
          bookingId,
          serviceSlug: booking.service_slug,
          serviceName: booking.custom_service || svcRows[0]?.name || booking.service_slug,
          customerName: custRows[0]?.full_name || 'Customer',
          customerLat: booking.customer_lat,
          customerLng: booking.customer_lng,
          addressText: booking.address_text,
          scheduledType: booking.scheduled_type,
          // the worker who declined should not be pinged about the same job again
          excludeWorkerIds: await getDeclinedWorkerIds(bookingId, conn),
        },
        conn
      );
    });
    res.json({ ok: true });
  })
);

// PATCH /api/bookings/:id/start — Worker starts work (ACCEPTED -> ACTIVE) & starts worker-side timer
router.patch(
  '/:id/start',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const providedCode = cleanStr(req.body?.arrival_code, 8);

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.worker_id !== req.user.id) throw httpError(403, 'Access denied');
      if (booking.status !== 'ACCEPTED') {
        throw httpError(400, `Job must be ACCEPTED before starting (current: ${booking.status})`);
      }
      assertValidArrivalCode(booking.arrival_code, providedCode);

      const [wRows] = await conn.execute('SELECT full_name FROM workers WHERE id = ?', [req.user.id]);
      const workerName = wRows[0]?.full_name || 'Your worker';

      await conn.execute(
        `UPDATE bookings SET status = 'ACTIVE', worker_started_at = NOW() WHERE id = ?`,
        [bookingId]
      );
      await recordHistory(conn, bookingId, 'ACCEPTED', 'ACTIVE', 'WORKER', req.user.id, 'Work started');

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Work Started on Booking #${bookingId}`,
          message: `${workerName} has started working on your request.`,
        },
        conn
      );
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/adjust-amount — Worker adjusts service fee, parts, discount, and billing notes
router.patch(
  '/:id/adjust-amount',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const {
      quoted_amount,
      parts_amount,
      discount_amount,
      bill_notes,
    } = req.body || {};

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.worker_id !== req.user.id) throw httpError(403, 'Access denied');

      if (!['ACCEPTED', 'ACTIVE', 'COMPLETED'].includes(booking.status)) {
        throw httpError(400, 'Amounts can only be adjusted on ACCEPTED, ACTIVE, or unpaid COMPLETED bookings');
      }

      let paymentRow = null;
      if (booking.status === 'COMPLETED') {
        const [pRows] = await conn.execute('SELECT * FROM payments WHERE booking_id = ? FOR UPDATE', [
          bookingId,
        ]);
        paymentRow = pRows[0] || null;
        if (paymentRow && paymentRow.status !== 'PENDING') {
          throw httpError(
            409,
            'Bill cannot be adjusted after customer has submitted or completed payment',
            'BILL_LOCKED'
          );
        }
      }

      const nextQuoted =
        quoted_amount !== undefined && quoted_amount !== null && quoted_amount !== ''
          ? Number(quoted_amount)
          : Number(booking.quoted_amount || 0);
      const nextParts =
        parts_amount !== undefined && parts_amount !== null && parts_amount !== ''
          ? Number(parts_amount)
          : Number(booking.parts_amount || 0);
      const nextDiscount =
        discount_amount !== undefined && discount_amount !== null && discount_amount !== ''
          ? Number(discount_amount)
          : Number(booking.discount_amount || 0);
      const nextNotes =
        bill_notes !== undefined ? cleanStr(bill_notes, 255) || null : booking.bill_notes;

      if (Number.isNaN(nextQuoted) || nextQuoted < 0) {
        throw httpError(400, 'Service/labor amount must be 0 or greater');
      }
      if (Number.isNaN(nextParts) || nextParts < 0) {
        throw httpError(400, 'Parts amount must be 0 or greater');
      }
      if (Number.isNaN(nextDiscount) || nextDiscount < 0) {
        throw httpError(400, 'Discount amount must be 0 or greater');
      }

      const newTotal = computeBookingTotal(booking, {
        quoted_amount: nextQuoted,
        parts_amount: nextParts,
        discount_amount: nextDiscount,
      });

      if (booking.status === 'COMPLETED') {
        const commPct = await getCommissionPercent(conn);
        const commission = Math.round(((newTotal * commPct) / 100) * 100) / 100;
        const netWorker = Math.round((newTotal - commission) * 100) / 100;

        await conn.execute(
          `UPDATE bookings
           SET quoted_amount = ?, parts_amount = ?, discount_amount = ?, bill_notes = ?, total_amount = ?
           WHERE id = ?`,
          [nextQuoted, nextParts, nextDiscount, nextNotes, newTotal, bookingId]
        );
        if (paymentRow) {
          await conn.execute(
            `UPDATE payments SET amount = ?, commission_amount = ?, net_worker_amount = ? WHERE id = ?`,
            [newTotal, commission, netWorker, paymentRow.id]
          );
        }
      } else {
        await conn.execute(
          `UPDATE bookings
           SET quoted_amount = ?, parts_amount = ?, discount_amount = ?, bill_notes = ?
           WHERE id = ?`,
          [nextQuoted, nextParts, nextDiscount, nextNotes, bookingId]
        );
      }

      const [wRows] = await conn.execute('SELECT full_name FROM workers WHERE id = ?', [req.user.id]);
      const workerName = wRows[0]?.full_name || 'Worker';

      await recordHistory(
        conn,
        bookingId,
        booking.status,
        booking.status,
        'WORKER',
        req.user.id,
        `Adjusted amounts: Service ₹${nextQuoted}, Parts ₹${nextParts}, Discount ₹${nextDiscount}, Est/Total ₹${newTotal}${
          nextNotes ? ` (${nextNotes})` : ''
        }`
      );

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Charges Updated for Booking #${bookingId}`,
          message: `${workerName} updated the bill breakdown: Service ₹${nextQuoted}, Parts ₹${nextParts}${
            nextDiscount > 0 ? `, Discount -₹${nextDiscount}` : ''
          }. ${booking.status === 'COMPLETED' ? 'Updated Total' : 'Estimated Total'}: ₹${newTotal}.${
            nextNotes ? ` Note: ${nextNotes}` : ''
          }`,
        },
        conn
      );
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/additional-charges — Worker proposes additional charges/parts (requires customer approval)
router.patch(
  '/:id/additional-charges',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const amount = Number(req.body?.additional_charges || 0);
    const note = cleanStr(req.body?.note, 255);

    if (Number.isNaN(amount) || amount < 0) {
      throw httpError(400, 'Valid additional charge amount is required');
    }

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.worker_id !== req.user.id) throw httpError(403, 'Access denied');
      if (!['ACCEPTED', 'ACTIVE'].includes(booking.status)) {
        throw httpError(400, 'Additional charges can only be proposed during ACCEPTED or ACTIVE jobs');
      }

      const [wRows] = await conn.execute('SELECT full_name FROM workers WHERE id = ?', [req.user.id]);
      const workerName = wRows[0]?.full_name || 'Worker';

      await conn.execute(
        `UPDATE bookings
         SET additional_charges = ?, additional_charges_note = ?, additional_charges_approved = 0
         WHERE id = ?`,
        [amount, amount > 0 ? note || null : null, bookingId]
      );

      if (amount > 0) {
        await createNotification(
          {
            recipientRole: 'CUSTOMER',
            recipientId: booking.customer_id,
            bookingId,
            title: `Approval Needed: Extra ₹${amount} on Booking #${bookingId}`,
            message: `${workerName} proposed ₹${amount} in additional charges${
              note ? ` (${note})` : ''
            }. Please approve or decline in Booking #${bookingId}.`,
          },
          conn
        );
      }
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/approve-charges — Customer approves/declines proposed additional charges
router.patch(
  '/:id/approve-charges',
  requireAuth('customer'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const approved = Boolean(req.body?.approved);

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.customer_id !== req.user.id) throw httpError(403, 'Access denied');

      const proposedAmount = Number(booking.additional_charges || 0);

      if (approved) {
        await conn.execute('UPDATE bookings SET additional_charges_approved = 1 WHERE id = ?', [bookingId]);
      } else {
        await conn.execute(
          'UPDATE bookings SET additional_charges = 0, additional_charges_note = NULL, additional_charges_approved = 0 WHERE id = ?',
          [bookingId]
        );
      }

      if (booking.worker_id) {
        await createNotification(
          {
            recipientRole: 'WORKER',
            recipientId: booking.worker_id,
            bookingId,
            title: `Extra Charges ${approved ? 'Approved' : 'Declined'} (#${bookingId})`,
            message: approved
              ? `Customer approved your ₹${proposedAmount} additional charge for Booking #${bookingId}.`
              : `Customer declined the ₹${proposedAmount} additional charge on Booking #${bookingId}.`,
          },
          conn
        );
      }
    });

    const full = await getFullBooking(bookingId);
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/complete — Worker marks job COMPLETED with full billing breakdown
router.patch(
  '/:id/complete',
  requireAuth('worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const hasQuotedOverride =
      req.body?.quoted_amount !== undefined &&
      req.body?.quoted_amount !== null &&
      req.body?.quoted_amount !== '';
    const hasPartsOverride =
      req.body?.parts_amount !== undefined &&
      req.body?.parts_amount !== null &&
      req.body?.parts_amount !== '';
    const hasDiscountOverride =
      req.body?.discount_amount !== undefined &&
      req.body?.discount_amount !== null &&
      req.body?.discount_amount !== '';
    const clientDuration = req.body?.duration_seconds != null ? Number(req.body.duration_seconds) : null;
    const billNotesInput = req.body?.bill_notes !== undefined ? cleanStr(req.body.bill_notes, 255) || null : undefined;

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.worker_id !== req.user.id) throw httpError(403, 'Access denied');
      if (booking.status !== 'ACTIVE') {
        throw httpError(400, `Only ACTIVE jobs can be marked complete (current: ${booking.status})`);
      }

      const [wRows] = await conn.execute(
        'SELECT full_name, hourly_rate, is_active, verification_status, mobile_verified FROM workers WHERE id = ? FOR UPDATE',
        [req.user.id]
      );
      if (
        !wRows.length ||
        !wRows[0].is_active ||
        wRows[0].verification_status !== 'APPROVED' ||
        !wRows[0].mobile_verified
      ) {
        throw httpError(
          403,
          'Only mobile-verified and admin-approved workers can complete bookings',
          'WORKER_NOT_APPROVED'
        );
      }
      const hourlyRate = Number(wRows[0]?.hourly_rate || 350);

      let durationSec = 0;
      if (booking.worker_started_at) {
        const elapsedMs = Date.now() - new Date(booking.worker_started_at).getTime();
        durationSec = Math.max(1, Math.floor(elapsedMs / 1000));
      }
      if (clientDuration && !Number.isNaN(clientDuration) && clientDuration > durationSec) {
        durationSec = Math.floor(clientDuration);
      }

      const baseAmount = hasQuotedOverride
        ? Math.max(0, Number(req.body.quoted_amount))
        : booking.quoted_amount != null
        ? Number(booking.quoted_amount)
        : hourlyRate;
      const partsAmount = hasPartsOverride
        ? Math.max(0, Number(req.body.parts_amount))
        : Math.max(0, Number(booking.parts_amount || 0));
      const discountAmount = hasDiscountOverride
        ? Math.max(0, Number(req.body.discount_amount))
        : Math.max(0, Number(booking.discount_amount || 0));
      const nextBillNotes = billNotesInput !== undefined ? billNotesInput : booking.bill_notes;

      if (Number.isNaN(baseAmount) || Number.isNaN(partsAmount) || Number.isNaN(discountAmount)) {
        throw httpError(400, 'Invalid billing amount provided');
      }

      const totalAmount = computeBookingTotal(booking, {
        quoted_amount: baseAmount,
        parts_amount: partsAmount,
        discount_amount: discountAmount,
      });

      const commPct = await getCommissionPercent(conn);
      const commission = Math.round(((totalAmount * commPct) / 100) * 100) / 100;
      const netWorker = Math.round((totalAmount - commission) * 100) / 100;

      await conn.execute(
        `UPDATE bookings
         SET status = 'COMPLETED',
             worker_completed_at = NOW(),
             duration_seconds = ?,
             quoted_amount = ?,
             parts_amount = ?,
             discount_amount = ?,
             bill_notes = ?,
             total_amount = ?
         WHERE id = ?`,
        [durationSec, baseAmount, partsAmount, discountAmount, nextBillNotes, totalAmount, bookingId]
      );

      await conn.execute(
        `INSERT INTO payments (booking_id, customer_id, worker_id, amount, commission_amount, net_worker_amount, method, status)
         VALUES (?, ?, ?, ?, ?, ?, 'CASH', 'PENDING')
         ON CONFLICT (booking_id) DO UPDATE SET
           amount = EXCLUDED.amount,
           commission_amount = EXCLUDED.commission_amount,
           net_worker_amount = EXCLUDED.net_worker_amount`,
        [bookingId, booking.customer_id, req.user.id, totalAmount, commission, netWorker]
      );

      await conn.execute(
        `UPDATE workers SET total_jobs = total_jobs + 1, trust_points = trust_points + 5 WHERE id = ?`,
        [req.user.id]
      );

      await recordHistory(
        conn,
        bookingId,
        'ACTIVE',
        'COMPLETED',
        'WORKER',
        req.user.id,
        `Job completed · Service ₹${baseAmount}, Parts ₹${partsAmount}, Discount ₹${discountAmount}, Total ₹${totalAmount}`
      );

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Job Completed · Total ₹${totalAmount}`,
          message: `${wRows[0].full_name} completed Booking #${bookingId}. Final payable amount is ₹${totalAmount}. Please settle payment and leave a review.`,
        },
        conn
      );
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.json({ booking: full });
  })
);

// PATCH /api/bookings/:id/cancel — Cancellation rules enforced strictly!
router.patch(
  '/:id/cancel',
  requireAuth('customer', 'worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const reason = cleanStr(req.body?.reason, 255);

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];

      if (req.user.role === 'customer') {
        if (booking.customer_id !== req.user.id) throw httpError(403, 'Access denied');
        if (booking.status !== 'REQUESTED') {
          throw httpError(
            400,
            'Cancellation is only permitted before worker acceptance (REQUESTED state).',
            'CANCELLATION_DISABLED'
          );
        }
        await conn.execute(
          `UPDATE bookings SET status = 'CANCELLED_BY_CUSTOMER', cancel_reason = ? WHERE id = ?`,
          [reason || 'Cancelled by customer', bookingId]
        );
        await recordHistory(
          conn,
          bookingId,
          booking.status,
          'CANCELLED_BY_CUSTOMER',
          'CUSTOMER',
          req.user.id,
          reason || 'Cancelled before worker acceptance'
        );

        if (booking.worker_id) {
          await createNotification(
            {
              recipientRole: 'WORKER',
              recipientId: booking.worker_id,
              bookingId,
              title: `Request #${bookingId} Cancelled`,
              message: `The customer cancelled Booking #${bookingId} before acceptance.`,
            },
            conn
          );
        }
      } else {
        if (booking.worker_id !== req.user.id) throw httpError(403, 'Access denied');
        if (!['ACCEPTED', 'ACTIVE'].includes(booking.status)) {
          throw httpError(400, 'Worker can only cancel an ACCEPTED or ACTIVE job');
        }
        if (!reason) {
          throw httpError(400, 'Please provide a cancellation reason');
        }
        await conn.execute(
          `UPDATE bookings SET status = 'CANCELLED_BY_WORKER', cancel_reason = ? WHERE id = ?`,
          [reason, bookingId]
        );
        await recordHistory(
          conn,
          bookingId,
          booking.status,
          'CANCELLED_BY_WORKER',
          'WORKER',
          req.user.id,
          reason
        );

        await createNotification(
          {
            recipientRole: 'CUSTOMER',
            recipientId: booking.customer_id,
            bookingId,
            title: `Booking #${bookingId} Cancelled by Worker`,
            message: `Worker cancelled Booking #${bookingId}. Reason: ${reason}`,
          },
          conn
        );
      }
    });

    const full = await getFullBooking(bookingId, req.user.role);
    res.json({ booking: full });
  })
);

// POST /api/bookings/:id/pay — Customer initiates direct CASH or verified WALLET settlement
router.post(
  '/:id/pay',
  requireAuth('customer'),
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const method = cleanStr(req.body?.method, 20).toUpperCase();
    if (!['CASH', 'WALLET', 'UPI', 'CARD'].includes(method)) {
      throw httpError(400, 'Invalid payment method');
    }

    if (method === 'UPI' || method === 'CARD') {
      const gatewayConfigured = Boolean(
        env.razorpay?.keyId && env.razorpay?.keySecret && env.razorpay?.webhookSecret
      );
      if (!gatewayConfigured) {
        throw httpError(
          503,
          `Online ${method} payment is disabled until a payment gateway is configured. Please pay by Cash directly to the worker or use verified Wallet balance.`,
          'ONLINE_PAYMENT_DISABLED'
        );
      }
      throw httpError(
        400,
        'Online UPI/Card payments must be completed through the payment gateway checkout and confirmed via webhook.',
        'GATEWAY_CHECKOUT_REQUIRED'
      );
    }

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.customer_id !== req.user.id) throw httpError(403, 'Access denied');
      if (booking.status !== 'COMPLETED') {
        throw httpError(400, 'Payment can only be settled once the job is COMPLETED');
      }

      const [pRows] = await conn.execute('SELECT * FROM payments WHERE booking_id = ? FOR UPDATE', [
        bookingId,
      ]);
      if (!pRows.length) throw httpError(404, 'Payment record not found');
      const payment = pRows[0];

      if (payment.status === 'COMPLETED') {
        throw httpError(409, 'This booking has already been paid', 'ALREADY_PAID');
      }

      const amt = Number(booking.total_amount || payment.amount || 0);

      if (method === 'WALLET') {
        if (amt <= 0) throw httpError(400, 'Invalid booking settlement amount');

        const [debitRes] = await conn.execute(
          `UPDATE customers SET wallet_balance = wallet_balance - ?
           WHERE id = ? AND wallet_balance >= ?`,
          [amt, req.user.id, amt]
        );
        if (!debitRes.affectedRows) {
          const [cRows] = await conn.execute('SELECT wallet_balance FROM customers WHERE id = ?', [
            req.user.id,
          ]);
          const bal = Number(cRows[0]?.wallet_balance || 0);
          throw httpError(400, `Insufficient wallet balance (₹${bal} available, ₹${amt} required)`);
        }

        const walletRef = `WALLET-BK-${bookingId}`;
        await conn.execute(
          `INSERT INTO wallet_transactions (customer_id, amount, type, description, external_ref)
           VALUES (?, ?, 'DEBIT', ?, ?)`,
          [req.user.id, amt, `Payment for Booking #${bookingId}`, walletRef]
        );
        await conn.execute(
          `UPDATE payments
           SET method = 'WALLET', status = 'COMPLETED', transaction_ref = ?, paid_at = NOW()
           WHERE booking_id = ? AND status <> 'COMPLETED'`,
          [walletRef, bookingId]
        );

        if (booking.worker_id) {
          await createNotification(
            {
              recipientRole: 'WORKER',
              recipientId: booking.worker_id,
              bookingId,
              title: `Payment Received (₹${amt})`,
              message: `Customer completed Wallet payment of ₹${amt} for Booking #${bookingId}.`,
            },
            conn
          );
        }
      } else if (method === 'CASH') {
        if (payment.status === 'AWAITING_CONFIRMATION') {
          throw httpError(409, 'Cash payment is already awaiting worker confirmation', 'ALREADY_SUBMITTED');
        }
        await conn.execute(
          `UPDATE payments
           SET method = 'CASH', status = 'AWAITING_CONFIRMATION', transaction_ref = NULL
           WHERE booking_id = ? AND status = 'PENDING'`,
          [bookingId]
        );

        if (booking.worker_id) {
          await createNotification(
            {
              recipientRole: 'WORKER',
              recipientId: booking.worker_id,
              bookingId,
              title: `Confirm Cash Payment (₹${amt})`,
              message: `Customer marked ₹${amt} cash paid for Booking #${bookingId}. Please confirm receipt on the job page.`,
            },
            conn
          );
        }
      }
    });

    const full = await getFullBooking(bookingId);
    res.json({ booking: full });
  })
);

// POST /api/bookings/:id/confirm-cash — Assigned worker confirms receipt of direct cash payment
router.post(
  '/:id/confirm-cash',
  requireAuth('worker'),
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.worker_id !== req.user.id) throw httpError(403, 'Access denied');
      if (booking.status !== 'COMPLETED') {
        throw httpError(400, 'Cash receipt can only be confirmed after job completion');
      }

      const [pRows] = await conn.execute('SELECT * FROM payments WHERE booking_id = ? FOR UPDATE', [
        bookingId,
      ]);
      if (!pRows.length) throw httpError(404, 'Payment record not found');
      const payment = pRows[0];
      if (payment.status === 'COMPLETED') {
        throw httpError(409, 'Payment is already marked completed', 'ALREADY_PAID');
      }

      await conn.execute(
        `UPDATE payments
         SET method = 'CASH',
             status = 'COMPLETED',
             paid_at = COALESCE(paid_at, NOW()),
             confirmed_by_worker_at = NOW()
         WHERE booking_id = ? AND status <> 'COMPLETED'`,
        [bookingId]
      );

      await createNotification(
        {
          recipientRole: 'CUSTOMER',
          recipientId: booking.customer_id,
          bookingId,
          title: `Cash Payment Confirmed (#${bookingId})`,
          message: `Worker confirmed receiving ₹${payment.amount} for Booking #${bookingId}. Thank you for using Go Coolie!`,
        },
        conn
      );
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.json({ booking: full });
  })
);

// GET /api/bookings/:id/messages
router.get(
  '/:id/messages',
  requireAuth('customer', 'worker', 'admin'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const bRows = await query('SELECT customer_id, worker_id FROM bookings WHERE id = ?', [bookingId]);
    if (!bRows.length) throw httpError(404, 'Booking not found');
    if (req.user.role === 'customer' && bRows[0].customer_id !== req.user.id) {
      throw httpError(403, 'Access denied');
    }
    if (req.user.role === 'worker' && bRows[0].worker_id !== req.user.id) {
      throw httpError(403, 'Access denied');
    }

    const messages = await query(
      'SELECT * FROM messages WHERE booking_id = ? ORDER BY id ASC',
      [bookingId]
    );
    res.json({ messages });
  })
);

// POST /api/bookings/:id/messages
router.post(
  '/:id/messages',
  requireAuth('customer', 'worker'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const text = cleanStr(req.body?.message_text, 2000);
    if (!text) throw httpError(400, 'Message cannot be empty');

    const bRows = await query('SELECT customer_id, worker_id FROM bookings WHERE id = ?', [bookingId]);
    if (!bRows.length) throw httpError(404, 'Booking not found');
    const booking = bRows[0];
    if (req.user.role === 'customer' && booking.customer_id !== req.user.id) {
      throw httpError(403, 'Access denied');
    }
    if (req.user.role === 'worker' && booking.worker_id !== req.user.id) {
      throw httpError(403, 'Access denied');
    }

    const senderRole = req.user.role.toUpperCase();
    await query(
      'INSERT INTO messages (booking_id, sender_role, sender_id, message_text) VALUES (?, ?, ?, ?)',
      [bookingId, senderRole, req.user.id, text]
    );

    if (senderRole === 'CUSTOMER' && booking.worker_id) {
      await createNotification({
        recipientRole: 'WORKER',
        recipientId: booking.worker_id,
        bookingId,
        title: `New Message on Job #${bookingId}`,
        message: text.slice(0, 140),
      });
    } else if (senderRole === 'WORKER') {
      await createNotification({
        recipientRole: 'CUSTOMER',
        recipientId: booking.customer_id,
        bookingId,
        title: `Message from Worker (#${bookingId})`,
        message: text.slice(0, 140),
      });
    }

    const messages = await query(
      'SELECT * FROM messages WHERE booking_id = ? ORDER BY id ASC',
      [bookingId]
    );
    res.status(201).json({ messages });
  })
);

// POST /api/bookings/:id/review — Customer submits review for COMPLETED booking
router.post(
  '/:id/review',
  requireAuth('customer'),
  asyncHandler(async (req, res) => {
    const bookingId = Number(req.params.id);
    const rating = Number(req.body?.rating || 0);
    const tags = Array.isArray(req.body?.tags) ? req.body.tags : [];
    const comment = cleanStr(req.body?.comment, 1000);

    if (Number.isNaN(rating) || rating < 1 || rating > 5) {
      throw httpError(400, 'Rating must be between 1 and 5 stars');
    }

    await withTransaction(async (conn) => {
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ?', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.customer_id !== req.user.id) throw httpError(403, 'Access denied');
      if (booking.status !== 'COMPLETED' || !booking.worker_id) {
        throw httpError(400, 'You can only review a completed booking');
      }

      const [existing] = await conn.execute('SELECT id FROM reviews WHERE booking_id = ?', [bookingId]);
      if (existing.length) throw httpError(409, 'Review already submitted for this booking');

      await conn.execute(
        'INSERT INTO reviews (booking_id, customer_id, worker_id, rating, tags_json, comment) VALUES (?, ?, ?, ?, ?, ?)',
        [bookingId, req.user.id, booking.worker_id, rating, JSON.stringify(tags), comment || null]
      );

      const [avgRows] = await conn.execute(
        'SELECT ROUND(AVG(rating), 2) AS avg_rating FROM reviews WHERE worker_id = ?',
        [booking.worker_id]
      );
      await conn.execute('UPDATE workers SET rating_avg = ? WHERE id = ?', [
        avgRows[0]?.avg_rating || rating,
        booking.worker_id,
      ]);

      await createNotification(
        {
          recipientRole: 'WORKER',
          recipientId: booking.worker_id,
          bookingId,
          title: `New ${rating}★ Review Received!`,
          message: comment
            ? `Customer rated Booking #${bookingId} ${rating}/5: "${comment.slice(0, 120)}"`
            : `Customer rated Booking #${bookingId} ${rating} out of 5 stars!`,
        },
        conn
      );
    });

    const full = await getFullBooking(bookingId, 'worker');
    res.status(201).json({ booking: full });
  })
);

export default router;
