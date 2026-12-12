import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';

import { buildEnv, resolveOtpProvider, validateEnvConfig } from '../config/env.js';
import {
  checkTwilioVerification,
  generateOtpCode,
  getOtpPublicConfig,
  hashOtpCode,
  issueOtpChallenge,
  sendFast2SmsOtp,
  startTwilioVerification,
  verifyOtpChallenge,
} from '../services/otp.js';
import { query, pool } from '../config/db.js';

const API = 'http://localhost:5000/api';
const PROD_BASE = {
  NODE_ENV: 'production',
  JWT_SECRET: '9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e',
  DB_HOST: 'db.internal',
  DB_USER: 'gocoolie',
  DB_PASSWORD: 'strong_db_password',
  DB_NAME: 'gocoolie',
  CLIENT_ORIGIN: 'https://app.gocoolie.in',
};

function testCfg(overrides = {}) {
  const base = buildEnv({ NODE_ENV: 'development', JWT_SECRET: 'unit_test_secret_0123456789abcdef' });
  return {
    ...base,
    otp: { ...base.otp, provider: 'dev', ...overrides.otp },
    twilio: { accountSid: 'ACtest', authToken: 'tok', verifyServiceSid: 'VAtest', ...overrides.twilio },
    fast2sms: { apiKey: 'f2s_key', ...overrides.fast2sms },
  };
}

