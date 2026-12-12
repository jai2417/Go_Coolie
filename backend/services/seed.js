import bcrypt from 'bcryptjs';
import { query } from '../config/db.js';
import { env } from '../config/env.js';

const DEFAULT_SERVICE_ICONS = {
  ac: '❄️',
  plumb: '🔧',
  elec: '⚡',
  wash: '🫧',
  clean: '🧹',
  cook: '🍳',
  carp: '🪚',
  paint: '🎨',
  pest: '🐛',
  maid: '🧼',
  appliance: '🔌',
  garden: '🌿',
  other: '🛠️',
};

async function ensureColumn(tableName, columnName, alterSql) {
  const rows = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
     LIMIT 1`,
    [tableName, columnName]
  );
  if (!rows.length) {
    await query(alterSql);
    console.log(`[Schema] Added ${tableName}.${columnName}`);
  }
}

async function ensureIndex(tableName, indexName, createSql) {
  const rows = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
     LIMIT 1`,
    [tableName, indexName]
  );
  if (!rows.length) {
    await query(createSql);
    console.log(`[Schema] Added index ${tableName}.${indexName}`);
  }
}

/**
 * Bring `otp_challenges` up to the purpose-bound OTP layout (same as migration 005).
 * Uses INFORMATION_SCHEMA checks so it works on both MariaDB (XAMPP) and MySQL 8.
 */
async function ensureOtpSchema() {
  await query(`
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
      INDEX idx_otp_ip_created (ip_address, created_at),
      INDEX idx_otp_expires (expires_at)
    ) ENGINE=InnoDB
  `);
  await ensureColumn(
    'otp_challenges',
    'purpose',
    "ALTER TABLE otp_challenges ADD COLUMN purpose VARCHAR(32) NOT NULL DEFAULT 'login' AFTER id"
  );
  await ensureColumn(
    'otp_challenges',
    'user_id',
    'ALTER TABLE otp_challenges ADD COLUMN user_id INT UNSIGNED NULL AFTER phone'
  );
  await ensureColumn(
    'otp_challenges',
    'provider',
    "ALTER TABLE otp_challenges ADD COLUMN provider VARCHAR(32) NOT NULL DEFAULT 'local' AFTER user_id"
  );
  await ensureColumn(
    'otp_challenges',
    'verified_at',
    'ALTER TABLE otp_challenges ADD COLUMN verified_at DATETIME NULL AFTER expires_at'
  );
  const codeHashCol = await query(
    `SELECT IS_NULLABLE AS is_nullable FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'otp_challenges' AND COLUMN_NAME = 'code_hash'
     LIMIT 1`
  );
  if (codeHashCol[0]?.is_nullable === 'NO') {
    // Twilio Verify keeps the code on Twilio's side, so the hash is filled in only after approval
    await query('ALTER TABLE otp_challenges MODIFY COLUMN code_hash VARCHAR(64) NULL');
    console.log('[Schema] otp_challenges.code_hash is now nullable');
  }
  await ensureIndex(
    'otp_challenges',
    'idx_otp_lookup',
    'CREATE INDEX idx_otp_lookup ON otp_challenges (purpose, role, phone, id)'
  );
  await ensureIndex(
    'otp_challenges',
    'idx_otp_phone_created',
    'CREATE INDEX idx_otp_phone_created ON otp_challenges (phone, created_at)'
  );
}

export async function ensureSeedData() {
  await ensureOtpSchema();

  // Ensure billing adjustment columns exist on existing databases
  await ensureColumn(
    'bookings',
    'discount_amount',
    'ALTER TABLE bookings ADD COLUMN discount_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00 AFTER parts_amount'
  );
  await ensureColumn(
    'bookings',
    'bill_notes',
    'ALTER TABLE bookings ADD COLUMN bill_notes VARCHAR(255) NULL AFTER discount_amount'
  );

  // Ensure notifications table exists on older databases
  await query(`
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
    ) ENGINE=InnoDB
  `);

  const existingAdmins = await query('SELECT id FROM admin_users LIMIT 1');
  if (!existingAdmins.length) {
    if (env.adminSeed.email && env.adminSeed.password) {
      if (env.isProduction && env.adminSeed.password.length < 12) {
        throw new Error('ADMIN_PASSWORD must be at least 12 characters in production');
      }
      const hash = await bcrypt.hash(env.adminSeed.password, 12);
      await query(
        'INSERT INTO admin_users (email, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
        [env.adminSeed.email, hash, env.adminSeed.name, 'SUPER_ADMIN']
      );
      console.log(`[Seed] Bootstrapped initial admin account (${env.adminSeed.email})`);
    } else {
      console.warn(
        '[Seed] No admin_users found. Run `npm --prefix backend run bootstrap:admin` with ADMIN_EMAIL & ADMIN_PASSWORD to create an admin.'
      );
    }
  }

  // Repair mojibake service icons caused by non-UTF8 SQL imports
  const services = await query('SELECT id, slug, icon FROM services');
  for (const svc of services) {
    const expected = DEFAULT_SERVICE_ICONS[svc.slug];
    if (expected && (!svc.icon || /[âð\uFFFD]|^\?+$/.test(svc.icon))) {
      await query('UPDATE services SET icon = ? WHERE id = ?', [expected, svc.id]);
    }
  }
}
