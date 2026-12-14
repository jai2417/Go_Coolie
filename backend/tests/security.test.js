import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { buildEnv, parseAllowedOrigins, validateEnvConfig } from '../config/env.js';
import {
  processRazorpayWebhook,
  verifyRazorpayWebhookSignature,
} from '../routes/payment.routes.js';
import {
  detectMagicFileType,
  validateUploadBuffer,
} from '../middleware/upload.js';
import {
  signDocumentAccess,
  verifyDocumentAccess,
} from '../routes/documents.routes.js';
import {
  extractVerifiedIndianPhoneFromSupabaseUser,
  registerVerifiedAccountWithSupabasePhone,
  resetPasswordWithSupabasePhone,
  syncSupabaseUserProfile,
  verifySupabasePhoneForAccount,
} from '../services/supabasePhone.js';
import {
  fetchPhoneEmailProfile,
  loginOrRegisterWithPhoneEmail,
  registerWithPhoneEmail,
  validatePhoneEmailUrl,
  verifyPhoneEmailAndPersist,
} from '../services/phoneEmail.js';
import {
  assertValidArrivalCode,
  sanitizeBookingForViewer,
} from '../routes/booking.routes.js';
import { signAppToken, verifySupabaseAccessToken } from '../middleware/auth.js';
import { query, pool } from '../config/db.js';
import { env } from '../config/env.js';

// 1. Production Configuration Fail-Fast Tests
test('validateEnvConfig rejects unsafe production defaults and allows valid prod config', () => {
  assert.throws(
    () =>
      validateEnvConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'gocoolie_local_dev_jwt_secret_2026',
        DB_HOST: 'db.internal',
        DB_USER: 'gocoolie',
        DB_PASSWORD: 'strong_db_password',
        DB_NAME: 'gocoolie',
        CLIENT_ORIGIN: 'https://app.gocoolie.in',
      }),
    /JWT_SECRET/
  );

  assert.throws(
    () =>
      validateEnvConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(40),
        DB_HOST: 'db.internal',
        DB_USER: 'gocoolie',
        DB_PASSWORD: 'strong_db_password',
        DB_NAME: 'gocoolie',
        CLIENT_ORIGIN: 'http://localhost:5173',
      }),
    /localhost/
  );

  assert.doesNotThrow(() =>
    validateEnvConfig({
      NODE_ENV: 'production',
      JWT_SECRET: '9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e',
      DB_HOST: 'db.internal',
      DB_USER: 'gocoolie',
      DB_PASSWORD: 'strong_db_password',
      DB_NAME: 'gocoolie',
      CLIENT_ORIGIN: 'https://app.gocoolie.in',
    })
  );

  const prodBuilt = buildEnv({
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://go-coolie.vercel.app/',
    CORS_ORIGINS: 'https://go-coolie.vercel.app/, https://admin.gocoolie.in/',
    DB_SSL: 'true',
  });
  assert.equal(prodBuilt.adminSeed.password, '');
  assert.equal(prodBuilt.jwtSecret, '');
  assert.equal(prodBuilt.host, '0.0.0.0');
  assert.equal(prodBuilt.clientOrigin, 'https://go-coolie.vercel.app');
  assert.deepEqual(
    parseAllowedOrigins({ NODE_ENV: 'production', CLIENT_ORIGIN: 'https://go-coolie.vercel.app/' }),
    ['https://go-coolie.vercel.app']
  );
  assert.equal(prodBuilt.db.ssl, true);
  assert.equal(prodBuilt.db.sslRejectUnauthorized, true);
});