function randomPhone() {
  return `9${String(crypto.randomInt(100000000, 999999999))}`;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

test('OTP provider resolution: explicit wins, then Twilio, Fast2SMS, dev (non-prod), Supabase, none', () => {
  assert.equal(resolveOtpProvider({ OTP_PROVIDER: 'fast2sms', FAST2SMS_API_KEY: 'k' }), 'fast2sms');
  assert.equal(resolveOtpProvider({ OTP_PROVIDER: 'console' }), 'dev');
  assert.equal(
    resolveOtpProvider({
      TWILIO_ACCOUNT_SID: 'AC1',
      TWILIO_AUTH_TOKEN: 't',
      TWILIO_VERIFY_SERVICE_SID: 'VA1',
      FAST2SMS_API_KEY: 'k',
      ALLOW_DEV_OTP: 'true',
    }),
    'twilio_verify'
  );
  assert.equal(resolveOtpProvider({ FAST2SMS_API_KEY: 'k', ALLOW_DEV_OTP: 'true' }), 'fast2sms');
  assert.equal(
    resolveOtpProvider({ ALLOW_DEV_OTP: 'true', SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_ANON_KEY: 'x' }),
    'dev'
  );
  assert.equal(
    resolveOtpProvider({ NODE_ENV: 'production', ALLOW_DEV_OTP: 'true' }),
    'none',
    'dev OTP must never be auto-selected in production'
  );
  assert.equal(
    resolveOtpProvider({ SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_ANON_KEY: 'x' }),
    'supabase'
  );
  // .env.example placeholders do not count as configured
  assert.equal(
    resolveOtpProvider({
      SUPABASE_URL: 'https://your-project-ref.supabase.co',
      SUPABASE_ANON_KEY: 'your-supabase-anon-key',
    }),
    'none'
  );
  assert.equal(buildEnv({ SUPABASE_URL: 'https://your-project-ref.supabase.co' }).supabase.url, '');
});

test('validateEnvConfig guards OTP settings and the example JWT secret', () => {
  assert.throws(() => validateEnvConfig({ ...PROD_BASE, ALLOW_DEV_OTP: 'true' }), /ALLOW_DEV_OTP/);
  assert.throws(() => validateEnvConfig({ ...PROD_BASE, OTP_PROVIDER: 'dev' }), /forbidden in production/);
  assert.throws(() => validateEnvConfig({ OTP_PROVIDER: 'twilio_verify' }), /TWILIO_ACCOUNT_SID/);
  assert.throws(() => validateEnvConfig({ OTP_PROVIDER: 'fast2sms' }), /FAST2SMS_API_KEY/);
  assert.throws(() => validateEnvConfig({ OTP_PROVIDER: 'carrier_pigeon' }), /OTP_PROVIDER must be one of/);
  assert.throws(() => validateEnvConfig({ OTP_LENGTH: '12' }), /OTP_LENGTH/);
  assert.throws(
    () => validateEnvConfig({ ...PROD_BASE, JWT_SECRET: 'replace_with_at_least_32_char_random_secret' }),
    /JWT_SECRET/
  );
  assert.doesNotThrow(() => validateEnvConfig({ ...PROD_BASE, FAST2SMS_API_KEY: 'live_key' }));
  assert.doesNotThrow(() => validateEnvConfig({ NODE_ENV: 'development', ALLOW_DEV_OTP: 'true' }));

  const cfg = buildEnv({ OTP_LENGTH: '4', ALLOW_DEV_OTP: 'true' });
  assert.equal(cfg.otp.length, 4);
  assert.deepEqual(getOtpPublicConfig(cfg), {
    enabled: true,
    provider: 'dev',
    provider_label: 'Development mode (no SMS is sent)',
    handled_by: 'backend',
    otp_length: 4,
    resend_cooldown_seconds: 30,
    expires_in_seconds: 300,
    dev_mode: true,
  });
});

test('OTP codes are numeric, correct length, never start with 0, and hashes bind purpose & user', () => {
  for (let i = 0; i < 200; i += 1) {
    const code = generateOtpCode(6);
    assert.match(code, /^[1-9]\d{5}$/);
  }
  assert.match(generateOtpCode(4), /^[1-9]\d{3}$/);
  assert.match(generateOtpCode(8), /^[1-9]\d{7}$/);

  const base = { purpose: 'login', role: 'customer', phone: '9876543210', code: '123456' };
  const h = hashOtpCode(base, 's');
  assert.equal(h.length, 64);
  assert.notEqual(h, hashOtpCode({ ...base, purpose: 'reset_password' }, 's'));
  assert.notEqual(h, hashOtpCode({ ...base, role: 'worker' }, 's'));
  assert.notEqual(h, hashOtpCode({ ...base, userId: 7 }, 's'));
  assert.notEqual(h, hashOtpCode(base, 'other-secret'));
  assert.equal(h, hashOtpCode(base, 's'));
});

// ---------------------------------------------------------------------------
// SMS providers (mocked HTTP)
// ---------------------------------------------------------------------------

test('Fast2SMS sends the OTP route request and maps provider failures to 502', async () => {
  const cfg = testCfg();
  let captured;
  await sendFast2SmsOtp({
    phone: '9876543210',
    code: '482913',
    cfg,
    fetchFn: async (url, opts) => {
      captured = { url, opts };
      return new Response(JSON.stringify({ return: true, request_id: 'r1', message: ['SMS sent'] }), {
        status: 200,
      });
    },
  });
  assert.equal(captured.url, 'https://www.fast2sms.com/dev/bulkV2');
  assert.equal(captured.opts.method, 'POST');
  assert.equal(captured.opts.headers.authorization, 'f2s_key');
  assert.deepEqual(JSON.parse(captured.opts.body), {
    route: 'otp',
    variables_values: '482913',
    numbers: '9876543210',
  });

  await assert.rejects(
    () =>
      sendFast2SmsOtp({
        phone: '9876543210',
        code: '1',
        cfg,
        fetchFn: async () => new Response(JSON.stringify({ return: false, message: 'Invalid key' }), { status: 401 }),
      }),
    (err) => err.status === 502 && err.code === 'SMS_DELIVERY_FAILED'
  );
  await assert.rejects(
    () =>
      sendFast2SmsOtp({
        phone: '9876543210',
        code: '1',
        cfg,
        fetchFn: async () => {
          throw new Error('ECONNRESET');
        },
      }),
    (err) => err.status === 502 && err.code === 'SMS_PROVIDER_UNREACHABLE'
  );
});

test('Twilio Verify start/check use the Verify v2 API and map statuses', async () => {
  const cfg = testCfg();
  let captured;
  await startTwilioVerification({
    phone: '9876543210',
    cfg,
    fetchFn: async (url, opts) => {
      captured = { url, opts };
      return new Response(JSON.stringify({ sid: 'VE1', status: 'pending' }), { status: 201 });
    },
  });
  assert.equal(captured.url, 'https://verify.twilio.com/v2/Services/VAtest/Verifications');
  assert.equal(
    captured.opts.headers.Authorization,
    `Basic ${Buffer.from('ACtest:tok').toString('base64')}`
  );
  assert.equal(captured.opts.body, 'To=%2B919876543210&Channel=sms');

  await assert.rejects(
    () =>
      startTwilioVerification({
        phone: '9876543210',
        cfg,
        fetchFn: async () => new Response('{"code":60203}', { status: 429 }),
      }),
    (err) => err.status === 429 && err.code === 'OTP_PROVIDER_RATE_LIMIT'
  );

  const check = (status, body) =>
    checkTwilioVerification({
      phone: '9876543210',
      code: '123456',
      cfg,
      fetchFn: async (url, opts) => {
        assert.equal(url, 'https://verify.twilio.com/v2/Services/VAtest/VerificationCheck');
        assert.equal(opts.body, 'To=%2B919876543210&Code=123456');
        return new Response(JSON.stringify(body || {}), { status });
      },
    });
  assert.equal(await check(200, { status: 'approved' }), 'approved');
  assert.equal(await check(200, { status: 'pending' }), 'incorrect');
  assert.equal(await check(404), 'expired');
  assert.equal(await check(429), 'max_attempts');
});

// ---------------------------------------------------------------------------
// Issue & verify logic (mocked DB)
// ---------------------------------------------------------------------------

function fakeQuery({ ipCount = 0, lastAgeSec = null, hourCount = 0 } = {}) {
  const calls = [];
  const fn = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('WHERE ip_address = ?')) return [{ cnt: ipCount }];
    if (sql.includes('TIMESTAMPDIFF')) return lastAgeSec === null ? [] : [{ age_sec: lastAgeSec }];
    if (sql.includes('INTERVAL 1 HOUR')) return [{ cnt: hourCount }];
    if (sql.startsWith('INSERT')) return { insertId: 41 };
    return { affectedRows: 1 };
  };
  fn.calls = calls;
  return fn;
}

