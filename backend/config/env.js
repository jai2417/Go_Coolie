import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load backend/.env first, then root .env as fallback
dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const KNOWN_DEV_SECRETS = new Set([
  'gocoolie_dev_jwt_secret_change_in_prod',
  'gocoolie_local_dev_jwt_secret_2026',
  'replace_with_strong_random_secret',
  'replace_with_at_least_32_char_random_secret',
  'changeme',
  'secret',
]);

/**
 * Phone OTP providers:
 *  - fast2sms: backend generates the code, stores only its HMAC hash, sends it via Fast2SMS OTP route
 *  - dev:      local development only — code is printed in the backend console and returned to the UI
 *  - supabase: legacy flow where the browser talks to Supabase Auth phone OTP
 *  - none:     phone OTP disabled (no provider configured)
 */
export const OTP_PROVIDERS = ['fast2sms', 'dev', 'supabase', 'none'];

const PLACEHOLDER_PATTERN = /your-project-ref|your-supabase-anon-key|^replace_with|^your[_-]/i;

/** True when an env value is set and is not one of the `.env.example` placeholders. */
export function isConfiguredValue(value) {
  const v = String(value ?? '').trim();
  return Boolean(v) && !PLACEHOLDER_PATTERN.test(v);
}

export function isTruthyFlag(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

function clampInt(raw, min, max, fallback) {
  const n = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function hasSupabaseConfig(rawEnv) {
  return (
    isConfiguredValue(rawEnv.SUPABASE_URL || rawEnv.VITE_SUPABASE_URL) &&
    isConfiguredValue(rawEnv.SUPABASE_ANON_KEY || rawEnv.VITE_SUPABASE_ANON_KEY)
  );
}

/**
 * Pick the phone OTP provider. An explicit OTP_PROVIDER always wins; otherwise the first
 * configured real SMS provider is used, then dev mode (only outside production), then Supabase.
 */
export function resolveOtpProvider(rawEnv = process.env) {
  const isProd = (rawEnv.NODE_ENV || 'development') === 'production';
  const explicit = String(rawEnv.OTP_PROVIDER || '').trim().toLowerCase();
  if (explicit) {
    return explicit === 'console' ? 'dev' : explicit;
  }
  if (isConfiguredValue(rawEnv.FAST2SMS_API_KEY)) return 'fast2sms';
  if (!isProd && isTruthyFlag(rawEnv.ALLOW_DEV_OTP)) return 'dev';
  if (hasSupabaseConfig(rawEnv)) return 'supabase';
  return 'none';
}

export function parseAllowedOrigins(rawEnv = process.env) {
  const isProd = (rawEnv.NODE_ENV || 'development') === 'production';
  const rawList = [rawEnv.CLIENT_ORIGIN || '', rawEnv.CORS_ORIGINS || '']
    .join(',')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const origins = new Set(rawList);
  if (!isProd) {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
  }
  return [...origins];
}

export function validateEnvConfig(rawEnv = process.env) {
  const nodeEnv = rawEnv.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';
  const errors = [];

  const jwtSecret = String(rawEnv.JWT_SECRET || '').trim();
  if (isProd) {
    if (!jwtSecret || jwtSecret.length < 32 || KNOWN_DEV_SECRETS.has(jwtSecret)) {
      errors.push('JWT_SECRET must be set to a unique >=32-character secret in production');
    }
    const hasDatabaseUrl = isConfiguredValue(rawEnv.DATABASE_URL);
    if (!hasDatabaseUrl && (!rawEnv.DB_HOST || !rawEnv.DB_USER || !rawEnv.DB_NAME)) {
      errors.push('DATABASE_URL (or DB_HOST, DB_USER, and DB_NAME) is required in production');
    }
    if (!hasDatabaseUrl && !rawEnv.DB_PASSWORD && String(rawEnv.ALLOW_EMPTY_DB_PASSWORD || '').toLowerCase() !== 'true') {
      errors.push('DB_PASSWORD is required in production when DATABASE_URL is not set');
    }
    const origins = parseAllowedOrigins(rawEnv);
    if (!origins.length || origins.some((o) => o === '*')) {
      errors.push('CLIENT_ORIGIN or CORS_ORIGINS must specify explicit origins in production (never *)');
    }
    if (
      String(rawEnv.ALLOW_LOCALHOST_ORIGIN || '').toLowerCase() !== 'true' &&
      origins.some((o) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o))
    ) {
      errors.push('Production CORS origins cannot point to localhost/127.0.0.1');
    }
  }

  // Provider pair sanity checks (any environment)
  if ((rawEnv.SUPABASE_URL && !rawEnv.SUPABASE_ANON_KEY) || (!rawEnv.SUPABASE_URL && rawEnv.SUPABASE_ANON_KEY)) {
    errors.push('SUPABASE_URL and SUPABASE_ANON_KEY must both be set together');
  }
  if (rawEnv.RAZORPAY_KEY_ID && (!rawEnv.RAZORPAY_KEY_SECRET || !rawEnv.RAZORPAY_WEBHOOK_SECRET)) {
    errors.push('RAZORPAY_KEY_ID requires RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET');
  }

  // Phone OTP provider sanity checks
  const otpProvider = resolveOtpProvider(rawEnv);
  if (!OTP_PROVIDERS.includes(otpProvider)) {
    errors.push(`OTP_PROVIDER must be one of: ${OTP_PROVIDERS.join(', ')} (got "${otpProvider}")`);
  }
  if (otpProvider === 'fast2sms' && !isConfiguredValue(rawEnv.FAST2SMS_API_KEY)) {
    errors.push('OTP_PROVIDER=fast2sms requires FAST2SMS_API_KEY');
  }
  if (otpProvider === 'supabase' && !hasSupabaseConfig(rawEnv)) {
    errors.push('OTP_PROVIDER=supabase requires SUPABASE_URL and SUPABASE_ANON_KEY');
  }
  if (isProd && (otpProvider === 'dev' || isTruthyFlag(rawEnv.ALLOW_DEV_OTP))) {
    errors.push('ALLOW_DEV_OTP / OTP_PROVIDER=dev is forbidden in production because it reveals OTP codes');
  }
  if (rawEnv.OTP_LENGTH !== undefined && rawEnv.OTP_LENGTH !== '') {
    const len = Number(rawEnv.OTP_LENGTH);
    if (!Number.isInteger(len) || len < 4 || len > 8) {
      errors.push('OTP_LENGTH must be a whole number between 4 and 8');
    }
  }

  if (errors.length) {
    throw new Error(`Invalid environment configuration:\n - ${errors.join('\n - ')}`);
  }
}

export function buildEnv(rawEnv = process.env) {
  const nodeEnv = rawEnv.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const jwtSecret =
    rawEnv.JWT_SECRET || (isProduction ? '' : 'gocoolie_dev_jwt_secret_change_in_prod');
  const otpLength = clampInt(
    rawEnv.OTP_LENGTH || rawEnv.SUPABASE_OTP_LENGTH || rawEnv.VITE_SUPABASE_OTP_LENGTH,
    4,
    8,
    6
  );
  const otpProvider = resolveOtpProvider(rawEnv);
  // Dev mode sends no SMS (nothing to pay for or abuse), and every local request arrives from
  // 127.0.0.1 through the Vite proxy — so only the production caps are strict by default.
  const devOtp = otpProvider === 'dev';

  return {
    port: Number(rawEnv.PORT || 5000),
    host: String(rawEnv.HOST || '0.0.0.0').trim() || '0.0.0.0',
    nodeEnv,
    isProduction,
    clientOrigin: String(rawEnv.CLIENT_ORIGIN || (isProduction ? '' : 'http://localhost:5173'))
      .trim()
      .replace(/\/+$/, ''),
    allowedOrigins: parseAllowedOrigins(rawEnv),
    jwtSecret,
    otp: {
      provider: otpProvider,
      length: otpLength,
      ttlSeconds: clampInt(rawEnv.OTP_TTL_SECONDS, 60, 1800, 300),
      resendCooldownSeconds: clampInt(rawEnv.OTP_RESEND_COOLDOWN_SECONDS, 0, 300, 30),
      maxAttempts: clampInt(rawEnv.OTP_MAX_ATTEMPTS, 3, 10, 5),
      maxSendsPerPhonePerHour: clampInt(rawEnv.OTP_MAX_SENDS_PER_PHONE_HOUR, 1, 50, devOtp ? 50 : 5),
      maxSendsPerIpPer15Min: clampInt(rawEnv.OTP_MAX_SENDS_PER_IP_15M, 1, 1000, devOtp ? 500 : 20),
      // Codes are stored only as HMAC hashes keyed with this secret
      secret: rawEnv.OTP_SECRET || jwtSecret,
    },
    fast2sms: {
      apiKey: isConfiguredValue(rawEnv.FAST2SMS_API_KEY) ? rawEnv.FAST2SMS_API_KEY.trim() : '',
    },
    db: (() => {
      const connectionString = isConfiguredValue(rawEnv.DATABASE_URL)
        ? String(rawEnv.DATABASE_URL).trim()
        : '';
      const isSupabaseDb = /supabase\.(co|com)/i.test(connectionString) || /supabase\.(co|com)/i.test(rawEnv.DB_HOST || '');
      const sslExplicit = rawEnv.DB_SSL !== undefined && rawEnv.DB_SSL !== '';
      const ssl = sslExplicit ? isTruthyFlag(rawEnv.DB_SSL) : isSupabaseDb;
      const rejectExplicit =
        rawEnv.DB_SSL_REJECT_UNAUTHORIZED !== undefined && rawEnv.DB_SSL_REJECT_UNAUTHORIZED !== '';
      const sslRejectUnauthorized = rejectExplicit
        ? isTruthyFlag(rawEnv.DB_SSL_REJECT_UNAUTHORIZED)
        : !isSupabaseDb;
      return {
        connectionString,
        host: rawEnv.DB_HOST || '127.0.0.1',
        port: Number(rawEnv.DB_PORT || (connectionString ? 5432 : 5432)),
        user: rawEnv.DB_USER || 'postgres',
        password: rawEnv.DB_PASSWORD || '',
        database: rawEnv.DB_NAME || 'postgres',
        connectionLimit: clampInt(rawEnv.DB_CONNECTION_LIMIT, 2, 100, 10),
        ssl,
        sslRejectUnauthorized,
      };
    })(),
    supabase: {
      // `.env.example` placeholders are treated as "not configured"
      url: isConfiguredValue(rawEnv.SUPABASE_URL || rawEnv.VITE_SUPABASE_URL)
        ? rawEnv.SUPABASE_URL || rawEnv.VITE_SUPABASE_URL
        : '',
      anonKey: isConfiguredValue(rawEnv.SUPABASE_ANON_KEY || rawEnv.VITE_SUPABASE_ANON_KEY)
        ? rawEnv.SUPABASE_ANON_KEY || rawEnv.VITE_SUPABASE_ANON_KEY
        : '',
      jwtSecret: rawEnv.SUPABASE_JWT_SECRET || '',
      otpLength,
    },
    phoneEmail: {
      clientId: isConfiguredValue(rawEnv.PHONE_EMAIL_CLIENT_ID || rawEnv.VITE_PHONE_EMAIL_CLIENT_ID)
        ? String(rawEnv.PHONE_EMAIL_CLIENT_ID || rawEnv.VITE_PHONE_EMAIL_CLIENT_ID).trim()
        : '',
    },
    razorpay: {
      keyId: rawEnv.RAZORPAY_KEY_ID || '',
      keySecret: rawEnv.RAZORPAY_KEY_SECRET || '',
      webhookSecret: rawEnv.RAZORPAY_WEBHOOK_SECRET || '',
    },
    storage: {
      publicUploadDir:
        rawEnv.PUBLIC_UPLOAD_DIR || path.join(__dirname, '..', 'uploads'),
      privateUploadDir:
        rawEnv.PRIVATE_UPLOAD_DIR || path.join(__dirname, '..', 'private_uploads'),
    },
    adminSeed: {
      email: rawEnv.ADMIN_EMAIL ? String(rawEnv.ADMIN_EMAIL).trim().toLowerCase() : '',
      password: rawEnv.ADMIN_PASSWORD ? String(rawEnv.ADMIN_PASSWORD) : '',
      name: rawEnv.ADMIN_NAME || 'GoCoolie Admin',
    },
  };
}

export const env = buildEnv(process.env);
