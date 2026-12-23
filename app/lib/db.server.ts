import { attachDatabasePool } from '@vercel/functions';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../../db/schema';
import { env } from './env.server';
import { safeError } from './safe-error';

// The pooled connection string, used at runtime. One Vercel function instance serves
// several requests at once, so the pool is small but not single.
const pool = new pg.Pool({
  connectionString: env.DATABASE_POOL_URL,
  max: 5,
  idleTimeoutMillis: 5000,
  connectionTimeoutMillis: 10000,
});

// An idle connection that drops emits `error` on the pool; unhandled, that ends the process.
pool.on('error', (err) => console.error('[db] idle connection error', safeError(err)));

// Keeps a Vercel function alive until idle connections have closed, so none is left
// half-open when the instance is suspended. Does nothing outside Vercel.
attachDatabasePool(pool);

export const db = drizzle(pool, { schema });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
