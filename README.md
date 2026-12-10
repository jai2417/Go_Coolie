# Go Coolie — Hyperlocal Home Services Marketplace

Full-stack React 19 + TypeScript + Vite + Tailwind CSS + Express + MySQL (XAMPP/MariaDB) + Supabase Auth + Leaflet application.

## Project Structure

- `src/` — React + TypeScript frontend (Customer Portal, Worker/Partner Portal, Protected Admin Portal)
- `backend/` — Express REST API, magic-byte validated uploads, private KYC document streaming, DB-backed OTP, Razorpay webhook handler, MySQL (`mysql2`) persistence
- `database/schema.sql` — Full MySQL / MariaDB schema (`utf8mb4_unicode_ci`, InnoDB)
- `database/migrations/` — Idempotent incremental SQL migrations
- `public/` — PWA `manifest.json`, `sw.js`, `favicon.svg`, and PNG icons (`public/icons/`)
- `docs/DEPLOY.md` — Production deployment, HTTPS/Nginx, provider setup, and security checklist

## Prerequisites

- Node.js (v20+ LTS)
- XAMPP (MySQL / MariaDB running on port `3306`)

## Local Setup & Run

1. **Database (XAMPP MySQL):**
   Import `database/schema.sql` into MySQL (`gocoolie`). If upgrading an older local database, apply files in `database/migrations/` in order.

2. **Environment:**
   Copy `.env.example` to `.env` (and configure `backend/.env` for backend-only secrets). Never commit `.env` files.
   - For local Phone OTP testing without an SMS gateway, set `ALLOW_DEV_OTP=true` in `backend/.env` (forbidden when `NODE_ENV=production`).

3. **Install Dependencies:**
   ```bash
   npm install
   npm --prefix backend install
   ```

4. **Bootstrap Initial Admin (one-time):**
   ```bash
   ADMIN_EMAIL=admin@gocoolie.in ADMIN_PASSWORD="your-strong-12+-char-password" npm --prefix backend run bootstrap:admin
   ```

5. **Start Backend API (port 5000):**
   ```bash
   npm run start:backend
   ```

6. **Start Frontend Dev Server (port 5173):**
   ```bash
   npm run dev
   ```

## Quality & Security Checks

- Frontend build & typecheck: `npm run build`
- Frontend lint: `npm run lint`
- Backend security & authorization tests: `npm --prefix backend test`
