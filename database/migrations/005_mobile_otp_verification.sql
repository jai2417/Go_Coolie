-- GoCoolie Migration 005: Backend mobile OTP verification
-- Purpose-bound OTP challenges (register / login / verify_mobile / reset_password) with
-- HMAC-hashed codes, per-phone & per-IP rate limits, expiry and single-use consumption.
--
-- Safe to re-run (idempotent) on MariaDB / XAMPP.
-- The backend also applies these changes automatically on startup (backend/services/seed.js),
-- so on MySQL 8 (which lacks ADD COLUMN IF NOT EXISTS) you can simply start the API instead.

USE gocoolie;

CREATE TABLE IF NOT EXISTS otp_challenges (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  purpose VARCHAR(32) NOT NULL DEFAULT 'login',
  role ENUM('customer','worker') NOT NULL,
  phone VARCHAR(20) NOT NULL,
  user_id INT UNSIGNED NULL,
  provider VARCHAR(32) NOT NULL DEFAULT 'local',
  code_hash VARCHAR(64) NULL,
  ip_address VARCHAR(64) NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 5,
  expires_at DATETIME NOT NULL,
  verified_at DATETIME NULL,
  consumed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_otp_ip_created (ip_address, created_at),
  INDEX idx_otp_expires (expires_at)
) ENGINE=InnoDB;

ALTER TABLE otp_challenges
  ADD COLUMN IF NOT EXISTS purpose VARCHAR(32) NOT NULL DEFAULT 'login' AFTER id,
  ADD COLUMN IF NOT EXISTS user_id INT UNSIGNED NULL AFTER phone,
  ADD COLUMN IF NOT EXISTS provider VARCHAR(32) NOT NULL DEFAULT 'local' AFTER user_id,
  ADD COLUMN IF NOT EXISTS verified_at DATETIME NULL AFTER expires_at;

ALTER TABLE otp_challenges
  MODIFY COLUMN code_hash VARCHAR(64) NULL;

CREATE INDEX IF NOT EXISTS idx_otp_lookup
  ON otp_challenges (purpose, role, phone, id);

CREATE INDEX IF NOT EXISTS idx_otp_phone_created
  ON otp_challenges (phone, created_at);
