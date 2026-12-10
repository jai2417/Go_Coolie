-- GoCoolie MSG91 OTP Widget Mobile Verification Migration
-- Safe to re-run (idempotent) on MariaDB / MySQL.

USE gocoolie;

-- 1. Track verified mobile state and timestamp on customers & workers (preserving existing phone column)
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS mobile_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER phone,
  ADD COLUMN IF NOT EXISTS mobile_verified_at TIMESTAMP NULL AFTER mobile_verified;

ALTER TABLE workers
  ADD COLUMN IF NOT EXISTS mobile_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER phone,
  ADD COLUMN IF NOT EXISTS mobile_verified_at TIMESTAMP NULL AFTER mobile_verified;

-- 2. Server-side pending mobile verification challenges (binds authenticated user + phone + rate limits)
CREATE TABLE IF NOT EXISTS mobile_verification_challenges (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  role ENUM('customer','worker') NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  phone VARCHAR(20) NOT NULL,
  ip_address VARCHAR(64) NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 5,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mvc_user_created (role, user_id, created_at),
  INDEX idx_mvc_phone_created (phone, created_at),
  INDEX idx_mvc_ip_created (ip_address, created_at)
) ENGINE=InnoDB;

-- 3. Replay protection for MSG91 widget access tokens (stores SHA-256 hash only)
CREATE TABLE IF NOT EXISTS verified_msg91_tokens (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  role ENUM('customer','worker') NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  phone VARCHAR(20) NOT NULL,
  verified_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_vmt_user (role, user_id)
) ENGINE=InnoDB;
