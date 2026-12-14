# Go Coolie — Production Deployment Guide

This guide covers deploying the actual **Go Coolie** stack:
- **Frontend:** React 19 + TypeScript + Vite (`dist/` static SPA + PWA on Vercel via `vercel.json`)
- **Backend API:** Node.js (v20+) + Express (`backend/server.js`)
- **Database:** MySQL 8+ / MariaDB 10.6+ (`database/schema.sql` + `database/migrations/`)
- **Auth:** Email/password + Phone.Email mobile OTP verification + Supabase Auth (Google OAuth & email password recovery)

> **Security rule:** Never commit `.env`, `backend/.env`, database dumps, or uploaded identity documents (`backend/private_uploads/`) to version control.

---

## 1. Database Setup (MySQL / MariaDB)

1. Provision a dedicated MySQL/MariaDB database (`gocoolie`) using `utf8mb4_unicode_ci`.
2. Import the base schema (never drop/overwrite an existing database with live data):
   ```bash
   mysql -h <db_host> -P <db_port> -u <db_user> -p < database/schema.sql
   ```
3. For upgrades on older existing databases, run the idempotent migrations in order:
   ```bash
   mysql -h <db_host> -u <db_user> -p gocoolie < database/migrations/001_efficient_schema_upgrade.sql
   mysql -h <db_host> -u <db_user> -p gocoolie < database/migrations/002_launch_security.sql
   mysql -h <db_host> -u <db_user> -p gocoolie < database/migrations/003_msg91_mobile_verification.sql
   mysql -h <db_host> -u <db_user> -p gocoolie < database/migrations/004_notifications_and_billing.sql
   mysql -h <db_host> -u <db_user> -p gocoolie < database/migrations/004_phone_email_verification.sql
   mysql -h <db_host> -u <db_user> -p gocoolie < database/migrations/005_mobile_otp_verification.sql
   ```
   The backend also safely applies missing `004` Phone.Email columns/table and `005` OTP schema checks automatically at startup (`backend/services/seed.js`) without modifying existing data.

---

## 2. Frontend Deployment (Vercel — `https://go-coolie.vercel.app`)

1. Root `vercel.json` is included for SPA fallback rewrites (`/index.html`) and service worker (`sw.js`) / manifest cache headers.
2. In **Vercel → Project Settings → Environment Variables**, configure (no backend secrets here):
   - `VITE_API_URL` = `https://<your-backend-api-domain>/api`
   - `VITE_SUPABASE_URL` = `https://vympzsqqbpumnfqolaae.supabase.co`
   - `VITE_SUPABASE_ANON_KEY` = `<your-supabase-publishable-or-anon-key>`
   - `VITE_PHONE_EMAIL_CLIENT_ID` = `15639111424396018783`
3. Build command: `npm run build` | Output directory: `dist`.

---

## 3. Backend Deployment (Node.js Host with Persistent Volume)

Host `backend/` on a persistent Node.js server (VPS, Railway, Render Web Service with Persistent Disk, Fly.io, etc.):

- **Install command:** `npm --prefix backend ci --omit=dev` (or `npm ci --omit=dev` if root dir is `backend`)
- **Start command:** `npm --prefix backend start` (runs `node server.js`, binds `0.0.0.0:$PORT`)
- **Health check endpoint:** `GET /api/health` (verifies database connectivity)

### Persistent Upload Storage
Mount a persistent disk/volume on the backend host (e.g. `/var/data/gocoolie`) and set:
- `PUBLIC_UPLOAD_DIR=/var/data/gocoolie/uploads` (customer/worker avatars served at `/uploads/avatars/*` with `Cross-Origin-Resource-Policy: cross-origin`)
- `PRIVATE_UPLOAD_DIR=/var/data/gocoolie/private_uploads` (worker Aadhaar/KYC files, **never** publicly exposed; accessed only via signed `/api/documents/:id/signed-url` + `/api/documents/:id/file`)

### Backend Environment Variables (`backend/.env` or Host Secrets)
- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `PORT=5000` (or platform-injected `$PORT`)
- `CLIENT_ORIGIN=https://go-coolie.vercel.app`
- `CORS_ORIGINS=https://go-coolie.vercel.app` (comma-separated allowed HTTPS origins; `localhost` is rejected in production)
- `JWT_SECRET` — Unique cryptographically random secret (`>= 32` characters; generate via `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`)
- `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
- `DB_SSL=true` (if your managed MySQL provider requires TLS; `DB_SSL_REJECT_UNAUTHORIZED=true`)
- `ALLOW_DEV_OTP=false` (**required** — server refuses to start if `true` in production)
- `PHONE_EMAIL_CLIENT_ID=15639111424396018783`
- `SUPABASE_URL=https://vympzsqqbpumnfqolaae.supabase.co`
- `SUPABASE_ANON_KEY=<your-supabase-publishable-or-anon-key>`
- `SUPABASE_JWT_SECRET=<your-supabase-jwt-secret>`
- Optional Razorpay: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`

---

## 4. One-Time Admin Bootstrap

There is **no** hardcoded production admin password. Create the initial `SUPER_ADMIN` user once via CLI against the production database:

```bash
ADMIN_EMAIL=admin@yourdomain.com ADMIN_PASSWORD="your-strong-12+-char-password" npm --prefix backend run bootstrap:admin
```

---

## 5. External Dashboard Configuration

1. **Supabase Dashboard (`https://supabase.com/dashboard`):**
   - **Authentication → URL Configuration → Site URL:** `https://go-coolie.vercel.app`
   - **Redirect URLs:** add `https://go-coolie.vercel.app/**` (covers `/login/customer`, `/login/worker`, and `/reset-password`)
2. **Phone.Email Admin Dashboard (`https://admin.phone.email`):**
   - Verify domain configuration allows `https://go-coolie.vercel.app` for Client ID `15639111424396018783`.

---

## 6. Verification Checklist After Deploy

- `GET https://<your-backend>/api/health` returns `200 OK` with `"database": "connected"`.
- `GET https://<your-backend>/api/auth/providers` returns `"supabase_configured": true` and `"phone_email": {"enabled": true, "clientId": "15639111424396018783"}`.
- Refreshing `https://go-coolie.vercel.app/customer/home` or `/login/customer` loads cleanly without 404.
- Google OAuth redirects back to `https://go-coolie.vercel.app/login/...` and syncs cleanly.
- Phone.Email OTP works for Phone OTP login/signup, Email+Password signup mobile verification, `/verify-mobile`, and Profile **Change Number**.
- Direct request to `/uploads/documents/...` returns `404` while authorized signed KYC downloads succeed.
