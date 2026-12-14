# Legacy Integration: MSG91 Phone OTP

- **Previous Provider:** MSG91 (OTP Widget + Server REST OTP API)
- **Purpose:** Phone OTP authentication, profile mobile verification, and mobile password reset
- **Status:** Disabled / Archived
- **Reason for Deprecation:** Not currently reliable enough for production use; replaced by **Supabase Auth + Twilio Verify**
- **Migration Date:** 2026-12-11

## Previous Integration Architecture

1. **Client-Side OTP Widget (`src/lib/msg91Sdk.ts`, `src/components/MobileOtpVerifier.tsx`, `src/pages/AuthPage.tsx`)**
   - Dynamically loaded external scripts from `https://verify.msg91.com/otp-provider.js` and `https://verify.phone91.com/otp-provider.js`.
   - Invoked `window.initSendOTP({ widgetId, tokenAuth, identifier })` for shadow-DOM OTP verification and returned an access token to the Express backend.
2. **Backend Widget Verification (`backend/services/msg91Widget.js`, `backend/routes/otp.routes.js`)**
   - Issued pending challenge rows in MySQL (`mobile_verification_challenges`) with IP/phone rate limits.
   - Verified widget access tokens server-side via `POST https://control.msg91.com/api/v5/widget/verifyAccessToken` using `MSG91_AUTHKEY`.
   - Recorded token SHA-256 hashes in `verified_msg91_tokens` for replay protection.
3. **Custom SMS OTP API (`backend/services/otp.js`, `/api/auth/send-otp`, `/api/auth/verify-otp`)**
   - Generated 6-digit codes on the Express backend, stored HMAC hashes in MySQL (`otp_challenges`), and sent SMS via `https://control.msg91.com/api/v5/otp` using `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`.

## Required Credential Categories (Placeholders Only)

Never commit live credentials. Previously used credential categories:

- `VITE_MSG91_WIDGET_ID=<REDACTED_MSG91_WIDGET_ID>`
- `VITE_MSG91_CLIENT_TOKEN=<REDACTED_MSG91_CLIENT_TOKEN>`
- `MSG91_WIDGET_ID=<REDACTED_MSG91_WIDGET_ID>`
- `MSG91_WIDGET_TOKEN=<REDACTED_MSG91_WIDGET_TOKEN>`
- `MSG91_AUTHKEY=<REDACTED_MSG91_AUTHKEY>`
- `MSG91_TEMPLATE_ID=<REDACTED_MSG91_TEMPLATE_ID>`

> **Security Notice:** Any previously disclosed MSG91 auth keys or client widget tokens must be rotated in the MSG91 dashboard before any future reactivation.

## Archived Sanitized References

Sanitized copies (with all credentials removed/placeholderized) are stored under:
- `archive/legacy-integrations/msg91/msg91Sdk.ts`
- `archive/legacy-integrations/msg91/msg91Widget.js`
- `archive/legacy-integrations/msg91/otp.routes.js`
- `archive/legacy-integrations/msg91/otp.js`

## Future Reactivation Steps (If Ever Required)

1. Rotate all MSG91 keys/tokens in the MSG91 Console and approve DLT templates.
2. Restore or adapt the archived services behind a clean provider abstraction (do not re-enable alongside Supabase Twilio Verify without an explicit provider toggle).
3. Re-add sanitized environment variables to `.env.example` and configure secret values exclusively via deployment environment secrets.
4. Re-verify end-to-end OTP delivery, rate limiting, and replay protection tests before enabling.
