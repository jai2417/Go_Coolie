# Go Coolie — Hyperlocal Home Services Marketplace

Full-stack React 19 + TypeScript + Vite + Tailwind CSS + Express + MySQL (XAMPP/MariaDB) + Leaflet application, with optional Supabase Auth (Google sign-in / email recovery).

## Project Structure

- `src/` — React + TypeScript frontend (Customer Portal, Worker/Partner Portal, Protected Admin Portal)
- `backend/` — Express REST API, mobile OTP service, request dispatch, magic-byte validated uploads, private KYC document streaming, Razorpay webhook handler, MySQL (`mysql2`) persistence
- `database/schema.sql` — Full MySQL / MariaDB schema (`utf8mb4_unicode_ci`, InnoDB)
- `database/migrations/` — Idempotent incremental SQL migrations
- `public/` — PWA `manifest.json`, `sw.js`, `favicon.svg`, and PNG icons (`public/icons/`)
- `docs/DEPLOY.md` — Production deployment, HTTPS/Nginx, provider setup, and security checklist

## Prerequisites

- Node.js (v20+ LTS)
- XAMPP (MySQL / MariaDB running on port `3306`)

## Local Setup & Run

1. **Database (XAMPP MySQL):**
   Import `database/schema.sql` into MySQL (`gocoolie`). If upgrading an older local database, apply the files in `database/migrations/` in order — the API also applies the mobile-OTP changes (migration `005`) automatically when it starts.

2. **Environment:**
   Copy `.env.example` to `.env` (and optionally `backend/.env` for backend-only secrets). Never commit `.env` files.
   The example already contains `ALLOW_DEV_OTP=true`, so mobile OTP works locally without an SMS account (see below).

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
   The startup log shows which mobile OTP provider is active.

6. **Start Frontend Dev Server (port 5173):**
   ```bash
   npm run dev
   ```

## Mobile OTP Verification

Every customer and worker verifies a 10-digit Indian mobile number (+91) with a one-time code. It is used for:

| Flow | Where | API |
| --- | --- | --- |
| Sign up (phone only, or email + password + phone) | `/login/customer`, `/login/worker` → *Create account* | `POST /api/otp/send` (`purpose: register`) → `POST /api/otp/register` |
| Passwordless sign-in | *Phone OTP* tab | `purpose: login` → `POST /api/otp/login` |
| Verify / change the account's number | `/verify-mobile`, Profile pages | `purpose: verify_mobile` → `POST /api/otp/verify-mobile` |
| Forgot password | *Forgot password?* → *Mobile OTP* | `purpose: reset_password` → `POST /api/otp/reset-password` |

How it is protected:
- Codes are random, stored only as an HMAC-SHA256 hash, expire after 5 minutes and can be used once.
- Each code is bound to its purpose, role and number (and to the signed-in account for `verify_mobile`), so a sign-in code can never reset a password.
- 5 wrong attempts burn the code; sends are limited per number (30 s cooldown, 5 per hour) and per IP (the hourly/IP caps are relaxed in dev mode, where no SMS is sent).
- Sign-in and password reset only work for numbers that the account itself verified. A number typed into a profile but never verified is released automatically when its real owner verifies it.

### Choosing the SMS provider (`.env`)

| Setting | Use |
| --- | --- |
| `ALLOW_DEV_OTP=true` | Local development. No SMS is sent; the code is printed in the backend console and shown in a yellow "Development mode" box in the app. Refused when `NODE_ENV=production`. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | Real SMS through **Twilio Verify** (create a Verify Service in the Twilio Console; keep its code length equal to `OTP_LENGTH`, default 6). |
| `FAST2SMS_API_KEY` | Real SMS through the **Fast2SMS** OTP route (India). |
| `OTP_PROVIDER=supabase` | Keep the older browser-side Supabase phone OTP flow (Twilio configured inside the Supabase Dashboard). |

Set `OTP_PROVIDER` (`twilio_verify`, `fast2sms`, `dev`, `supabase`) to force one; otherwise the first configured option is used in the order shown. Changes to `.env` need an API restart.

## How Customer Requests Reach Workers

When a customer submits a request (`POST /api/bookings`):

- **Direct request** (customer picked a worker): only that worker is notified, even if they are offline. If they decline, the request is automatically re-broadcast to other nearby workers (never back to them).
- **Broadcast request**: every worker who matches **all** of these is notified instantly and sees it on their dashboard:
  1. mobile number verified,
  2. **approved by an admin** (Admin portal → *Workers & Verification* → Approve),
  3. toggled **Online**,
  4. offers the service (primary profession, an offered service, or "Other / handyman"),
  5. the request location is inside the worker's service radius (default 5 km; set in Profile).

The customer sees how many nearby workers received the request, and the worker dashboard shows a **Request delivery** panel listing any missing step (plus how many requests are already waiting nearby). Workers get a chime and, if enabled, a browser pop-up for every new request. Workers who come online later still see open requests that match them.

> Testing locally? Create an admin (step 4), sign in at `/admin/login`, open **Workers & Verification** and approve your test worker, then switch the worker **Online** and make sure the worker's service location/radius covers the customer's map pin.

## Quality & Security Checks

- Frontend build & typecheck: `npm run build`
- Frontend lint: `npm run lint`
- Backend tests: `npm --prefix backend test`
  - Live API tests run when the API is listening on `http://localhost:5000` (the OTP journeys additionally need `ALLOW_DEV_OTP=true`); otherwise they are skipped.