test('issueOtpChallenge enforces cooldown, hourly and IP limits; dev mode returns the code', async () => {
  const quiet = { log() {} };
  await assert.rejects(
    () =>
      issueOtpChallenge({
        purpose: 'login',
        role: 'customer',
        phone: '9876543210',
        ipAddress: '1.2.3.4',
        cfg: testCfg(),
        queryFn: fakeQuery({ lastAgeSec: 10 }),
        logger: quiet,
      }),
    (err) => err.status === 429 && err.code === 'OTP_COOLDOWN' && err.retryAfter === 20
  );
  await assert.rejects(
    () =>
      issueOtpChallenge({
        purpose: 'login',
        role: 'customer',
        phone: '9876543210',
        ipAddress: '1.2.3.4',
        cfg: testCfg(),
        queryFn: fakeQuery({ lastAgeSec: 100, hourCount: 5 }),
        logger: quiet,
      }),
    (err) => err.status === 429 && err.code === 'OTP_PHONE_RATE_LIMIT'
  );
  await assert.rejects(
    () =>
      issueOtpChallenge({
        purpose: 'login',
        role: 'customer',
        phone: '9876543210',
        ipAddress: '1.2.3.4',
        cfg: testCfg(),
        queryFn: fakeQuery({ ipCount: 20 }),
        logger: quiet,
      }),
    (err) => err.status === 429 && err.code === 'OTP_IP_RATE_LIMIT'
  );
  await assert.rejects(
    () =>
      issueOtpChallenge({
        purpose: 'login',
        role: 'customer',
        phone: '12345',
        ipAddress: '1.2.3.4',
        cfg: testCfg(),
        queryFn: fakeQuery(),
        logger: quiet,
      }),
    (err) => err.status === 400 && err.code === 'INVALID_PHONE'
  );
  await assert.rejects(
    () =>
      issueOtpChallenge({
        purpose: 'login',
        role: 'customer',
        phone: '9876543210',
        ipAddress: '1.2.3.4',
        cfg: testCfg({ otp: { provider: 'none' } }),
        queryFn: fakeQuery(),
        logger: quiet,
      }),
    (err) => err.status === 503 && err.code === 'OTP_PROVIDER_UNAVAILABLE'
  );

  const q = fakeQuery();
  let logged = '';
  const res = await issueOtpChallenge({
    purpose: 'register',
    role: 'worker',
    phone: '+91 98765 43210',
    ipAddress: '1.2.3.4',
    cfg: testCfg(),
    queryFn: q,
    logger: { log: (msg) => (logged = msg) },
  });
  assert.equal(res.phone, '9876543210');
  assert.match(res.dev_otp, /^\d{6}$/);
  assert.ok(logged.includes(res.dev_otp));
  const insert = q.calls.find((c) => c.sql.startsWith('INSERT'));
  assert.deepEqual(insert.params.slice(0, 5), ['register', 'worker', '9876543210', null, 'dev']);
  assert.equal(
    insert.params[5],
    hashOtpCode({ purpose: 'register', role: 'worker', phone: '9876543210', code: res.dev_otp }, testCfg().otp.secret),
    'only the HMAC of the code is stored'
  );
  assert.ok(!JSON.stringify(insert.params).includes(`"${res.dev_otp}"`));
});

