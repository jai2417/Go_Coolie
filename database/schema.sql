-- GoCoolie Hyperlocal Home Services Marketplace
-- MySQL / MariaDB Schema (XAMPP Compatible)

CREATE DATABASE IF NOT EXISTS gocoolie
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE gocoolie;

-- 1. Service Categories
CREATE TABLE IF NOT EXISTS services (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  icon VARCHAR(16) NOT NULL DEFAULT '🔧',
  description VARCHAR(255) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. Customers
CREATE TABLE IF NOT EXISTS customers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  supabase_uid VARCHAR(128) NULL UNIQUE,
  email VARCHAR(191) NULL UNIQUE,
  password_hash VARCHAR(255) NULL,
  full_name VARCHAR(120) NOT NULL,
  phone_country_code VARCHAR(10) NOT NULL DEFAULT '+91',
  phone VARCHAR(20) NULL UNIQUE,
  mobile_verified TINYINT(1) NOT NULL DEFAULT 0,
  mobile_verified_at TIMESTAMP NULL,
  gender ENUM('Male','Female','Other','Prefer not to say') NULL,
  age TINYINT UNSIGNED NULL,
  avatar_url VARCHAR(512) NULL,
  default_address VARCHAR(255) NULL,
  latitude DECIMAL(10, 7) NULL,
  longitude DECIMAL(10, 7) NULL,
  wallet_balance DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_customers_phone (phone),
  INDEX idx_customers_email (email)
) ENGINE=InnoDB;

-- 3. Customer Saved Addresses
CREATE TABLE IF NOT EXISTS customer_addresses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  label VARCHAR(60) NOT NULL DEFAULT 'Home',
  address_line VARCHAR(255) NOT NULL,
  latitude DECIMAL(10, 7) NULL,
  longitude DECIMAL(10, 7) NULL,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_customer_addresses_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  INDEX idx_customer_addresses_cust (customer_id)
) ENGINE=InnoDB;

-- 4. Workers / Partners
CREATE TABLE IF NOT EXISTS workers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  supabase_uid VARCHAR(128) NULL UNIQUE,
  email VARCHAR(191) NULL UNIQUE,
  password_hash VARCHAR(255) NULL,
  full_name VARCHAR(120) NOT NULL,
  phone_country_code VARCHAR(10) NOT NULL DEFAULT '+91',
  phone VARCHAR(20) NULL UNIQUE,
  mobile_verified TINYINT(1) NOT NULL DEFAULT 0,
  mobile_verified_at TIMESTAMP NULL,
  dob DATE NULL,
  gender ENUM('Male','Female','Other','Prefer not to say') NULL,
  city_area VARCHAR(160) NULL,
  primary_service_slug VARCHAR(64) NOT NULL DEFAULT 'other',
  custom_profession VARCHAR(120) NULL,
  experience_level ENUM('Beginner','Skilled','Expert') NOT NULL DEFAULT 'Skilled',
  experience_years TINYINT UNSIGNED NOT NULL DEFAULT 1,
  service_radius_km TINYINT UNSIGNED NOT NULL DEFAULT 5,
  home_address VARCHAR(255) NULL,
  latitude DECIMAL(10, 7) NULL,
  longitude DECIMAL(10, 7) NULL,
  location_updated_at TIMESTAMP NULL,
  bio VARCHAR(500) NULL,
  hourly_rate DECIMAL(10, 2) NOT NULL DEFAULT 350.00,
  upi_id VARCHAR(120) NULL,
  avatar_url VARCHAR(512) NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 0,
  verification_status ENUM('PENDING','APPROVED','REJECTED','NEEDS_RESUBMISSION') NOT NULL DEFAULT 'PENDING',
  verification_note VARCHAR(255) NULL,
  rating_avg DECIMAL(3, 2) NOT NULL DEFAULT 0.00,
  total_jobs INT UNSIGNED NOT NULL DEFAULT 0,
  trust_points INT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_workers_service (primary_service_slug),
  INDEX idx_workers_avail_verify (is_available, verification_status),
  INDEX idx_workers_discover (is_active, is_available, verification_status, primary_service_slug),
  INDEX idx_workers_geo (latitude, longitude)
) ENGINE=InnoDB;

