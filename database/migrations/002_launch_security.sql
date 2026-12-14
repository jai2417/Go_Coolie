-- GoCoolie Launch Security & Integrity Migration
-- Safe to re-run (idempotent) on MariaDB / MySQL.

USE gocoolie;

-- 1. Shared DB-backed OTP challenges (multi-instance safe, hashed codes, attempt & rate tracking)
CREATE TABLE IF NOT EXISTS otp_challenges (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  role ENUM('customer','worker') NOT NULL,
  phone VARCHAR(20) NOT NULL,
  code_hash VARCHAR(64) NOT NULL,
  ip_address VARCHAR(64) NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 5,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_otp_role_phone_created (role, phone, created_at),
  INDEX idx_otp_ip_created (ip_address, created_at),
  INDEX idx_otp_expires (expires_at)
) ENGINE=InnoDB;

-- 2. Payment webhook idempotency & audit log
CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider VARCHAR(32) NOT NULL,
  event_id VARCHAR(128) NOT NULL UNIQUE,
  event_type VARCHAR(64) NOT NULL,
  customer_id INT UNSIGNED NULL,
  booking_id INT UNSIGNED NULL,
  amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  transaction_ref VARCHAR(128) NULL,
  status VARCHAR(32) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pwe_tx_ref (transaction_ref),
  INDEX idx_pwe_booking (booking_id)
) ENGINE=InnoDB;

-- 3. Idempotent external reference on wallet transactions
ALTER TABLE wallet_transactions
  ADD COLUMN IF NOT EXISTS external_ref VARCHAR(128) NULL AFTER description;

ALTER TABLE wallet_transactions
  ADD UNIQUE INDEX IF NOT EXISTS uq_wt_external_ref (external_ref);

-- 4. Accurate payment states, uniqueness per booking, and confirmation timestamps
ALTER TABLE payments
  MODIFY COLUMN status ENUM('PENDING','AWAITING_CONFIRMATION','COMPLETED','FAILED','REFUNDED') NOT NULL DEFAULT 'PENDING';

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP NULL AFTER transaction_ref;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS confirmed_by_worker_at TIMESTAMP NULL AFTER paid_at;

ALTER TABLE payments
  ADD UNIQUE INDEX IF NOT EXISTS uq_payments_booking (booking_id);
