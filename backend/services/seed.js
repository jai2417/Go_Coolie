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

export async function ensureSeedData() {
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