test('issueOtpChallenge removes the challenge when SMS delivery fails and never leaks codes outside dev', async () => {
  const q = fakeQuery();
  await assert.rejects(
    () =>
      issueOtpChallenge({
        purpose: 'login',
        role: 'customer',
        phone: '9876543210',
        ipAddress: '1.2.3.4',
        cfg: testCfg({ otp: { provider: 'fast2sms' } }),
        queryFn: q,
        fetchFn: async () => new Response('{"return":false}', { status: 500 }),
      }),
    (err) => err.status === 502
  );
  assert.ok(q.calls.some((c) => c.sql.startsWith('DELETE FROM otp_challenges') && c.params[0] === 41));

  const q2 = fakeQuery();
  const ok = await issueOtpChallenge({
    purpose: 'login',
    role: 'customer',
    phone: '9876543210',
    ipAddress: '1.2.3.4',
    cfg: testCfg({ otp: { provider: 'fast2sms' } }),
    queryFn: q2,
    fetchFn: async () => new Response('{"return":true}', { status: 200 }),
  });
  assert.equal('dev_otp' in ok, false);

  const q3 = fakeQuery();
  await issueOtpChallenge({
    purpose: 'login',
    role: 'customer',
    phone: '9876543210',
    ipAddress: '1.2.3.4',
    cfg: testCfg({ otp: { provider: 'twilio_verify' } }),
    queryFn: q3,
    fetchFn: async () => new Response('{"sid":"VE1"}', { status: 201 }),
  });
  const insert = q3.calls.find((c) => c.sql.startsWith('INSERT'));
  assert.equal(insert.params[5], null, 'Twilio Verify keeps the code; nothing is hashed at send time');
});

function fakeTx(challenge) {
  const executed = [];
  const conn = {
    async execute(sql, params) {
      executed.push({ sql, params });
      if (sql.includes('FROM otp_challenges') && sql.includes('FOR UPDATE')) {
        return [challenge ? [challenge] : []];
      }
      return [{ affectedRows: 1 }];
    },
  };
  return { withTransactionFn: async (fn) => fn(conn), executed };
}

