import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { env, validateEnvConfig } from './config/env.js';
import { verifyDbConnection } from './config/db.js';
import { ensureSeedData } from './services/seed.js';
import { securityHeaders, safeRequestLogger, createRateLimiter } from './middleware/security.js';

import authRoutes from './routes/auth.routes.js';
import servicesRoutes from './routes/services.routes.js';
import customerRoutes from './routes/customer.routes.js';
import workerRoutes from './routes/worker.routes.js';
import bookingRoutes from './routes/booking.routes.js';
import complaintRoutes from './routes/complaint.routes.js';
import adminRoutes from './routes/admin.routes.js';
import documentsRoutes from './routes/documents.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import notificationsRoutes from './routes/notifications.routes.js';
import otpRoutes from './routes/otp.routes.js';
import { purgeOldOtpChallenges } from './services/otp.js';

validateEnvConfig(process.env);

const app = express();
app.disable('x-powered-by');
if (env.isProduction) {
  app.set('trust proxy', 1);
}

app.use(securityHeaders);
app.use(safeRequestLogger);

const allowedOrigins = new Set(env.allowedOrigins);
app.use(
  cors({
    origin(origin, callback) {
      // Allow same-origin / non-browser requests without Origin header (webhooks, curl, mobile apps)
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.trim().replace(/\/+$/, '');
      if (allowedOrigins.has(cleanOrigin)) return callback(null, true);
      const err = new Error('Origin not allowed by CORS');
      err.status = 403;
      return callback(err);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  })
);

app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// Only public avatar images are statically exposed; verification documents live in private storage
const avatarsDir = path.join(env.storage.publicUploadDir, 'avatars');
fs.mkdirSync(avatarsDir, { recursive: true });
fs.mkdirSync(path.join(env.storage.privateUploadDir, 'documents'), { recursive: true });
app.use(
  '/uploads/avatars',
  express.static(avatarsDir, {
    fallthrough: false,
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  })
);

const sensitiveLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  keyPrefix: 'api-sensitive',
});

app.get('/', (_req, res) => {
  res.json({
    service: 'GoCoolie API',
    status: 'running',
    health: '/api/health',
    ...(env.clientOrigin ? { frontend: env.clientOrigin } : {}),
  });
});

app.get('/api/health', async (_req, res) => {
  try {
    await verifyDbConnection();
    res.json({ status: 'ok', database: 'connected', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'error', database: 'disconnected' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/otp', otpRoutes);
app.use('/api/services', servicesRoutes);
app.use('/api/customers', sensitiveLimiter, customerRoutes);
app.use('/api/workers', sensitiveLimiter, workerRoutes);
app.use('/api/bookings', sensitiveLimiter, bookingRoutes);
app.use('/api/complaints', sensitiveLimiter, complaintRoutes);
app.use('/api/admin', sensitiveLimiter, adminRoutes);
app.use('/api/documents', sensitiveLimiter, documentsRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/notifications', notificationsRoutes);

app.use((err, _req, res, _next) => {
  const isDbError =
    typeof err?.code === 'string' &&
    (err.code.startsWith('ER_') ||
      err.code.startsWith('ECONN') ||
      err.code === 'ETIMEDOUT' ||
      err.code === 'ENOTFOUND' ||
      /^[0-9A-Z]{5}$/.test(err.code));
  const status = !err?.status || isDbError ? 500 : Number(err.status);
  const message = status >= 500 ? 'Internal server error' : err.message || 'Request failed';
  if (status >= 500) {
    console.error('[GoCoolie API] Unhandled server error:', err?.code || 'INTERNAL_ERROR');
  }
  res.status(status).json({
    error: message,
    ...(status < 500 && err?.code ? { code: err.code } : {}),
  });
});

function logOtpProvider() {
  const provider = env.otp.provider;
  if (provider === 'dev') {
    console.warn(
      '[GoCoolie API] Mobile OTP: DEVELOPMENT MODE — codes are printed here and shown in the app; no SMS is sent.'
    );
  } else if (provider === 'none') {
    console.warn(
      '[GoCoolie API] Mobile OTP: NOT CONFIGURED — set PHONE_EMAIL_CLIENT_ID / VITE_PHONE_EMAIL_CLIENT_ID for Phone.Email, ALLOW_DEV_OTP=true for local testing, or FAST2SMS_API_KEY (see README).'
    );
  } else {
    console.log(`[GoCoolie API] Mobile OTP provider: ${provider}`);
  }
}

async function start() {
  try {
    await verifyDbConnection();
    await ensureSeedData();
    await purgeOldOtpChallenges().catch(() => undefined);
    setInterval(() => {
      purgeOldOtpChallenges().catch(() => undefined);
    }, 60 * 60 * 1000).unref();
    app.listen(env.port, env.host, () => {
      console.log(`[GoCoolie API] Listening on ${env.host}:${env.port} (${env.nodeEnv})`);
      logOtpProvider();
    });
  } catch (err) {
    const details =
      err?.message ||
      (Array.isArray(err?.errors) ? err.errors.map((e) => e?.message || e?.code).join('; ') : '') ||
      err?.code ||
      String(err);
    console.error('[GoCoolie API] Startup failed:', details);
    process.exit(1);
  }
}

start();