-- 4b. Worker Services (Many-to-Many with per-service quoted rate)
CREATE TABLE IF NOT EXISTS worker_services (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  worker_id INT UNSIGNED NOT NULL,
  service_id INT UNSIGNED NOT NULL,
  skills VARCHAR(255) NULL,
  quoted_rate DECIMAL(10, 2) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ws_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
  CONSTRAINT fk_ws_service
    FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE,
  UNIQUE KEY uq_worker_service (worker_id, service_id),
  INDEX idx_ws_service_active (service_id, is_active)
) ENGINE=InnoDB;

-- 4c. Worker Availability Slots
CREATE TABLE IF NOT EXISTS worker_availability (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  worker_id INT UNSIGNED NOT NULL,
  available_date DATE NULL,
  weekday TINYINT UNSIGNED NULL COMMENT '0=Sun .. 6=Sat for recurring weekly slots',
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_wa_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
  INDEX idx_wa_worker_slot (worker_id, available_date, weekday, is_available)
) ENGINE=InnoDB;

-- 5. Worker Documents
CREATE TABLE IF NOT EXISTS worker_documents (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  worker_id INT UNSIGNED NOT NULL,
  doc_type ENUM('AADHAAR_FRONT','AADHAAR_BACK','SELFIE_WITH_ID','EXPERIENCE_CERT','SKILL_PROOF') NOT NULL,
  file_url VARCHAR(512) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  status ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  rejection_reason VARCHAR(255) NULL,
  reviewed_by INT UNSIGNED NULL,
  reviewed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_worker_documents_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
  UNIQUE KEY uq_worker_doc_type (worker_id, doc_type),
  INDEX idx_worker_docs_status (status),
  INDEX idx_worker_docs_worker_status (worker_id, status)
) ENGINE=InnoDB;

-- 6. Bookings (Strict Lifecycle: REQUESTED -> ACCEPTED -> ACTIVE -> COMPLETED | CANCELLED_BY_CUSTOMER | CANCELLED_BY_WORKER)
CREATE TABLE IF NOT EXISTS bookings (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  worker_id INT UNSIGNED NULL,
  service_slug VARCHAR(64) NOT NULL,
  custom_service VARCHAR(120) NULL,
  problem_description TEXT NOT NULL,
  notes VARCHAR(500) NULL,
  scheduled_type ENUM('NOW','SCHEDULED') NOT NULL DEFAULT 'NOW',
  scheduled_at DATETIME NULL,
  address_text VARCHAR(255) NOT NULL,
  customer_lat DECIMAL(10, 7) NULL,
  customer_lng DECIMAL(10, 7) NULL,
  status ENUM('REQUESTED','ACCEPTED','ACTIVE','COMPLETED','CANCELLED_BY_CUSTOMER','CANCELLED_BY_WORKER') NOT NULL DEFAULT 'REQUESTED',
  arrival_code VARCHAR(8) NULL,
  worker_started_at DATETIME NULL,
  worker_completed_at DATETIME NULL,
  duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  quoted_amount DECIMAL(10, 2) NULL,
  parts_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  discount_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  bill_notes VARCHAR(255) NULL,
  additional_charges DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  additional_charges_note VARCHAR(255) NULL,
  additional_charges_approved TINYINT(1) NOT NULL DEFAULT 0,
  total_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  cancel_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_bookings_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT fk_bookings_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
  INDEX idx_bookings_customer_status (customer_id, status),
  INDEX idx_bookings_worker_status (worker_id, status),
  INDEX idx_bookings_service_status (service_slug, status),
  INDEX idx_bookings_scheduled (scheduled_at, status),
  INDEX idx_bookings_created (created_at)
) ENGINE=InnoDB;

