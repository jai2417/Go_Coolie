import pg from 'pg';
import { env } from './env.js';

// Parse BIGINT (int8, OID 20) as JS Number to match mysql2's COUNT(*)/id behavior
pg.types.setTypeParser(20, (val) => (val === null ? null : Number(val)));

const sslConfig = env.db.ssl
  ? { rejectUnauthorized: env.db.sslRejectUnauthorized }
  : false;

export const pool = new pg.Pool(
  env.db.connectionString
    ? {
        connectionString: env.db.connectionString,
        max: env.db.connectionLimit,
        ssl: sslConfig,
      }
    : {
        host: env.db.host,
        port: env.db.port,
        user: env.db.user,
        password: env.db.password,
        database: env.db.database,
        max: env.db.connectionLimit,
        ssl: sslConfig,
      }
);

/**
 * Convert MySQL-style `?` placeholders (outside single-quoted strings) to Postgres `$1, $2, ...`.
 */
function translatePlaceholders(sql) {
  let idx = 0;
  let inSingleQuote = false;
  let out = '';
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && sql[i - 1] !== '\\') {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
    } else if (ch === '?' && !inSingleQuote) {
      idx += 1;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

async function runQuery(executor, sql, params = []) {
  const trimmed = sql.trim();
  const upper = trimmed.toUpperCase();
  const isRead =
    upper.startsWith('SELECT') ||
    upper.startsWith('WITH') ||
    upper.startsWith('SHOW') ||
    upper.startsWith('EXPLAIN');

  let finalSql = translatePlaceholders(trimmed).replace(/;\s*$/, '');
  const hasReturning = /\bRETURNING\b/i.test(finalSql);
  const isInsert = upper.startsWith('INSERT');
  const isPlatformSettings = /^INSERT\s+INTO\s+platform_settings\b/i.test(finalSql);

  if (isInsert && !hasReturning && !isPlatformSettings) {
    finalSql = `${finalSql} RETURNING id`;
  }

  const res = await executor.query(finalSql, params);
  if (isRead || hasReturning) {
    return res.rows;
  }
  return {
    insertId: res.rows?.[0]?.id ?? null,
    affectedRows: res.rowCount ?? 0,
    rows: res.rows,
  };
}

export async function query(sql, params = []) {
  return runQuery(pool, sql, params);
}

export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const conn = {
      execute: async (sql, params = []) => [await runQuery(client, sql, params)],
      query: (sql, params = []) => runQuery(client, sql, params),
    };
    const result = await fn(conn);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function verifyDbConnection() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    return true;
  } finally {
    client.release();
  }
}
