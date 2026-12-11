import bcrypt from 'bcryptjs';
import { env, validateEnvConfig } from '../config/env.js';
import { query, verifyDbConnection, pool } from '../config/db.js';

async function resetAdminPassword() {
  validateEnvConfig(process.env);
  await verifyDbConnection();

  const email = env.adminSeed.email;
  const password = env.adminSeed.password;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Valid ADMIN_EMAIL environment variable is required');
  }
  if (!password || password.length < 12) {
    throw new Error('ADMIN_PASSWORD environment variable must be at least 12 characters');
  }

  const existing = await query('SELECT id FROM admin_users WHERE email = ? LIMIT 1', [email]);
  if (!existing.length) {
    throw new Error(`No admin account found for ${email}. Run npm run bootstrap:admin first.`);
  }

  const hash = await bcrypt.hash(password, 12);
  await query('UPDATE admin_users SET password_hash = ? WHERE id = ?', [hash, existing[0].id]);
  console.log(`[Admin Reset] Updated password for ${email}`);
}

resetAdminPassword()
  .catch((err) => {
    console.error('[Admin Reset] Failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
