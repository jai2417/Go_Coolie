-- GoCoolie Phone.Email Verification Migration
-- Safe to re-run (idempotent) on MariaDB / MySQL.

USE gocoolie;

-- 1. Store country code alongside phone, mobile_verified, and mobile_verified_at
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS phone_country_code VARCHAR(10) NOT NULL DEFAULT '+91' AFTER phone;

ALTER TABLE workers
  ADD COLUMN IF NOT EXISTS phone_country_code VARCHAR(10) NOT NULL DEFAULT '+91' AFTER phone;

-- 2. Replay protection for Phone.Email user_json_url callbacks (SHA-256 hash only)
CREATE TABLE IF NOT EXISTS verified_phone_email_urls (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  url_hash CHAR(64) NOT NULL UNIQUE,
  role ENUM('customer','worker') NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  country_code VARCHAR(10) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  verified_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_vpeu_user (role, user_id)
) ENGINE=InnoDB;
