import crypto from 'crypto';
import express from 'express';
import { withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { asyncHandler, httpError } from '../utils/helpers.js';

const router = express.Router();

export function verifyRazorpayWebhookSignature(rawBody, signature, secret) {
  if (!secret || !signature || !rawBody) return false;
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const expectedHex = crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');
  const bufA = Buffer.from(expectedHex, 'hex');
  const bufB = Buffer.from(String(signature).trim(), 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Process a verified Razorpay webhook payload inside a DB transaction.
 * Exported separately for unit/integration testing.
 */
export async function processRazorpayWebhook({ payload, rawBody, signature, cfg = env, withTransactionFn = withTransaction }) {
  if (!cfg.razorpay?.webhookSecret) {
    throw httpError(503, 'Payment webhook is not configured', 'PAYMENT_GATEWAY_UNCONFIGURED');
  }
  if (!verifyRazorpayWebhookSignature(rawBody, signature, cfg.razorpay.webhookSecret)) {
    throw httpError(401, 'Invalid payment webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const eventType = String(payload?.event || '');
  if (!['payment.captured', 'order.paid'].includes(eventType)) {
    return { ok: true, ignored: true, event: eventType };
  }

  const paymentEntity = payload?.payload?.payment?.entity;
  if (!paymentEntity || paymentEntity.status !== 'captured') {
    return { ok: true, ignored: true, reason: 'Payment not captured' };
  }

  const transactionRef = String(paymentEntity.id || '');
  if (!transactionRef) {
    throw httpError(400, 'Missing payment transaction reference', 'MISSING_TX_REF');
  }

  const eventId = String(payload?.event_id || `${eventType}:${transactionRef}`);
  const amountRupees = Math.round(Number(paymentEntity.amount || 0)) / 100;
  if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
    throw httpError(400, 'Invalid captured payment amount', 'INVALID_AMOUNT');
  }

  const notes = paymentEntity.notes || {};
  const purpose = String(notes.purpose || 'wallet_topup');
  const customerId = notes.customer_id ? Number(notes.customer_id) : null;
  const bookingId = notes.booking_id ? Number(notes.booking_id) : null;
  const payloadHash = crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(rawBody) ? rawBody : JSON.stringify(payload || {}))
    .digest('hex');

  return await withTransactionFn(async (conn) => {
    const [existingEvent] = await conn.execute(
      'SELECT id FROM payment_webhook_events WHERE event_id = ? LIMIT 1 FOR UPDATE',
      [eventId]
    );
    if (existingEvent.length) {
      return { ok: true, idempotent: true, event_id: eventId };
    }

    await conn.execute(
      `INSERT INTO payment_webhook_events
       (provider, event_id, event_type, customer_id, booking_id, amount, transaction_ref, status, payload_hash)
       VALUES ('razorpay', ?, ?, ?, ?, ?, ?, 'PROCESSED', ?)`,
      [eventId, eventType, customerId, bookingId, amountRupees, transactionRef, payloadHash]
    );

    if (purpose === 'wallet_topup') {
      if (!customerId) {
        throw httpError(400, 'Missing customer_id in wallet top-up webhook notes');
      }
      const [existingTx] = await conn.execute(
        'SELECT id FROM wallet_transactions WHERE external_ref = ? LIMIT 1',
        [transactionRef]
      );
      if (existingTx.length) {
        return { ok: true, idempotent: true, transaction_ref: transactionRef };
      }

      const [custUpdate] = await conn.execute(
        'UPDATE customers SET wallet_balance = wallet_balance + ? WHERE id = ?',
        [amountRupees, customerId]
      );
      if (!custUpdate.affectedRows) {
        throw httpError(404, 'Customer not found for wallet credit');
      }
      await conn.execute(
        `INSERT INTO wallet_transactions (customer_id, amount, type, description, external_ref)
         VALUES (?, ?, 'CREDIT', ?, ?)`,
        [customerId, amountRupees, `Verified Razorpay top-up (${transactionRef})`, transactionRef]
      );
      return { ok: true, purpose, customer_id: customerId, amount: amountRupees, transaction_ref: transactionRef };
    }

    if (purpose === 'booking_payment') {
      if (!bookingId) {
        throw httpError(400, 'Missing booking_id in booking payment webhook notes');
      }
      const [bRows] = await conn.execute('SELECT * FROM bookings WHERE id = ? LIMIT 1 FOR UPDATE', [bookingId]);
      if (!bRows.length) throw httpError(404, 'Booking not found');
      const booking = bRows[0];
      if (booking.status !== 'COMPLETED') {
        throw httpError(409, 'Booking is not in COMPLETED state');
      }

      const [pRows] = await conn.execute('SELECT * FROM payments WHERE booking_id = ? LIMIT 1 FOR UPDATE', [bookingId]);
      if (!pRows.length) throw httpError(404, 'Payment record not found');
      const payment = pRows[0];
      if (payment.status === 'COMPLETED') {
        return { ok: true, idempotent: true, booking_id: bookingId, transaction_ref: payment.transaction_ref };
      }

      const requiredAmount = Number(booking.total_amount || payment.amount || 0);
      if (amountRupees + 0.01 < requiredAmount) {
        throw httpError(400, 'Captured amount does not match booking total');
      }

      const payMethod = paymentEntity.method === 'card' ? 'CARD' : 'UPI';
      await conn.execute(
        `UPDATE payments
         SET method = ?, status = 'COMPLETED', transaction_ref = ?, paid_at = NOW()
         WHERE booking_id = ? AND status <> 'COMPLETED'`,
        [payMethod, transactionRef, bookingId]
      );
      return { ok: true, purpose, booking_id: bookingId, amount: amountRupees, transaction_ref: transactionRef };
    }

    return { ok: true, ignored: true, reason: `Unhandled purpose: ${purpose}` };
  });
}

// POST /api/payments/webhook/razorpay — Trusted Razorpay webhook endpoint
router.post(
  '/webhook/razorpay',
  asyncHandler(async (req, res) => {
    const signature = req.headers['x-razorpay-signature'];
    const result = await processRazorpayWebhook({
      payload: req.body,
      rawBody: req.rawBody,
      signature: typeof signature === 'string' ? signature : '',
      cfg: env,
    });
    res.json(result);
  })
);

export default router;
