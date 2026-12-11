# Go Coolie — Production Deployment Guide

This guide covers deploying the actual **Go Coolie** stack:
- **Frontend:** React 19 + TypeScript + Vite (`dist/` static SPA + PWA)
- **Backend API:** Node.js (v20+) + Express (`backend/server.js`)
- **Database:** MySQL 8+ / MariaDB 10.6+ (`database/schema.sql` + `database/migrations/`)
- **Auth:** Supabase Auth (Google OAuth + Email) and/or Phone OTP (MSG91 / Twilio)

> **Security rule:** Never commit `.env`, `backend/.env`, database dumps, or uploaded identity documents (`backend/private_uploads/`) to version control.

---

## 1. Database Setup (MySQL / MariaDB)

1. Provision a dedicated MySQL/MariaDB database (`gocoolie`) using `utf8mb4_unicode_ci`.
2. Import the base schema:
   ```bash
   mysql -u <db_user> -p < database/schema.sql
   ```
3. For upgrades on existing databases, run the idempotent migrations in order:
   ```bash
   mysql -u <db_user> -p gocoolie < database/migrations/001_efficient_schema_upgrade.sql
   mysql -u <db_user> -p gocoolie < database/migrations/002_launch_security.sql
   ```

---

## 2. Environment Variables

Configure frontend and backend environment variables from `.env.example` (do **not** commit real `.env` files):

### Frontend (build-time Vite variables)
- `VITE_API_URL` — Public HTTPS API URL (e.g., `https://api.yourdomain.com/api`, or `/api` when reverse-proxied on the same domain)
- `VITE_SUPABASE_URL` — Supabase Project URL
- `VITE_SUPABASE_ANON_KEY` — Supabase Publishable / Anon Key

### Backend (`backend/.env` or platform secrets)
- `NODE_ENV=production`
- `PORT=5000`
- `CLIENT_ORIGIN=https://app.yourdomain.com`
- `CORS_ORIGINS=https://app.yourdomain.com` (comma-separated allowed HTTPS origins; `localhost` is rejected in production)
- `JWT_SECRET` — Cryptographically random secret (`>= 32` characters; server fails fast in production if missing or using a dev default)
- `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
- `PUBLIC_UPLOAD_DIR` — Public avatars directory (default: `backend/uploads`; only `/uploads/avatars` is served publicly)
- `PRIVATE_UPLOAD_DIR` — Private worker KYC documents directory **outside** web root (default: `backend/private_uploads`)

### External Providers (configure only the providers you enable)
- **Supabase Auth (Email, Google OAuth, and Phone OTP via Twilio Verify):**
  - Backend: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and optionally `SUPABASE_JWT_SECRET`
  - Frontend: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
  - Configure Twilio Verify credentials (`Twilio Account SID`, `Twilio Auth Token`, `Twilio Verify Service SID`) exclusively inside **Supabase Dashboard → Authentication → Sign In / Providers → Phone → Twilio Verify**. Never put Twilio secrets in `.env` or frontend variables.
  - Legacy MSG91 docs/archive: `docs/integrations/MSG91_LEGACY.md`.
- **Razorpay (Online UPI/Card & Wallet Top-Up):**
  - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
  - Point Razorpay webhook to `POST https://api.yourdomain.com/api/payments/webhook/razorpay`.
  - Until configured, UPI/Card checkout and online wallet top-up are disabled; customers settle via Direct Cash (with worker confirmation) or existing verified wallet balances.

---

## 3. One-Time Admin Bootstrap

There is **no** hardcoded production admin password. Create the initial `SUPER_ADMIN` user once via CLI:

```bash
ADMIN_EMAIL=admin@yourdomain.com ADMIN_PASSWORD="your-strong-12+-char-password" npm --prefix backend run bootstrap:admin
```

---

## 4. Build & Start Services

### Frontend Build
```bash
npm ci
npm run build
```
Outputs static assets to `dist/` (including `index.html`, `manifest.json`, `sw.js`, `favicon.svg`, `icons/*.png`, and `assets/*`).

### Backend Start
```bash
npm --prefix backend ci --omit=dev
NODE_ENV=production npm --prefix backend start
```

---

## 5. Reverse Proxy, HTTPS & SPA Routing (Nginx Example)

Serve `dist/` over HTTPS and proxy `/api` and `/uploads/avatars` to the Express backend (`127.0.0.1:5000`). **Never** expose `backend/private_uploads/` in Nginx.

```nginx
server {
    listen 443 ssl http2;
    server_name app.yourdomain.com;

    root /var/www/gocoolie/dist;
    index index.html;

    # Never cache service worker or manifest aggressively
    location = /sw.js {
        add_header Cache-Control "no-cache, no-store, must-revalidate";
    }
    location = /manifest.json {
        add_header Content-Type application/manifest+json;
        add_header Cache-Control "no-cache";
    }

    # Proxy API & public avatars to Express backend
    location /api/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /uploads/avatars/ {
        proxy_pass http://127.0.0.1:5000;
    }

    # SPA fallback for React Router routes (/login, /customer/home, /worker/dashboard, /admin/login)
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

---

## 6. Verification Checklist Before Launch

- `GET /api/health` returns `200 OK` with `"database": "connected"`.
- Direct request to `/uploads/documents/...` returns `404` (private docs are accessible only via `/api/documents/:id/signed-url` + `/api/documents/:id/file` for the owning worker or admin).
- Supabase **Authentication → URL Configuration** includes your production `Site URL` and `https://app.yourdomain.com/**` in **Redirect URLs**.
- PWA icons (`/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/maskable-512.png`) and `/sw.js` load with `200 OK` and authenticated `/api/*` responses are never cached by the service worker.