test('verifyOtpChallenge counts wrong codes, expires, binds to user and approves correct codes', async () => {
  const cfg = testCfg();
  const phone = '9876543210';
  const goodHash = hashOtpCode({ purpose: 'login', role: 'customer', phone, code: '424242' }, cfg.otp.secret);
  const base = {
    id: 9,
    user_id: null,
    provider: 'dev',
    code_hash: goodHash,
    attempts: 0,
    max_attempts: 5,
    verified_at: null,
    is_expired: 0,
  };

  // Wrong code: attempt is recorded (and committed — the tx callback returns normally)
  let tx = fakeTx({ ...base });
  await assert.rejects(
    () => verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, otp: '111111', cfg, ...tx }),
    (err) => err.status === 400 && err.code === 'OTP_INVALID' && /4 attempts left/.test(err.message)
  );
  assert.ok(tx.executed.some((e) => e.sql.includes('SET attempts = ?') && e.params[0] === 1 && e.params[1] === 0));

  // Last allowed wrong attempt burns the challenge
  tx = fakeTx({ ...base, attempts: 4 });
  await assert.rejects(
    () => verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, otp: '111111', cfg, ...tx }),
    (err) => err.status === 429 && err.code === 'OTP_TOO_MANY_ATTEMPTS'
  );
  assert.ok(tx.executed.some((e) => e.sql.includes('SET attempts = ?') && e.params[1] === 1));

  tx = fakeTx({ ...base, is_expired: 1 });
  await assert.rejects(
    () => verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, otp: '424242', cfg, ...tx }),
    (err) => err.code === 'OTP_EXPIRED'
  );

  // A verify_mobile challenge belongs to the account that requested it
  tx = fakeTx({ ...base, user_id: 5 });
  await assert.rejects(
    () => verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, userId: 6, otp: '424242', cfg, ...tx }),
    (err) => err.code === 'OTP_NOT_FOUND'
  );

  tx = fakeTx(null);
  await assert.rejects(
    () => verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, otp: '424242', cfg, ...tx }),
    (err) => err.code === 'OTP_NOT_FOUND'
  );

  await assert.rejects(
    () => verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, otp: '12a', cfg, ...fakeTx(base) }),
    (err) => err.code === 'OTP_FORMAT_INVALID'
  );

  tx = fakeTx({ ...base });
  const ok = await verifyOtpChallenge({ purpose: 'login', role: 'customer', phone, otp: '424242', cfg, ...tx });
  assert.equal(ok.challengeId, 9);
  assert.ok(tx.executed.some((e) => e.sql.includes('SET verified_at = COALESCE(verified_at, NOW())')));

  // Twilio Verify: checked remotely, then the approved code hash is stored for safe retries
  const twilioCfg = testCfg({ otp: { provider: 'twilio_verify' } });
  tx = fakeTx({ ...base, provider: 'twilio_verify', code_hash: null });
  const approved = await verifyOtpChallenge({
    purpose: 'login',
    role: 'customer',
    phone,
    otp: '777777',
    cfg: twilioCfg,
    ...tx,
    fetchFn: async () => new Response('{"status":"approved"}', { status: 200 }),
  });
  assert.equal(approved.challengeId, 9);
  const stored = tx.executed.find((e) => e.sql.includes('code_hash = COALESCE(code_hash, ?)'));
  assert.equal(
    stored.params[0],
    hashOtpCode({ purpose: 'login', role: 'customer', phone, code: '777777' }, twilioCfg.otp.secret)
  );
});

// ---------------------------------------------------------------------------
// Live API journeys (need `npm start` running with ALLOW_DEV_OTP=true)
// ---------------------------------------------------------------------------

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function liveDevOtpAvailable(t) {
  const health = await fetch(`${API}/health`).catch(() => null);
  if (!health || !health.ok) {
    t.skip('Backend server is not listening on http://localhost:5000');
    return false;
  }
  const providers = await api('/auth/providers');
  if (providers.data.phone_otp_provider !== 'dev') {
    t.skip('Live OTP journeys need the API running with ALLOW_DEV_OTP=true');
    return false;
  }
  return true;
}