// 2. Supabase Auth Phone Extraction, Sync & Profile Verification Tests
test('Supabase phone extraction, sync, profile verification, and password reset enforce strict validation', async () => {
  assert.equal(
    extractVerifiedIndianPhoneFromSupabaseUser({
      id: 'sb-1',
      phone: '+919876543210',
      phone_confirmed_at: '2026-12-11T00:00:00Z',
    }),
    '9876543210'
  );
  assert.equal(
    extractVerifiedIndianPhoneFromSupabaseUser({
      id: 'sb-2',
      phone: '+919876543210',
      phone_confirmed_at: null,
    }),
    null
  );
  assert.equal(
    extractVerifiedIndianPhoneFromSupabaseUser({
      id: 'sb-3',
      phone: '+14155551234',
      phone_confirmed_at: '2026-12-11T00:00:00Z',
    }),
    null
  );

  // Sync verified Supabase phone user creates MySQL row with mobile_verified = 1
  let createdCustomer = null;
  const syncedCustomer = await syncSupabaseUserProfile({
    accessToken: 'sb_phone_tok_1',
    role: 'customer',
    verifyTokenFn: async () => ({
      id: 'sb-uid-cust-1',
      email: null,
      phone: '+919876543210',
      phone_confirmed_at: '2026-12-11T01:00:00Z',
      user_metadata: {},
    }),
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('SELECT * FROM customers WHERE id = ?')) {
            return [[createdCustomer]];
          }
          if (sql.includes('SELECT * FROM customers WHERE')) return [[]];
          if (sql.includes('INSERT INTO customers')) {
            createdCustomer = {
              id: 77,
              supabase_uid: params[0],
              email: params[1],
              full_name: params[2],
              phone: params[4],
              phone_country_code: '+91',
              mobile_verified: params[5],
              is_active: 1,
            };
            return [{ insertId: 77 }];
          }
          return [{ affectedRows: 1 }];
        },
      }),
  });
  assert.equal(syncedCustomer.id, 77);
  assert.equal(syncedCustomer.phone, '9876543210');
  assert.equal(syncedCustomer.mobile_verified, 1);

  // verifySupabasePhoneForAccount rejects unconfirmed phone and phone mismatch
  await assert.rejects(
    () =>
      verifySupabasePhoneForAccount({
        role: 'worker',
        userId: 5,
        accessToken: 'tok_unconfirmed',
        phoneFromRequest: '9876543210',
        verifyTokenFn: async () => ({
          id: 'sb-uid-wrk-1',
          phone: '+919876543210',
          phone_confirmed_at: null,
        }),
      }),
    (err) => err.status === 403 && err.code === 'PHONE_NOT_CONFIRMED'
  );

  await assert.rejects(
    () =>
      verifySupabasePhoneForAccount({
        role: 'worker',
        userId: 5,
        accessToken: 'tok_mismatch',
        phoneFromRequest: '9999999999',
        verifyTokenFn: async () => ({
          id: 'sb-uid-wrk-1',
          phone: '+919876543210',
          phone_confirmed_at: '2026-12-11T01:00:00Z',
        }),
      }),
    (err) => err.status === 400 && err.code === 'PHONE_MISMATCH'
  );

  let updatedWorkerPhone = false;
  const verifiedWorker = await verifySupabasePhoneForAccount({
    role: 'worker',
    userId: 5,
    accessToken: 'tok_ok',
    phoneFromRequest: '9876543210',
    verifyTokenFn: async () => ({
      id: 'sb-uid-wrk-1',
      phone: '+919876543210',
      phone_confirmed_at: '2026-12-11T01:00:00Z',
    }),
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql) {
          if (sql.includes('SELECT * FROM workers WHERE id = ? LIMIT 1 FOR UPDATE')) {
            return [[{ id: 5, is_active: 1, full_name: 'Worker 5' }]];
          }
          if (sql.includes('WHERE phone = ? AND id <> ?') || sql.includes('WHERE supabase_uid = ? AND id <> ?')) {
            return [[]];
          }
          if (sql.includes('UPDATE workers')) {
            updatedWorkerPhone = true;
            return [{ affectedRows: 1 }];
          }
          if (sql.includes('SELECT * FROM workers WHERE id = ? LIMIT 1')) {
            return [[{ id: 5, phone: '9876543210', phone_country_code: '+91', mobile_verified: 1 }]];
          }
          return [[]];
        },
      }),
  });
  assert.equal(updatedWorkerPhone, true);
  assert.equal(verifiedWorker.mobile_verified, 1);

  // resetPasswordWithSupabasePhone rejects mismatch and updates password when confirmed
  await assert.rejects(
    () =>
      resetPasswordWithSupabasePhone({
        role: 'customer',
        phone: '9876543210',
        accessToken: 'tok_bad_phone',
        newPassword: 'newpassword123',
        verifyTokenFn: async () => ({
          id: 'sb-uid-1',
          phone: '+919111111111',
          phone_confirmed_at: '2026-12-11T01:00:00Z',
        }),
      }),
    (err) => err.status === 403 && err.code === 'PHONE_MISMATCH'
  );

  let passwordUpdated = false;
  const resetRes = await resetPasswordWithSupabasePhone({
    role: 'customer',
    phone: '9876543210',
    accessToken: 'tok_reset_ok',
    newPassword: 'newpassword123',
    verifyTokenFn: async () => ({
      id: 'sb-uid-1',
      phone: '+919876543210',
      phone_confirmed_at: '2026-12-11T01:00:00Z',
    }),
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql) {
          if (sql.includes('SELECT id, is_active FROM customers WHERE phone = ?')) {
            return [[{ id: 7, is_active: 1 }]];
          }
          if (sql.includes('UPDATE customers')) {
            passwordUpdated = true;
            return [{ affectedRows: 1 }];
          }
          return [[]];
        },
      }),
  });
  assert.equal(resetRes.ok, true);
  assert.equal(passwordUpdated, true);

  // verifySupabaseAccessToken queries /auth/v1/user when requireFreshUser=true
  const freshUser = await verifySupabaseAccessToken('jwt_abc', {
    requireFreshUser: true,
    cfg: { supabase: { url: 'https://example.supabase.co', anonKey: 'anon_123', jwtSecret: '' } },
    fetchFn: async (url) => {
      assert.equal(url, 'https://example.supabase.co/auth/v1/user');
      return {
        ok: true,
        json: async () => ({ id: 'sb-live-1', phone: '+919876543210', phone_confirmed_at: '2026-12-11T01:00:00Z' }),
      };
    },
  });
  assert.equal(freshUser.id, 'sb-live-1');
});