-- 7. Booking Status History
CREATE TABLE IF NOT EXISTS booking_status_history (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id INT UNSIGNED NOT NULL,
  from_status VARCHAR(32) NULL,
  to_status VARCHAR(32) NOT NULL,
  changed_by_role ENUM('CUSTOMER','WORKER','ADMIN','SYSTEM') NOT NULL,
  changed_by_id INT UNSIGNED NULL,
  note VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_bsh_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  INDEX idx_bsh_booking (booking_id)
) ENGINE=InnoDB;

-- 8. Worker Quotations
CREATE TABLE IF NOT EXISTS worker_quotations (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id INT UNSIGNED NOT NULL,
  worker_id INT UNSIGNED NOT NULL,
  labor_rate DECIMAL(10, 2) NOT NULL,
  estimated_total DECIMAL(10, 2) NOT NULL,
  parts_estimate DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  notes VARCHAR(300) NULL,
  status ENUM('PENDING','ACCEPTED','REJECTED') NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_wq_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  CONSTRAINT fk_wq_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
  UNIQUE KEY uq_booking_worker_quote (booking_id, worker_id),
  INDEX idx_wq_booking (booking_id)
) ENGINE=InnoDB;

-- 9. Messages (Customer <-> Worker per booking)
CREATE TABLE IF NOT EXISTS messages (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id INT UNSIGNED NOT NULL,
  sender_role ENUM('CUSTOMER','WORKER','ADMIN') NOT NULL,
  sender_id INT UNSIGNED NOT NULL,
  message_text TEXT NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_messages_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  INDEX idx_messages_booking (booking_id, created_at)
) ENGINE=InnoDB;

-- 10. Payments
CREATE TABLE IF NOT EXISTS payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id INT UNSIGNED NOT NULL,
  customer_id INT UNSIGNED NOT NULL,
  worker_id INT UNSIGNED NULL,
  amount DECIMAL(10, 2) NOT NULL,
  commission_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  net_worker_amount DECIMAL(10, 2) NOT NULL,
  method ENUM('CASH','UPI','WALLET','CARD') NOT NULL DEFAULT 'CASH',
  status ENUM('PENDING','AWAITING_CONFIRMATION','COMPLETED','FAILED','REFUNDED') NOT NULL DEFAULT 'PENDING',
  transaction_ref VARCHAR(120) NULL,
  paid_at TIMESTAMP NULL,
  confirmed_by_worker_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_payments_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  CONSTRAINT fk_payments_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT fk_payments_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
  UNIQUE KEY uq_payments_booking (booking_id),
  INDEX idx_payments_booking (booking_id)
) ENGINE=InnoDB;

-- 11. Wallet Transactions
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  amount DECIMAL(10, 2) NOT NULL,
  type ENUM('CREDIT','DEBIT') NOT NULL,
  description VARCHAR(255) NOT NULL,
  external_ref VARCHAR(128) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_wt_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  UNIQUE KEY uq_wt_external_ref (external_ref),
  INDEX idx_wt_customer (customer_id)
) ENGINE=InnoDB;

-- 12. Reviews
CREATE TABLE IF NOT EXISTS reviews (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id INT UNSIGNED NOT NULL UNIQUE,
  customer_id INT UNSIGNED NOT NULL,
  worker_id INT UNSIGNED NOT NULL,
  rating TINYINT UNSIGNED NOT NULL,
  tags_json TEXT NULL,
  comment TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_reviews_rating_range CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT fk_reviews_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_worker
    FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
  INDEX idx_reviews_worker (worker_id)
) ENGINE=InnoDB;

-- 13. Complaints / Disputes
CREATE TABLE IF NOT EXISTS complaints (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id INT UNSIGNED NULL,
  raised_by_role ENUM('CUSTOMER','WORKER') NOT NULL,
  raised_by_id INT UNSIGNED NOT NULL,
  subject VARCHAR(160) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('OPEN','IN_REVIEW','RESOLVED','DISMISSED') NOT NULL DEFAULT 'OPEN',
  admin_notes TEXT NULL,
  resolved_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_complaints_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE SET NULL,
  INDEX idx_complaints_status (status)
) ENGINE=InnoDB;

