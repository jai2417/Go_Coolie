-- GoCoolie XAMPP MySQL / MariaDB Incremental Upgrade Migration
-- Safe to re-run (idempotent) on an existing `gocoolie` database.

USE gocoolie;

-- 1. Add location_updated_at to workers (only if missing) and optimize discovery index
ALTER TABLE workers
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMP NULL AFTER longitude;

CREATE INDEX IF NOT EXISTS idx_workers_discover
  ON workers (is_active, is_available, verification_status, primary_service_slug);

-- 2. Add missing booking & document lookup indexes
CREATE INDEX IF NOT EXISTS idx_bookings_scheduled
  ON bookings (scheduled_at, status);

CREATE INDEX IF NOT EXISTS idx_bookings_created
  ON bookings (created_at);

CREATE INDEX IF NOT EXISTS idx_worker_docs_worker_status
  ON worker_documents (worker_id, status);

-- 3. Enforce rating bounds (1..5) on reviews
ALTER TABLE reviews
  ADD CONSTRAINT IF NOT EXISTS chk_reviews_rating_range CHECK (rating BETWEEN 1 AND 5);

-- 4. Many-to-many Worker <-> Services with per-service quoted rate & skills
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

-- 5. Worker Availability Slots (specific date or recurring weekday)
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

-- 6. In-app Notifications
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

-- 7. Ensure all 13 core service categories exist with clean UTF-8 icons
INSERT INTO services (slug, name, icon, description, sort_order) VALUES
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
  ('other', 'Other Household Services', '🛠️', 'Custom household repairs & handyman assistance', 13)
ON DUPLICATE KEY UPDATE
  sort_order = VALUES(sort_order);

-- 8. Backfill worker_services from existing workers' primary_service_slug
INSERT IGNORE INTO worker_services (worker_id, service_id, quoted_rate, is_active)
SELECT w.id, s.id, w.hourly_rate, 1
FROM workers w
JOIN services s ON s.slug = w.primary_service_slug;