// 3. Payment Webhook Signature Verification & Idempotency Tests
test('Razorpay webhook rejects bad signature and handles idempotent wallet credits', async () => {
  const secret = 'rzp_webhook_secret_test';
  const payload = {
    event: 'payment.captured',
    event_id: 'evt_test_001',
    payload: {
      payment: {
        entity: {
          id: 'pay_test_001',
          status: 'captured',
          amount: 50000, // ₹500
          method: 'upi',
          notes: { purpose: 'wallet_topup', customer_id: '7' },
        },
      },
    },
  };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const validSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.equal(verifyRazorpayWebhookSignature(rawBody, validSig, secret), true);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, 'deadbeef'.repeat(8), secret), false);

  await assert.rejects(
    () =>
      processRazorpayWebhook({
        payload,
        rawBody,
        signature: 'bad',
        cfg: { razorpay: { webhookSecret: secret } },
      }),
    (err) => err.status === 401 && err.code === 'INVALID_WEBHOOK_SIGNATURE'
  );

  const seenEvents = new Set();
  let walletBalance = 0;
  const mockTx = async (fn) => {
    const conn = {
      async execute(sql, params) {
        if (sql.includes('FROM payment_webhook_events WHERE event_id')) {
          return [seenEvents.has(params[0]) ? [{ id: 1 }] : []];
        }
        if (sql.includes('INSERT INTO payment_webhook_events')) {
          seenEvents.add(params[0]);
          return [{ insertId: 1 }];
        }
        if (sql.includes('FROM wallet_transactions WHERE external_ref')) {
          return [[]];
        }
        if (sql.includes('UPDATE customers SET wallet_balance')) {
          walletBalance += Number(params[0]);
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 1 }];
      },
    };
    return await fn(conn);
  };

  const first = await processRazorpayWebhook({
    payload,
    rawBody,
    signature: validSig,
    cfg: { razorpay: { webhookSecret: secret } },
    withTransactionFn: mockTx,
  });
  assert.equal(first.ok, true);
  assert.equal(walletBalance, 500);

  // Duplicate webhook replay must NOT double-credit
  const replay = await processRazorpayWebhook({
    payload,
    rawBody,
    signature: validSig,
    cfg: { razorpay: { webhookSecret: secret } },
    withTransactionFn: mockTx,
  });
  assert.equal(replay.idempotent, true);
  assert.equal(walletBalance, 500);
});

// 4. Magic-Byte File Validation & Signed Document URL Tests
test('detectMagicFileType validates actual content and rejects spoofed payloads', () => {
  const spoofedHtml = Buffer.from('<html><script>alert(1)</script></html>');
  assert.equal(detectMagicFileType(spoofedHtml), null);
  assert.throws(
    () => validateUploadBuffer(spoofedHtml, { allowPdf: true }),
    (err) => err.code === 'INVALID_FILE_CONTENT'
  );

  const realPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
  assert.equal(detectMagicFileType(realPdf)?.ext, '.pdf');
  assert.throws(
    () => validateUploadBuffer(realPdf, { allowPdf: false }),
    (err) => err.code === 'INVALID_FILE_TYPE'
  );
  assert.equal(validateUploadBuffer(realPdf, { allowPdf: true }).ext, '.pdf');

  const realPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  assert.equal(validateUploadBuffer(realPng, { allowPdf: false }).ext, '.png');

  const exp = Math.floor(Date.now() / 1000) + 60;
  const sig = signDocumentAccess(42, exp, 'doc-secret');
  assert.equal(verifyDocumentAccess(42, exp, sig, 'doc-secret'), true);
  assert.equal(verifyDocumentAccess(43, exp, sig, 'doc-secret'), false);
  assert.equal(verifyDocumentAccess(42, exp - 120, sig, 'doc-secret'), false);
});

