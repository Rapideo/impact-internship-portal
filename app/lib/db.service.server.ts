import { attachDatabasePool } from '@vercel/functions';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../../db/schema';
import { env } from './env.server';
import { safeError } from './safe-error';

/**
 * Service-role Drizzle client. Bypasses RLS by connecting as a Postgres
 * superuser/BYPASSRLS role.
 *
 * Use ONLY in the two anonymous paths: the intern self-assessment submission
 * insert (+ `getOneShotSubmission` read) and the identity throttle in
 * `identity-throttle.server.ts`. Never expose to client code; never use in
 * admin/employer paths where RLS-scoped queries are the correct safety net.
 *
 * Connection URL resolution (carry-over #77):
 * - Prefers `DATABASE_SERVICE_URL` when set, so the pool client (`db.server.ts`)
 *   can be downgraded to a restricted Postgres role for genuine RLS enforcement.
 * - Falls back to `DATABASE_POOL_URL`, so environments that set only that one
 *   keep working.
 *
 * `tests/rls/assessment-submissions.test.ts` covers the contract (anon denied,
 * service role inserts).
 */
const pool = new pg.Pool({
  connectionString: env.DATABASE_SERVICE_URL ?? env.DATABASE_POOL_URL,
  max: 5,
  idleTimeoutMillis: 5000,
  connectionTimeoutMillis: 10000,
});

// See `db.server.ts` for why the pool needs both of these.
pool.on('error', (err) => console.error('[db.service] idle connection error', safeError(err)));
attachDatabasePool(pool);

export const dbService = drizzle(pool, { schema });
export type DBService = typeof dbService;