-- 14. Admin Users (Isolated from Customer/Worker registration)
CREATE TABLE IF NOT EXISTS admin_users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(191) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  role ENUM('SUPER_ADMIN','MODERATOR') NOT NULL DEFAULT 'SUPER_ADMIN',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 15. Platform Settings (Commission & Configuration)
CREATE TABLE IF NOT EXISTS platform_settings (
  setting_key VARCHAR(64) PRIMARY KEY,
  setting_value VARCHAR(255) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Seed Core Household Services
INSERT IGNORE INTO services (slug, name, icon, description, sort_order) VALUES
  ('ac', 'AC Repair', '❄️', 'AC installation, gas refill, cooling diagnostics & servicing', 1),
  ('plumb', 'Plumbing', '🔧', 'Leak repairs, pipe fitting, tap replacement & drainage', 2),
  ('elec', 'Electrical Work', '⚡', 'Wiring, switchboard, inverter, fan & appliance electricals', 3),
  ('wash', 'Washing Machine Repair', '🫧', 'Front-load, top-load, drum & motor servicing', 4),
  ('clean', 'House Cleaning', '🧹', 'Deep home cleaning, kitchen, bathroom & sofa sanitization', 5),
  ('cook', 'Cooking', '🍳', 'Home-style daily meal preparation & event cooking', 6),
  ('carp', 'Carpentry', '🪚', 'Furniture repair, hinges, doors, shelves & woodwork', 7),
  ('paint', 'Painting', '🎨', 'Interior/exterior wall painting, waterproofing & touch-ups', 8),
  ('pest', 'Pest Control', '🐛', 'Cockroach, termite, mosquito & general pest treatment', 9),
  ('maid', 'Maid Services', '🧼', 'Daily housekeeping, dishwashing, laundry & floor care', 10),
  ('appliance', 'Appliance Repair', '🔌', 'Fridge, microwave, geyser, RO purifier & home appliances', 11),
  ('garden', 'Gardening', '🌿', 'Lawn mowing, plant care, pruning & balcony garden setup', 12),
  ('other', 'Other Household Services', '🛠️', 'Custom household repairs & handyman assistance', 13);

INSERT IGNORE INTO platform_settings (setting_key, setting_value) VALUES
  ('commission_percent', '0'),
  ('default_search_radius_km', '10');

-- 16. In-App Notifications
CREATE TABLE IF NOT EXISTS notifications (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  recipient_role ENUM('CUSTOMER','WORKER','ADMIN') NOT NULL,
  recipient_id INT UNSIGNED NOT NULL,
  booking_id INT UNSIGNED NULL,
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  read_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notifications_booking
    FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE SET NULL,
  INDEX idx_notif_recipient (recipient_role, recipient_id, read_at, created_at)
) ENGINE=InnoDB;

-- 17. Mobile OTP Challenges (purpose-bound, HMAC-hashed codes, rate limits, expiry, single-use)
--     purpose: register | login | verify_mobile | reset_password
--     code_hash is NULL for Twilio Verify until the code is approved (Twilio holds the code)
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
  INDEX idx_otp_lookup (purpose, role, phone, id),
  INDEX idx_otp_phone_created (phone, created_at),
  INDEX idx_otp_role_phone_created (role, phone, created_at),
  INDEX idx_otp_ip_created (ip_address, created_at),
  INDEX idx_otp_expires (expires_at)
) ENGINE=InnoDB;

-- 18. Payment Webhook Events (Idempotency & audit log)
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

-- 19. MSG91 Widget Pending Mobile Verification Challenges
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

-- 20. Replay Protection for Verified MSG91 Widget Tokens (SHA-256 hash only)
CREATE TABLE IF NOT EXISTS verified_msg91_tokens (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  role ENUM('customer','worker') NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  phone VARCHAR(20) NOT NULL,
  verified_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_vmt_user (role, user_id)
) ENGINE=InnoDB;

-- 21. Replay Protection for Phone.Email Verification URLs (SHA-256 hash only)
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