// 5. End-to-End API Security Integration Tests (against running backend + XAMPP MySQL)
test('Live API enforces wallet, payment, worker privacy, private docs, and authorization', async (t) => {
  const health = await fetch('http://localhost:5000/api/health').catch(() => null);
  if (!health || !health.ok) {
    t.skip('Backend server is not listening on http://localhost:5000');
    return;
  }

  // Create isolated temporary customer, unapproved worker, approved worker, booking & private doc
  const uniq = `${Date.now()}_${crypto.randomInt(1000, 9999)}`;
  let custId, otherCustId, unapprovedWorkerId, approvedWorkerId, bookingId, docId;
  const dummyDocFile = `test_doc_${uniq}.pdf`;
  const dummyDocPath = path.join(env.storage.privateUploadDir, 'documents', dummyDocFile);

  try {
    const c1 = await query(
      `INSERT INTO customers (email, full_name, phone, wallet_balance) VALUES (?, 'Sec Cust 1', ?, 0.00)`,
      [`sec_c1_${uniq}@example.com`, `99${String(crypto.randomInt(10000000, 99999999))}`]
    );
    custId = c1.insertId;

    const c2 = await query(
      `INSERT INTO customers (email, full_name, phone, wallet_balance) VALUES (?, 'Sec Cust 2', ?, 0.00)`,
      [`sec_c2_${uniq}@example.com`, `98${String(crypto.randomInt(10000000, 99999999))}`]
    );
    otherCustId = c2.insertId;

    const wUnapp = await query(
      `INSERT INTO workers (email, full_name, primary_service_slug, home_address, latitude, longitude, is_available, verification_status)
       VALUES (?, 'Unapproved Worker', 'ac', 'Secret Home 123', 13.0827, 80.2707, 1, 'PENDING')`,
      [`sec_wu_${uniq}@example.com`]
    );
    unapprovedWorkerId = wUnapp.insertId;

    const wApp = await query(
      `INSERT INTO workers (email, full_name, city_area, primary_service_slug, home_address, latitude, longitude, is_available, verification_status, mobile_verified)
       VALUES (?, 'Approved Worker', 'Anna Nagar', 'ac', 'Private Apt 402, Secret Lane', 13.0827, 80.2707, 1, 'APPROVED', 1)`,
      [`sec_wa_${uniq}@example.com`]
    );
    approvedWorkerId = wApp.insertId;

    fs.mkdirSync(path.dirname(dummyDocPath), { recursive: true });
    fs.writeFileSync(dummyDocPath, '%PDF-1.4\n%TestPrivateDoc\n');
    const docRes = await query(
      `INSERT INTO worker_documents (worker_id, doc_type, file_url, file_name, status)
       VALUES (?, 'AADHAAR_FRONT', ?, 'id.pdf', 'PENDING')`,
      [approvedWorkerId, `private:${dummyDocFile}`]
    );
    docId = docRes.insertId;

    const bRes = await query(
      `INSERT INTO bookings (customer_id, worker_id, service_slug, problem_description, address_text, status, total_amount)
       VALUES (?, ?, 'ac', 'Test AC leak', '12 Main St, Chennai', 'COMPLETED', 500.00)`,
      [custId, approvedWorkerId]
    );
    bookingId = bRes.insertId;
    await query(
      `INSERT INTO payments (booking_id, customer_id, worker_id, amount, commission_amount, net_worker_amount, method, status)
       VALUES (?, ?, ?, 500.00, 0.00, 500.00, 'CASH', 'PENDING')`,
      [bookingId, custId, approvedWorkerId]
    );

    const custToken = signAppToken({ id: custId, role: 'customer' });
    const otherCustToken = signAppToken({ id: otherCustId, role: 'customer' });
    const unappWorkerToken = signAppToken({ id: unapprovedWorkerId, role: 'worker' });
    const appWorkerToken = signAppToken({ id: approvedWorkerId, role: 'worker' });

    // A. Wallet topup is disabled (503)
    const topupRes = await fetch('http://localhost:5000/api/customers/wallet/topup', {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 5000 }),
    });
    assert.equal(topupRes.status, 503);

    // B. Online UPI/Card settlement is disabled (503) & Cash moves to AWAITING_CONFIRMATION, cannot double pay
    const upiRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/pay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'UPI' }),
    });
    assert.equal(upiRes.status, 503);

    const cashRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/pay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'CASH' }),
    });
    assert.equal(cashRes.status, 200);
    const cashBody = await cashRes.json();
    assert.equal(cashBody.booking.payment.status, 'AWAITING_CONFIRMATION');

    const confirmRes = await fetch(`http://localhost:5000/api/bookings/${bookingId}/confirm-cash`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${appWorkerToken}` },
    });
    assert.equal(confirmRes.status, 200);
    const confirmBody = await confirmRes.json();
    assert.equal(confirmBody.booking.payment.status, 'COMPLETED');

    // Second pay attempt rejected (409 ALREADY_PAID)
    const doublePay = await fetch(`http://localhost:5000/api/bookings/${bookingId}/pay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'CASH' }),
    });
    assert.equal(doublePay.status, 409);

    // C. Worker discovery excludes unverified even with include_unverified=true, strips home_address & exact coords
    const discRes = await fetch('http://localhost:5000/api/workers/discover?service=ac&include_unverified=true');
    assert.equal(discRes.status, 200);
    const discBody = await discRes.json();
    assert.equal(discBody.workers.some((w) => w.id === unapprovedWorkerId), false);
    const foundApp = discBody.workers.find((w) => w.id === approvedWorkerId);
    assert.ok(foundApp);
    assert.equal('home_address' in foundApp, false);
    assert.equal('latitude' in foundApp, false);
    assert.equal('longitude' in foundApp, false);

    // D. Private documents are not served statically & require ownership/admin
    const staticDoc = await fetch(`http://localhost:5000/uploads/${dummyDocFile}`);
    assert.equal(staticDoc.status, 404);

    const unauthDoc = await fetch(`http://localhost:5000/api/documents/${docId}/file`);
    assert.equal(unauthDoc.status, 401);

    const wrongWorkerDoc = await fetch(`http://localhost:5000/api/documents/${docId}/file`, {
      headers: { Authorization: `Bearer ${unappWorkerToken}` },
    });
    assert.equal(wrongWorkerDoc.status, 403);

    const signedRes = await fetch(`http://localhost:5000/api/documents/${docId}/signed-url`, {
      headers: { Authorization: `Bearer ${appWorkerToken}` },
    });
    assert.equal(signedRes.status, 200);
    const signedBody = await signedRes.json();
    const downloadDoc = await fetch(`http://localhost:5000${signedBody.url}`);
    assert.equal(downloadDoc.status, 200);

    // E. Cross-customer & cross-role isolation
    const otherBooking = await fetch(`http://localhost:5000/api/bookings/${bookingId}`, {
      headers: { Authorization: `Bearer ${otherCustToken}` },
    });
    assert.equal(otherBooking.status, 403);

    const custToAdmin = await fetch('http://localhost:5000/api/admin/stats', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(custToAdmin.status, 403);

    // F. Mobile verification gating (legacy MSG91 /api/otp routes removed + unverified booking/availability blocked)
    const legacyWidgetRes = await fetch('http://localhost:5000/api/otp/widget-config', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(legacyWidgetRes.status, 404);

    const legacySendOtpRes = await fetch('http://localhost:5000/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'customer', phone: '9876543210' }),
    });
    assert.equal(legacySendOtpRes.status, 404);

    const unauthSbPhone = await fetch('http://localhost:5000/api/auth/verify-supabase-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: 'bad_token', phone: '9876543210' }),
    });
    assert.equal(unauthSbPhone.status, 401);

    const badTokenSbPhone = await fetch('http://localhost:5000/api/auth/verify-supabase-phone', {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: 'bad_token', phone: '9876543210' }),
    });
    assert.equal(badTokenSbPhone.status, 401);

    const unverifiedBookingRes = await fetch('http://localhost:5000/api/bookings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_slug: 'ac',
        problem_description: 'AC not cooling',
        address_text: '10 Anna Nagar, Chennai',
      }),
    });
    assert.equal(unverifiedBookingRes.status, 403);
    const unverifiedBookingBody = await unverifiedBookingRes.json();
    assert.equal(unverifiedBookingBody.code, 'MOBILE_VERIFICATION_REQUIRED');

    const unverifiedWorkerAvailRes = await fetch('http://localhost:5000/api/workers/availability', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${unappWorkerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_available: true }),
    });
    assert.equal(unverifiedWorkerAvailRes.status, 403);
    const unverifiedWorkerAvailBody = await unverifiedWorkerAvailRes.json();
    assert.equal(unverifiedWorkerAvailBody.code, 'MOBILE_VERIFICATION_REQUIRED');

    // Mark customer verified, create booking, then change phone -> verification resets to 0
    await query('UPDATE customers SET mobile_verified = 1, mobile_verified_at = NOW() WHERE id = ?', [custId]);
    const verifiedBookingRes = await fetch('http://localhost:5000/api/bookings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_slug: 'ac',
        problem_description: 'AC service check',
        address_text: '10 Anna Nagar, Chennai',
      }),
    });
    assert.equal(verifiedBookingRes.status, 201);
    const createdBk = await verifiedBookingRes.json();
    await query('DELETE FROM bookings WHERE id = ?', [createdBk.booking.id]);

    const newPhone = `97${String(crypto.randomInt(10000000, 99999999))}`;
    const phoneChangeRes = await fetch('http://localhost:5000/api/customers/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'Sec Cust 1', phone: newPhone }),
    });
    assert.equal(phoneChangeRes.status, 409);
    const phoneChangeBody = await phoneChangeRes.json();
    assert.equal(phoneChangeBody.code, 'VERIFIED_PHONE_LOCKED');

    // Unrelated profile fields still update cleanly when phone is unchanged
    const nameOnlyRes = await fetch('http://localhost:5000/api/customers/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'Sec Cust Updated' }),
    });
    assert.equal(nameOnlyRes.status, 200);
    const nameOnlyBody = await nameOnlyRes.json();
    assert.equal(Boolean(nameOnlyBody.customer.mobile_verified), true);

    // G. /api/auth/providers describes the active OTP provider (environment-independent),
    //    never exposes secrets and no longer advertises the archived MSG91 widget
    const providersRes = await fetch('http://localhost:5000/api/auth/providers');
    assert.equal(providersRes.status, 200);
    const providersBody = await providersRes.json();
    assert.ok(
      ['fast2sms', 'dev', 'supabase', 'none'].includes(providersBody.phone_otp_provider)
    );
    assert.equal(providersBody.phone_otp_enabled, providersBody.phone_otp_provider !== 'none');
    assert.ok(providersBody.otp_length >= 4 && providersBody.otp_length <= 8);
    assert.equal('msg91_widget' in providersBody, false);
    assert.equal(typeof providersBody.phone_email?.enabled, 'boolean');
    assert.equal(JSON.stringify(providersBody).includes(env.jwtSecret), false);

    // H. /api/auth/verify-phone requires authentication & rejects untrusted SSRF URLs
    const unauthPe = await fetch('http://localhost:5000/api/auth/verify-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_json_url: 'https://user.phone.email/user_abc.json' }),
    });
    assert.equal(unauthPe.status, 401);

    const ssrfPe = await fetch('http://localhost:5000/api/auth/verify-phone', {
      method: 'POST',
      headers: { Authorization: `Bearer ${custToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_json_url: 'http://127.0.0.1:3306/evil.json' }),
    });
    assert.equal(ssrfPe.status, 400);

    // I. /api/auth/register-verified rejects spoofed client flags & unverified tokens
    const spoofReg = await fetch('http://localhost:5000/api/auth/register-verified', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        access_token: 'spoofed_unverified_token',
        role: 'customer',
        full_name: 'Bypass Attempt',
        email: `bypass_${uniq}@gmail.com`,
        password: 'password123',
        mobile_verified: true,
        phone_verified: true,
      }),
    });
    assert.equal(spoofReg.status, 401);
  } finally {
    if (bookingId) await query('DELETE FROM bookings WHERE id = ?', [bookingId]).catch(() => undefined);
    if (docId) await query('DELETE FROM worker_documents WHERE id = ?', [docId]).catch(() => undefined);
    if (unapprovedWorkerId) await query('DELETE FROM workers WHERE id = ?', [unapprovedWorkerId]).catch(() => undefined);
    if (approvedWorkerId) await query('DELETE FROM workers WHERE id = ?', [approvedWorkerId]).catch(() => undefined);
    if (custId) await query('DELETE FROM customers WHERE id = ?', [custId]).catch(() => undefined);
    if (otherCustId) await query('DELETE FROM customers WHERE id = ?', [otherCustId]).catch(() => undefined);
    if (fs.existsSync(dummyDocPath)) fs.unlinkSync(dummyDocPath);
  }
});

// 6. Phone.Email SSRF Validation, Parsing, Replay Protection & Persistence Tests
test('Phone.Email validates host/SSRF, parses JSON, prevents replay, and updates MySQL row', async () => {
  assert.throws(() => validatePhoneEmailUrl('http://user.phone.email/abc.json'), /HTTPS/);
  assert.throws(() => validatePhoneEmailUrl('https://169.254.169.254/latest/meta-data'), /Untrusted/);
  assert.throws(() => validatePhoneEmailUrl('https://user.phone.email.evil.com/a.json'), /Untrusted/);
  assert.throws(() => validatePhoneEmailUrl('https://u:p@user.phone.email/a.json'), /credentials/);
  assert.equal(
    validatePhoneEmailUrl('https://user.phone.email/user_12345.json'),
    'https://user.phone.email/user_12345.json'
  );

  // Reject redirect
  await assert.rejects(
    () =>
      fetchPhoneEmailProfile('https://user.phone.email/user_1.json', async () => ({
        status: 302,
        ok: false,
      })),
    (err) => err.code === 'UNTRUSTED_REDIRECT'
  );

  // Reject invalid phone payload
  await assert.rejects(
    () =>
      fetchPhoneEmailProfile('https://user.phone.email/user_2.json', async () => ({
        status: 200,
        ok: true,
        headers: new Map(),
        text: async () =>
          JSON.stringify({ user_country_code: '+91', user_phone_number: '12345' }),
      })),
    (err) => err.code === 'INVALID_VERIFIED_PHONE'
  );

  // Valid customer & worker persistence + replay rejection
  const seenUrls = new Set();
  const mockFetch = async () => ({
    status: 200,
    ok: true,
    headers: new Map(),
    text: async () =>
      JSON.stringify({
        user_country_code: '91',
        user_phone_number: '9876543210',
        user_first_name: 'Ravi',
        user_last_name: 'Kumar',
      }),
  });

  let workerUpdated = false;
  const result = await verifyPhoneEmailAndPersist({
    role: 'worker',
    userId: 12,
    userJsonUrl: 'https://user.phone.email/user_valid_99.json',
    fetchFn: mockFetch,
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('FROM verified_phone_email_urls')) {
            return [seenUrls.has(params[0]) ? [{ id: 1 }] : []];
          }
          if (sql.includes('FROM workers WHERE id = ?')) {
            return [[
              workerUpdated
                ? { id: 12, phone_country_code: '+91', phone: '9876543210', mobile_verified: 1 }
                : { id: 12, is_active: 1, full_name: 'Ravi' },
            ]];
          }
          if (sql.includes('FROM workers WHERE phone = ?')) {
            return [[]];
          }
          if (sql.includes('INSERT INTO verified_phone_email_urls')) {
            seenUrls.add(params[0]);
            return [{ insertId: 1 }];
          }
          if (sql.includes('UPDATE workers')) {
            workerUpdated = true;
            return [{ affectedRows: 1 }];
          }
          return [[]];
        },
      }),
  });
  assert.equal(result.country_code, '+91');
  assert.equal(result.phone, '9876543210');
  assert.equal(result.user.mobile_verified, 1);

  // Replay attempt blocked
  await assert.rejects(
    () =>
      verifyPhoneEmailAndPersist({
        role: 'worker',
        userId: 12,
        userJsonUrl: 'https://user.phone.email/user_valid_99.json',
        fetchFn: mockFetch,
        withTransactionFn: async (fn) =>
          fn({
            async execute(sql, params) {
              if (sql.includes('FROM verified_phone_email_urls')) {
                return [seenUrls.has(params[0]) ? [{ id: 1 }] : []];
              }
              return [[]];
            },
          }),
      }),
    (err) => err.status === 409 && err.code === 'VERIFICATION_REPLAY'
  );

  // Verified duplicate phone on another customer is rejected, while unverified copy is released
  await assert.rejects(
    () =>
      verifyPhoneEmailAndPersist({
        role: 'customer',
        userId: 21,
        userJsonUrl: 'https://user.phone.email/user_dup_verified.json',
        fetchFn: mockFetch,
        withTransactionFn: async (fn) =>
          fn({
            async execute(sql) {
              if (sql.includes('FROM verified_phone_email_urls')) return [[]];
              if (sql.includes('FROM customers WHERE id = ?')) {
                return [[{ id: 21, is_active: 1, full_name: 'Cust 21' }]];
              }
              if (sql.includes('FROM customers WHERE phone = ?')) {
                return [[{ id: 99, mobile_verified: 1 }]];
              }
              return [[]];
            },
          }),
      }),
    (err) => err.status === 409 && err.code === 'PHONE_ALREADY_IN_USE'
  );

  let releasedSquatterId = null;
  let updatedCustomerName = null;
  const custPersist = await verifyPhoneEmailAndPersist({
    role: 'customer',
    userId: 22,
    userJsonUrl: 'https://user.phone.email/user_claim_unverified.json',
    fullName: 'Verified Customer',
    fetchFn: mockFetch,
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('FROM verified_phone_email_urls')) return [[]];
          if (sql.includes('FROM customers WHERE id = ? LIMIT 1 FOR UPDATE')) {
            return [[{ id: 22, is_active: 1, full_name: 'Old Name' }]];
          }
          if (sql.includes('FROM customers WHERE phone = ?')) {
            return [[{ id: 88, mobile_verified: 0 }]];
          }
          if (sql.includes('SET phone = NULL, mobile_verified = 0')) {
            releasedSquatterId = params[0];
            return [{ affectedRows: 1 }];
          }
          if (sql.includes('UPDATE customers')) {
            updatedCustomerName = params[2];
            return [{ affectedRows: 1 }];
          }
          if (sql.includes('FROM customers WHERE id = ? LIMIT 1')) {
            return [[{ id: 22, full_name: updatedCustomerName, phone: '9876543210', phone_country_code: '+91', mobile_verified: 1 }]];
          }
          return [{ insertId: 1 }];
        },
      }),
  });
  assert.equal(releasedSquatterId, 88);
  assert.equal(custPersist.user.full_name, 'Verified Customer');
  assert.equal(custPersist.user.mobile_verified, 1);
});

// 11. Phone.Email Passwordless Login & Arrival PIN Privacy/Validation Tests
test('loginOrRegisterWithPhoneEmail registers new user and logs in existing user without replay', async () => {
  const seenUrls = new Set();
  const usersByPhone = new Map();
  let nextId = 40;

  const makeMockFetch = (phone, firstName) => async () => ({
    status: 200,
    ok: true,
    headers: new Map(),
    text: async () =>
      JSON.stringify({
        user_country_code: '91',
        user_phone_number: phone,
        user_first_name: firstName,
        user_last_name: '',
      }),
  });

  const txRunner = async (fn) =>
    fn({
      async execute(sql, params) {
        if (sql.includes('FROM verified_phone_email_urls')) {
          return [seenUrls.has(params[0]) ? [{ id: 1 }] : []];
        }
        if (sql.includes('FROM customers WHERE phone = ?')) {
          const existing = usersByPhone.get(params[0]);
          return [existing ? [existing] : []];
        }
        if (sql.includes('INSERT INTO customers')) {
          const id = ++nextId;
          const created = {
            id,
            full_name: params[0],
            phone: params[1],
            phone_country_code: params[2],
            mobile_verified: 1,
            is_active: 1,
          };
          usersByPhone.set(params[1], created);
          return [{ insertId: id }];
        }
        if (sql.includes('UPDATE customers')) {
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('INSERT INTO verified_phone_email_urls')) {
          seenUrls.add(params[0]);
          return [{ insertId: 1 }];
        }
        if (sql.includes('FROM customers WHERE id = ?')) {
          for (const row of usersByPhone.values()) {
            if (row.id === params[0]) return [[row]];
          }
          return [[]];
        }
        return [[]];
      },
    });

  const regRes = await loginOrRegisterWithPhoneEmail({
    role: 'customer',
    userJsonUrl: 'https://user.phone.email/login_1.json',
    fetchFn: makeMockFetch('9876543211', 'Anita'),
    withTransactionFn: txRunner,
  });
  assert.equal(regRes.isNewUser, true);
  assert.equal(regRes.user.phone, '9876543211');
  assert.equal(regRes.user.mobile_verified, 1);

  const loginRes = await loginOrRegisterWithPhoneEmail({
    role: 'customer',
    userJsonUrl: 'https://user.phone.email/login_2.json',
    fetchFn: makeMockFetch('9876543211', 'Anita'),
    withTransactionFn: txRunner,
  });
  assert.equal(loginRes.isNewUser, false);
  assert.equal(loginRes.user.id, regRes.user.id);

  await assert.rejects(
    () =>
      loginOrRegisterWithPhoneEmail({
        role: 'customer',
        userJsonUrl: 'https://user.phone.email/login_2.json',
        fetchFn: makeMockFetch('9876543211', 'Anita'),
        withTransactionFn: txRunner,
      }),
    (err) => err.status === 409 && err.code === 'VERIFICATION_REPLAY'
  );

  // Worker signup via Phone.Email stores cityArea, primaryServiceSlug & syncs worker_services
  let workerInsertedParams = null;
  let workerServiceSynced = false;
  const workerReg = await loginOrRegisterWithPhoneEmail({
    role: 'worker',
    userJsonUrl: 'https://user.phone.email/worker_1.json',
    fullName: 'Suresh Electrician',
    cityArea: 'Velachery, Chennai',
    primaryServiceSlug: 'elec',
    fetchFn: makeMockFetch('9876543212', 'Suresh'),
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('FROM verified_phone_email_urls')) return [[]];
          if (sql.includes('FROM workers WHERE phone = ?')) return [[]];
          if (sql.includes('INSERT INTO workers')) {
            workerInsertedParams = params;
            return [{ insertId: 91 }];
          }
          if (sql.includes('INSERT IGNORE INTO worker_services')) {
            workerServiceSynced = params[0] === 91 && params[1] === 'elec';
            return [{ affectedRows: 1 }];
          }
          if (sql.includes('FROM workers WHERE id = ?')) {
            return [[{ id: 91, full_name: 'Suresh Electrician', phone: '9876543212', phone_country_code: '+91', mobile_verified: 1, primary_service_slug: 'elec', city_area: 'Velachery, Chennai' }]];
          }
          return [{ insertId: 1 }];
        },
      }),
  });
  assert.equal(workerReg.isNewUser, true);
  assert.equal(workerInsertedParams[4], 'elec');
  assert.equal(workerServiceSynced, true);
});

test('registerWithPhoneEmail creates email/password customer & worker accounts only after verified Phone.Email mobile OTP', async () => {
  const seenUrls = new Set();
  const mockFetch = (phone) => async () => ({
    status: 200,
    ok: true,
    headers: new Map(),
    text: async () =>
      JSON.stringify({
        user_country_code: '91',
        user_phone_number: phone,
        user_first_name: 'Email',
        user_last_name: 'Signup',
      }),
  });

  // Duplicate email rejected before creating row
  await assert.rejects(
    () =>
      registerWithPhoneEmail({
        role: 'customer',
        userJsonUrl: 'https://user.phone.email/reg_dup_email.json',
        fullName: 'Test User',
        email: 'taken@example.com',
        password: 'password123',
        fetchFn: mockFetch('9876543213'),
        withTransactionFn: async (fn) =>
          fn({
            async execute(sql) {
              if (sql.includes('FROM verified_phone_email_urls')) return [[]];
              if (sql.includes('FROM customers WHERE email = ?')) return [[{ id: 10 }]];
              return [[]];
            },
          }),
      }),
    (err) => err.status === 409 && err.code === 'EMAIL_ALREADY_IN_USE'
  );

  // Successful customer creation hashes password and marks mobile_verified = 1
  let savedParams = null;
  const createdCust = await registerWithPhoneEmail({
    role: 'customer',
    userJsonUrl: 'https://user.phone.email/reg_ok_cust.json',
    fullName: 'Priya Nair',
    email: 'priya@example.com',
    password: 'strongpassword',
    fetchFn: mockFetch('9876543214'),
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('FROM verified_phone_email_urls')) {
            return [seenUrls.has(params[0]) ? [{ id: 1 }] : []];
          }
          if (sql.includes('FROM customers WHERE email = ?')) return [[]];
          if (sql.includes('FROM customers WHERE phone = ?')) return [[]];
          if (sql.includes('INSERT INTO customers')) {
            savedParams = params;
            return [{ insertId: 55 }];
          }
          if (sql.includes('INSERT INTO verified_phone_email_urls')) {
            seenUrls.add(params[0]);
            return [{ insertId: 1 }];
          }
          if (sql.includes('FROM customers WHERE id = ?')) {
            return [[{
              id: 55,
              email: savedParams[0],
              password_hash: savedParams[1],
              full_name: savedParams[2],
              phone: savedParams[3],
              phone_country_code: savedParams[4],
              mobile_verified: 1,
            }]];
          }
          return [[]];
        },
      }),
  });
  assert.equal(createdCust.user.id, 55);
  assert.equal(createdCust.user.email, 'priya@example.com');
  assert.equal(createdCust.user.phone, '9876543214');
  assert.equal(createdCust.user.mobile_verified, 1);
  assert.equal('password_hash' in createdCust.user, false);
  assert.notEqual(savedParams[1], 'strongpassword');

  // Replaying same URL is rejected
  await assert.rejects(
    () =>
      registerWithPhoneEmail({
        role: 'customer',
        userJsonUrl: 'https://user.phone.email/reg_ok_cust.json',
        fullName: 'Replay',
        email: 'replay@example.com',
        password: 'strongpassword',
        fetchFn: mockFetch('9876543214'),
        withTransactionFn: async (fn) =>
          fn({
            async execute(sql, params) {
              if (sql.includes('FROM verified_phone_email_urls')) {
                return [seenUrls.has(params[0]) ? [{ id: 1 }] : []];
              }
              return [[]];
            },
          }),
      }),
    (err) => err.status === 409 && err.code === 'VERIFICATION_REPLAY'
  );
});

test('Booking arrival PIN is hidden from workers and strictly validated when starting work', () => {
  const sample = { id: 101, status: 'ACCEPTED', arrival_code: '4829' };
  assert.equal(sanitizeBookingForViewer(sample, 'worker').arrival_code, null);
  assert.equal(sanitizeBookingForViewer(sample, 'customer').arrival_code, '4829');
  assert.equal(sanitizeBookingForViewer(sample, 'admin').arrival_code, '4829');

  assert.throws(
    () => assertValidArrivalCode('4829', ''),
    (err) => err.status === 400 && err.code === 'ARRIVAL_CODE_REQUIRED'
  );
  assert.throws(
    () => assertValidArrivalCode('4829', '1234'),
    (err) => err.status === 400 && err.code === 'ARRIVAL_CODE_MISMATCH'
  );
  assert.doesNotThrow(() => assertValidArrivalCode('4829', '4829'));
});

test('registerVerifiedAccountWithSupabasePhone requires confirmed phone OTP and preserves worker pending/offline defaults', async () => {
  await assert.rejects(
    () =>
      registerVerifiedAccountWithSupabasePhone({
        accessToken: 'tok_unconfirmed',
        role: 'customer',
        fullName: 'Unverified Customer',
        email: 'unverified_cust@gmail.com',
        password: 'password123',
        verifyTokenFn: async () => ({
          id: 'sb-unconfirmed-1',
          phone: '+919876543210',
          phone_confirmed_at: null,
        }),
      }),
    (err) => err.status === 403 && err.code === 'PHONE_NOT_CONFIRMED'
  );

  let insertedWorker = null;
  const workerRow = await registerVerifiedAccountWithSupabasePhone({
    accessToken: 'tok_verified_worker',
    role: 'worker',
    fullName: 'Verified Worker',
    email: 'verified_worker@gmail.com',
    password: 'password123',
    cityArea: 'Anna Nagar, Chennai',
    primaryServiceSlug: 'ac',
    verifyTokenFn: async (_tok, opts) => {
      assert.equal(opts.requireFreshUser, true);
      return {
        id: 'sb-worker-verified-1',
        phone: '+919876543219',
        phone_confirmed_at: '2026-12-11T08:00:00Z',
      };
    },
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('SELECT id FROM workers WHERE')) {
            return [[]];
          }
          if (sql.includes('INSERT INTO workers')) {
            insertedWorker = {
              id: 88,
              supabase_uid: params[0],
              email: params[1],
              full_name: params[3],
              phone: params[4],
              phone_country_code: '+91',
              mobile_verified: 1,
              city_area: params[5],
              primary_service_slug: params[6],
              verification_status: 'PENDING',
              is_available: 0,
            };
            return [{ insertId: 88 }];
          }
          if (sql.includes('SELECT * FROM workers WHERE id = ?')) {
            return [[insertedWorker]];
          }
          return [[]];
        },
      }),
  });

  assert.equal(workerRow.id, 88);
  assert.equal(workerRow.phone, '9876543219');
  assert.equal(workerRow.mobile_verified, 1);
  assert.equal(workerRow.verification_status, 'PENDING');
  assert.equal(workerRow.is_available, 0);
  assert.equal('password_hash' in workerRow, false);
});

test.after(async () => {
  await pool.end();
});