test('Live: customer signs up with mobile OTP, logs in with OTP, resets password, OTP is single-use & purpose-bound', async (t) => {
  if (!(await liveDevOtpAvailable(t))) return;
  const phone = randomPhone();
  const email = `otp_${phone}@example.com`;
  let customerId;
  try {
    // Sign-up OTP (email availability is pre-checked before any SMS is spent)
    const send = await api('/otp/send', { method: 'POST', body: { purpose: 'register', role: 'customer', phone, email } });
    assert.equal(send.status, 200);
    assert.match(send.data.dev_otp, /^\d{6}$/);
    assert.equal(send.data.resend_after_seconds > 0, true);

    const cooldown = await api('/otp/send', { method: 'POST', body: { purpose: 'register', role: 'customer', phone } });
    assert.equal(cooldown.status, 429);
    assert.equal(cooldown.data.code, 'OTP_COOLDOWN');

    // OTP login is only possible for an existing account with this verified number
    const noAccount = await api('/otp/login', { method: 'POST', body: { role: 'customer', phone, otp: send.data.dev_otp } });
    assert.equal(noAccount.status, 404);
    assert.equal(noAccount.data.code, 'ACCOUNT_NOT_FOUND');

    const wrong = await api('/otp/register', {
      method: 'POST',
      body: { role: 'customer', phone, otp: '000000', full_name: 'OTP Customer', email, password: 'secret123' },
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.data.code, 'OTP_INVALID');

    const reg = await api('/otp/register', {
      method: 'POST',
      body: { role: 'customer', phone, otp: send.data.dev_otp, full_name: 'OTP Customer', email, password: 'secret123' },
    });
    assert.equal(reg.status, 201);
    customerId = reg.data.user.id;
    assert.equal(reg.data.user.phone, phone);
    assert.equal(reg.data.user.mobile_verified, 1);
    assert.equal('password_hash' in reg.data.user, false);
    assert.ok(reg.data.token);

    const me = await api('/auth/me', { token: reg.data.token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.mobile_verified, 1);

    // Same code cannot be replayed
    const replay = await api('/otp/register', {
      method: 'POST',
      body: { role: 'customer', phone, otp: send.data.dev_otp, full_name: 'Replay' },
    });
    assert.equal(replay.status, 409);

    // Passwordless login with a fresh OTP (cooldown is per number, so age the last send)
    await query('UPDATE otp_challenges SET created_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE phone = ?', [phone]);
    const loginSend = await api('/otp/send', { method: 'POST', body: { purpose: 'login', role: 'customer', phone } });
    assert.equal(loginSend.status, 200);
    // ...and a login code is useless for password reset
    const wrongPurpose = await api('/otp/reset-password', {
      method: 'POST',
      body: { role: 'customer', phone, otp: loginSend.data.dev_otp, new_password: 'hijack123' },
    });
    assert.equal(wrongPurpose.status, 400);
    assert.equal(wrongPurpose.data.code, 'OTP_NOT_FOUND');

    const login = await api('/otp/login', { method: 'POST', body: { role: 'customer', phone, otp: loginSend.data.dev_otp } });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.id, customerId);

    // Reset password by OTP, then sign in with the new password
    await query('UPDATE otp_challenges SET created_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE phone = ?', [phone]);
    const resetSend = await api('/otp/send', { method: 'POST', body: { purpose: 'reset_password', role: 'customer', phone } });
    assert.equal(resetSend.status, 200);
    const reset = await api('/otp/reset-password', {
      method: 'POST',
      body: { role: 'customer', phone, otp: resetSend.data.dev_otp, new_password: 'brandnew99' },
    });
    assert.equal(reset.status, 200);
    const pwLogin = await api('/auth/login', { method: 'POST', body: { role: 'customer', email, password: 'brandnew99' } });
    assert.equal(pwLogin.status, 200);

    // Five wrong codes burn the challenge
    await query('UPDATE otp_challenges SET created_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE phone = ?', [phone]);
    const s2 = await api('/otp/send', { method: 'POST', body: { purpose: 'login', role: 'customer', phone } });
    let last;
    for (let i = 0; i < 5; i += 1) {
      last = await api('/otp/login', { method: 'POST', body: { role: 'customer', phone, otp: '000001' } });
    }
    assert.equal(last.status, 429);
    assert.equal(last.data.code, 'OTP_TOO_MANY_ATTEMPTS');
    const afterBurn = await api('/otp/login', { method: 'POST', body: { role: 'customer', phone, otp: s2.data.dev_otp } });
    assert.equal(afterBurn.status, 400, 'correct code no longer works once attempts are exhausted');
  } finally {
    if (customerId) await query('DELETE FROM customers WHERE id = ?', [customerId]).catch(() => undefined);
    await query('DELETE FROM otp_challenges WHERE phone = ?', [phone]).catch(() => undefined);
  }
});

test('Live: verify-mobile changes a number, releases unverified squatters, and refuses numbers verified elsewhere', async (t) => {
  if (!(await liveDevOtpAvailable(t))) return;
  const ownerPhone = randomPhone();
  const squatPhone = randomPhone();
  const takenPhone = randomPhone();
  const ids = [];
  try {
    const mk = async (fullName, phone, verified) => {
      const r = await query(
        `INSERT INTO customers (email, full_name, phone, mobile_verified, mobile_verified_at)
         VALUES (?, ?, ?, ?, IF(? = 1, NOW(), NULL))`,
        [`vm_${crypto.randomUUID()}@example.com`, fullName, phone, verified, verified]
      );
      ids.push(r.insertId);
      return r.insertId;
    };
    const ownerId = await mk('Owner', ownerPhone, 1);
    const squatterId = await mk('Squatter', squatPhone, 0); // typed someone else's number, never verified
    await mk('Taken', takenPhone, 1);
    const emptyRequest = await api('/otp/send', { method: 'POST', body: {} });
    assert.equal(emptyRequest.status, 400, 'purpose is required');

    const { signAppToken } = await import('../middleware/auth.js');
    const ownerToken = signAppToken({ id: ownerId, role: 'customer' });

    // verify_mobile requires a signed-in customer/worker
    const anon = await api('/otp/send', { method: 'POST', body: { purpose: 'verify_mobile', phone: squatPhone } });
    assert.equal(anon.status, 401);

    const taken = await api('/otp/send', { method: 'POST', token: ownerToken, body: { purpose: 'verify_mobile', phone: takenPhone } });
    assert.equal(taken.status, 409);
    assert.equal(taken.data.code, 'PHONE_ALREADY_IN_USE');

    const send = await api('/otp/send', { method: 'POST', token: ownerToken, body: { purpose: 'verify_mobile', phone: squatPhone } });
    assert.equal(send.status, 200);
    const verified = await api('/otp/verify-mobile', {
      method: 'POST',
      token: ownerToken,
      body: { phone: squatPhone, otp: send.data.dev_otp },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.user.phone, squatPhone);
    assert.equal(verified.data.user.mobile_verified, 1);

    const [squatter] = await query('SELECT phone, mobile_verified FROM customers WHERE id = ?', [squatterId]);
    assert.equal(squatter.phone, null, 'unverified copy of the number is released to the verified owner');

    // Unverified numbers can never be used to log in or reset a password
    const [old] = await query('SELECT id FROM customers WHERE phone = ? AND mobile_verified = 1', [ownerPhone]);
    assert.equal(old, undefined, 'old number is no longer attached');
    const loginOld = await api('/otp/send', { method: 'POST', body: { purpose: 'login', role: 'customer', phone: ownerPhone } });
    assert.equal(loginOld.status, 404);
    assert.equal(loginOld.data.code, 'ACCOUNT_NOT_FOUND');
  } finally {
    for (const id of ids) await query('DELETE FROM customers WHERE id = ?', [id]).catch(() => undefined);
    await query('DELETE FROM otp_challenges WHERE phone IN (?, ?, ?)', [ownerPhone, squatPhone, takenPhone]).catch(
      () => undefined
    );
  }
});

test('Live: worker signs up with mobile OTP and starts pending approval & offline with their service listed', async (t) => {
  if (!(await liveDevOtpAvailable(t))) return;
  const phone = randomPhone();
  let workerId;
  try {
    const send = await api('/otp/send', { method: 'POST', body: { purpose: 'register', role: 'worker', phone } });
    assert.equal(send.status, 200);
    const missingProfession = await api('/otp/register', {
      method: 'POST',
      body: { role: 'worker', phone, otp: send.data.dev_otp, full_name: 'W', primary_service_slug: 'other' },
    });
    assert.equal(missingProfession.status, 400);

    const reg = await api('/otp/register', {
      method: 'POST',
      body: {
        role: 'worker',
        phone,
        otp: send.data.dev_otp,
        full_name: 'OTP Plumber',
        city_area: 'Anna Nagar, Chennai',
        primary_service_slug: 'plumb',
      },
    });
    assert.equal(reg.status, 201);
    workerId = reg.data.user.id;
    assert.equal(reg.data.role, 'worker');
    assert.equal(reg.data.user.mobile_verified, 1);
    assert.equal(reg.data.user.verification_status, 'PENDING');
    assert.equal(reg.data.user.is_available, 0);
    assert.equal(reg.data.user.primary_service_slug, 'plumb');
    const services = await query(
      `SELECT s.slug FROM worker_services ws JOIN services s ON s.id = ws.service_id WHERE ws.worker_id = ?`,
      [workerId]
    );
    assert.deepEqual(services.map((s) => s.slug), ['plumb']);
  } finally {
    if (workerId) await query('DELETE FROM workers WHERE id = ?', [workerId]).catch(() => undefined);
    await query('DELETE FROM otp_challenges WHERE phone = ?', [phone]).catch(() => undefined);
  }
});

test.after(async () => {
  await pool.end();
});
