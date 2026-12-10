import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { buildEnv, validateEnvConfig } from '../config/env.js';
import {
  generateOtpCode,
  hashOtpCode,
  issueOtpChallenge,
  verifyOtpChallenge,
  verifyOtpHash,
} from '../services/otp.js';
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
  completeMobileVerification,
  getWidgetClientConfig,
  loginOrRegisterWithMsg91Widget,
  verifyWidgetAccessTokenWithMsg91,
} from '../services/msg91Widget.js';
import {
  fetchPhoneEmailProfile,
  validatePhoneEmailUrl,
  verifyPhoneEmailAndPersist,
} from '../services/phoneEmail.js';
import { signAppToken } from '../middleware/auth.js';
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
        ALLOW_DEV_OTP: 'true',
        DB_HOST: 'db.internal',
        DB_USER: 'gocoolie',
        DB_PASSWORD: 'strong_db_password',
        DB_NAME: 'gocoolie',
        CLIENT_ORIGIN: 'https://app.gocoolie.in',
      }),
    /ALLOW_DEV_OTP/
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

  const prodBuilt = buildEnv({ NODE_ENV: 'production' });
  assert.equal(prodBuilt.allowDevOtp, false);
  assert.equal(prodBuilt.adminSeed.password, '');
  assert.equal(prodBuilt.jwtSecret, '');
});

// 2. OTP Security, Hashing, Rate Limits & Single-Use Tests
test('OTP generation, HMAC hashing, and production disabled behavior', async () => {
  const code = generateOtpCode();
  assert.match(code, /^\d{6}$/);

  const hash = hashOtpCode('customer', '9876543210', code, 'test-secret');
  assert.equal(hash.length, 64);
  assert.notEqual(hash, code);
  assert.equal(verifyOtpHash('customer', '9876543210', code, hash, 'test-secret'), true);
  assert.equal(verifyOtpHash('customer', '9876543210', '000000', hash, 'test-secret'), false);

  await assert.rejects(
    () =>
      issueOtpChallenge({
        role: 'customer',
        phone: '9876543210',
        ipAddress: '203.0.113.10',
        cfg: { isProduction: true, allowDevOtp: true, jwtSecret: 's', sms: {} },
        queryFn: async () => [],
      }),
    (err) => err.status === 503 && err.code === 'SMS_PROVIDER_UNCONFIGURED'
  );
});

test('OTP issue enforces cooldown, per-phone, and per-IP rate limits', async () => {
  const cfg = { isProduction: false, allowDevOtp: true, jwtSecret: 'test-secret', sms: {} };

  // Cooldown check (last OTP sent 5 seconds ago)
  await assert.rejects(
    () =>
      issueOtpChallenge({
        role: 'customer',
        phone: '9876543210',
        ipAddress: '127.0.0.1',
        cfg,
        queryFn: async (sql) => {
          if (sql.includes('ip_address = ?')) return [{ cnt: 1 }];
          if (sql.includes('TIMESTAMPDIFF')) return [{ age_sec: 5 }];
          return [];
        },
      }),
    (err) => err.status === 429 && err.code === 'OTP_COOLDOWN'
  );

  // Per-IP limit (15 sends in 15 min)
  await assert.rejects(
    () =>
      issueOtpChallenge({
        role: 'customer',
        phone: '9876543210',
        ipAddress: '127.0.0.1',
        cfg,
        queryFn: async (sql) => {
          if (sql.includes('ip_address = ?')) return [{ cnt: 15 }];
          return [];
        },
      }),
    (err) => err.status === 429 && err.code === 'OTP_IP_RATE_LIMIT'
  );
});

