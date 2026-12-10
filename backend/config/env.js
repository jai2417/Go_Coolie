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
  'changeme',
  'secret',
]);

export function parseAllowedOrigins(rawEnv = process.env) {
  const isProd = (rawEnv.NODE_ENV || 'development') === 'production';
  const rawList = [rawEnv.CLIENT_ORIGIN || '', rawEnv.CORS_ORIGINS || '']
    .join(',')
    .split(',')
    .map((s) => s.trim())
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
    if (String(rawEnv.ALLOW_DEV_OTP || '').toLowerCase() === 'true') {
      errors.push('ALLOW_DEV_OTP=true is forbidden in production');
    }
    if (!rawEnv.DB_HOST || !rawEnv.DB_USER || !rawEnv.DB_NAME) {
      errors.push('DB_HOST, DB_USER, and DB_NAME are required in production');
    }
    if (!rawEnv.DB_PASSWORD && String(rawEnv.ALLOW_EMPTY_DB_PASSWORD || '').toLowerCase() !== 'true') {
      errors.push('DB_PASSWORD is required in production');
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
  const msg91Key = rawEnv.MSG91_AUTHKEY || rawEnv.MSG91_AUTH_KEY;
  const msg91WidgetId = rawEnv.MSG91_WIDGET_ID || rawEnv.VITE_MSG91_WIDGET_ID;
  if (msg91Key && !rawEnv.MSG91_TEMPLATE_ID && !msg91WidgetId) {
    errors.push('MSG91_AUTHKEY requires MSG91_TEMPLATE_ID or MSG91_WIDGET_ID');
  }
  if (
    rawEnv.TWILIO_ACCOUNT_SID &&
    (!rawEnv.TWILIO_AUTH_TOKEN || !rawEnv.TWILIO_FROM_NUMBER)
  ) {
    errors.push('TWILIO_ACCOUNT_SID requires TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER');
  }

  if (errors.length) {
    throw new Error(`Invalid environment configuration:\n - ${errors.join('\n - ')}`);
  }
}

export function buildEnv(rawEnv = process.env) {
  const nodeEnv = rawEnv.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';

  return {
    port: Number(rawEnv.PORT || 5000),
    nodeEnv,
    isProduction,
    clientOrigin: rawEnv.CLIENT_ORIGIN || (isProduction ? '' : 'http://localhost:5173'),
    allowedOrigins: parseAllowedOrigins(rawEnv),
    jwtSecret:
      rawEnv.JWT_SECRET ||
      (isProduction ? '' : 'gocoolie_dev_jwt_secret_change_in_prod'),
    allowDevOtp:
      !isProduction && String(rawEnv.ALLOW_DEV_OTP || '').toLowerCase() === 'true',
    db: {
      host: rawEnv.DB_HOST || '127.0.0.1',
      port: Number(rawEnv.DB_PORT || 3306),
      user: rawEnv.DB_USER || 'root',
      password: rawEnv.DB_PASSWORD || '',
      database: rawEnv.DB_NAME || 'gocoolie',
    },
    supabase: {
      url: rawEnv.SUPABASE_URL || rawEnv.VITE_SUPABASE_URL || '',
      anonKey: rawEnv.SUPABASE_ANON_KEY || rawEnv.VITE_SUPABASE_ANON_KEY || '',
      jwtSecret: rawEnv.SUPABASE_JWT_SECRET || '',
    },
    sms: {
      msg91AuthKey: rawEnv.MSG91_AUTHKEY || rawEnv.MSG91_AUTH_KEY || '',
      msg91TemplateId: rawEnv.MSG91_TEMPLATE_ID || '',
      twilioAccountSid: rawEnv.TWILIO_ACCOUNT_SID || '',
      twilioAuthToken: rawEnv.TWILIO_AUTH_TOKEN || '',
      twilioFromNumber: rawEnv.TWILIO_FROM_NUMBER || '',
    },
    msg91Widget: {
      widgetId: rawEnv.MSG91_WIDGET_ID || rawEnv.VITE_MSG91_WIDGET_ID || '',
      widgetToken: rawEnv.MSG91_WIDGET_TOKEN || rawEnv.VITE_MSG91_CLIENT_TOKEN || '',
      authKey: rawEnv.MSG91_AUTHKEY || rawEnv.MSG91_AUTH_KEY || '',
    },
    phoneEmail: {
      clientId: rawEnv.PHONE_EMAIL_CLIENT_ID || rawEnv.VITE_PHONE_EMAIL_CLIENT_ID || '',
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
