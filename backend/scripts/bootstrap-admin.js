import bcrypt from 'bcryptjs';
import { env, validateEnvConfig } from '../config/env.js';
import { query, verifyDbConnection, pool } from '../config/db.js';

async function bootstrapAdmin() {
  validateEnvConfig(process.env);
  await verifyDbConnection();

  const email = env.adminSeed.email;
  const password = env.adminSeed.password;
  const name = env.adminSeed.name;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Valid ADMIN_EMAIL environment variable is required');
  }
  if (!password || password.length < 12) {
    throw new Error('ADMIN_PASSWORD environment variable must be at least 12 characters');
  }

  const existing = await query('SELECT id FROM admin_users WHERE email = ? LIMIT 1', [email]);
  if (existing.length) {
    console.log(`[Bootstrap] Admin account already exists for ${email}`);
    return;
  }

  const hash = await bcrypt.hash(password, 12);
  await query(
    'INSERT INTO admin_users (email, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
    [email, hash, name, 'SUPER_ADMIN']
  );
  console.log(`[Bootstrap] Created SUPER_ADMIN account for ${email}`);
}

bootstrapAdmin()
  .catch((err) => {
    console.error('[Bootstrap] Failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