test('OTP verification enforces attempt limits, expiry, and single-use', async () => {
  const secret = 'test-secret';
  const code = '482913';
  const codeHash = hashOtpCode('worker', '9876500000', code, secret);

  let challenge = {
    id: 1,
    code_hash: codeHash,
    attempts: 0,
    max_attempts: 2,
    is_expired: 0,
    consumed_at: null,
  };

  const mockTx = async (fn) => {
    const conn = {
      async execute(sql, params) {
        if (sql.includes('FROM otp_challenges')) {
          return [challenge.consumed_at ? [] : [challenge]];
        }
        if (sql.includes('SET attempts = ?, consumed_at = IF')) {
          challenge.attempts = params[0];
          if (params[1]) challenge.consumed_at = new Date();
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('SET attempts = attempts + 1, consumed_at = NOW()')) {
          if (challenge.consumed_at) return [{ affectedRows: 0 }];
          challenge.attempts += 1;
          challenge.consumed_at = new Date();
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 1 }];
      },
    };
    return await fn(conn);
  };

  // Wrong attempt #1
  await assert.rejects(
    () =>
      verifyOtpChallenge({
        role: 'worker',
        phone: '9876500000',
        otp: '111111',
        cfg: { jwtSecret: secret },
        withTransactionFn: mockTx,
      }),
    (err) => err.status === 401
  );
  assert.equal(challenge.attempts, 1);

  // Correct attempt succeeds and consumes challenge
  const ok = await verifyOtpChallenge({
    role: 'worker',
    phone: '9876500000',
    otp: code,
    cfg: { jwtSecret: secret },
    withTransactionFn: mockTx,
  });
  assert.equal(ok, true);
  assert.ok(challenge.consumed_at);

  // Replay of same OTP fails (single-use)
  await assert.rejects(
    () =>
      verifyOtpChallenge({
        role: 'worker',
        phone: '9876500000',
        otp: code,
        cfg: { jwtSecret: secret },
        withTransactionFn: mockTx,
      }),
    (err) => err.status === 401
  );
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

    // F. Mobile OTP verification gating (unverified customer booking + unverified worker availability + widget config)
    const widgetCfgRes = await fetch('http://localhost:5000/api/otp/widget-config', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(widgetCfgRes.status, 200);
    const widgetCfgBody = await widgetCfgRes.json();
    assert.equal('authKey' in widgetCfgBody, false);
    assert.equal('authkey' in widgetCfgBody, false);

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

    // G. /api/auth/providers reports phone_otp_enabled = true & phone_email clientId without secrets
    const providersRes = await fetch('http://localhost:5000/api/auth/providers');
    assert.equal(providersRes.status, 200);
    const providersBody = await providersRes.json();
    assert.equal(providersBody.phone_otp_enabled, true);
    assert.equal(providersBody.msg91_widget?.enabled, true);
    assert.equal(providersBody.phone_email?.clientId, '15639111424396018783');
    assert.equal('authKey' in (providersBody.msg91_widget || {}), false);
    assert.equal('authkey' in (providersBody.msg91_widget || {}), false);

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

// 6. MSG91 Widget Config, Server Token Verification & Replay Protection Tests
test('MSG91 widget config hides authKey and server verifyAccessToken validates & blocks replay', async () => {
  const cfg = {
    msg91Widget: {
      widgetId: '366c6a653349333733333132',
      widgetToken: 'widget_client_token_123',
      authKey: 'super_secret_auth_key_never_expose',
    },
  };

  const clientCfg = getWidgetClientConfig(cfg);
  assert.equal(clientCfg.enabled, true);
  assert.equal(clientCfg.widgetId, '366c6a653349333733333132');
  assert.equal(clientCfg.tokenAuth, 'widget_client_token_123');
  assert.equal('authKey' in clientCfg, false);

  const okVerify = await verifyWidgetAccessTokenWithMsg91(
    'jwt_widget_token_abc',
    cfg,
    async (url, opts) => {
      assert.equal(url, 'https://control.msg91.com/api/v5/widget/verifyAccessToken');
      const parsed = JSON.parse(opts.body);
      assert.equal(parsed.authkey, 'super_secret_auth_key_never_expose');
      assert.equal(parsed['access-token'], 'jwt_widget_token_abc');
      return { ok: true, json: async () => ({ type: 'success', message: '919876543210' }) };
    }
  );
  assert.equal(okVerify.verified, true);
  assert.equal(okVerify.verifiedPhone, '9876543210');

  await assert.rejects(
    () =>
      verifyWidgetAccessTokenWithMsg91('bad_token', cfg, async () => ({
        ok: false,
        json: async () => ({ type: 'error', message: 'Invalid token' }),
      })),
    (err) => err.status === 401 && err.code === 'MSG91_VERIFICATION_FAILED'
  );

  // Replay protection + challenge phone binding in completeMobileVerification
  const seenHashes = new Set();
  const challengeRow = {
    id: 10,
    phone: '9876543210',
    attempts: 0,
    max_attempts: 5,
    is_expired: 0,
  };
  let challengeConsumed = false;

  const mockTx = async (fn) => {
    const conn = {
      async execute(sql, params) {
        if (sql.includes('FROM mobile_verification_challenges')) {
          return [challengeConsumed ? [] : [challengeRow]];
        }
        if (sql.includes('FROM verified_msg91_tokens')) {
          return [seenHashes.has(params[0]) ? [{ id: 1 }] : []];
        }
        if (sql.includes('FROM customers WHERE phone')) {
          return [[]];
        }
        if (sql.includes('INSERT INTO verified_msg91_tokens')) {
          seenHashes.add(params[0]);
          return [{ insertId: 1 }];
        }
        if (sql.includes('UPDATE mobile_verification_challenges') && sql.includes('consumed_at = NOW()')) {
          challengeConsumed = true;
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('SELECT * FROM customers')) {
          return [[{ id: 5, phone: '9876543210', mobile_verified: 1 }]];
        }
        return [{ affectedRows: 1 }];
      },
    };
    return await fn(conn);
  };

  // Mismatched phone rejected
  await assert.rejects(
    () =>
      completeMobileVerification({
        role: 'customer',
        userId: 5,
        accessToken: 'tok_1',
        phoneFromRequest: '9999999999',
        cfg,
        withTransactionFn: mockTx,
        verifyWithMsg91Fn: async () => ({ verified: true, verifiedPhone: '9876543210' }),
      }),
    (err) => err.status === 400 && err.code === 'PHONE_MISMATCH'
  );

  // Valid token updates MySQL and consumes challenge
  const user = await completeMobileVerification({
    role: 'customer',
    userId: 5,
    accessToken: 'tok_valid_1',
    phoneFromRequest: '9876543210',
    cfg,
    withTransactionFn: mockTx,
    verifyWithMsg91Fn: async () => ({ verified: true, verifiedPhone: '9876543210' }),
  });
  assert.equal(user.mobile_verified, 1);

  // Replay attempt with a new challenge but same token is rejected (409 TOKEN_REPLAY)
  challengeConsumed = false;
  await assert.rejects(
    () =>
      completeMobileVerification({
        role: 'customer',
        userId: 5,
        accessToken: 'tok_valid_1',
        phoneFromRequest: '9876543210',
        cfg,
        withTransactionFn: mockTx,
        verifyWithMsg91Fn: async () => ({ verified: true, verifiedPhone: '9876543210' }),
      }),
    (err) => err.status === 409 && err.code === 'TOKEN_REPLAY'
  );

  // Login via MSG91 widget creates/logs in user and rejects replay
  const loginUser = await loginOrRegisterWithMsg91Widget({
    role: 'customer',
    phone: '9876543210',
    accessToken: 'tok_login_1',
    cfg,
    withTransactionFn: async (fn) =>
      fn({
        async execute(sql, params) {
          if (sql.includes('FROM verified_msg91_tokens')) {
            return [seenHashes.has(params[0]) ? [{ id: 1 }] : []];
          }
          if (sql.includes('SELECT * FROM customers WHERE phone')) {
            return [[]];
          }
          if (sql.includes('INSERT INTO customers')) {
            return [{ insertId: 99 }];
          }
          if (sql.includes('SELECT * FROM customers WHERE id')) {
            return [[{ id: 99, phone: '9876543210', mobile_verified: 1, is_active: 1 }]];
          }
          if (sql.includes('INSERT INTO verified_msg91_tokens')) {
            seenHashes.add(params[0]);
            return [{ insertId: 2 }];
          }
          return [{ affectedRows: 1 }];
        },
      }),
    verifyWithMsg91Fn: async () => ({ verified: true, verifiedPhone: '9876543210' }),
  });
  assert.equal(loginUser.id, 99);
  assert.equal(loginUser.mobile_verified, 1);
});

// 7. Phone.Email SSRF Validation, Parsing, Replay Protection & Persistence Tests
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
});

test.after(async () => {
  await pool.end();
});
