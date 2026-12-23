import { openDatabase } from './db-pool.server';
import { env } from './env.server';

/**
 * The database for work nobody is signed in for. Its login bypasses RLS, and so does the one
 * `db` uses: today they are the same, so the difference is a convention.
 *
 * Use ONLY in the two anonymous paths: the intern self-assessment submission
 * insert (+ `getOneShotSubmission` read) and the identity throttle in
 * `identity-throttle.server.ts`. Never expose to client code; never use in
 * admin/employer paths.
 *
 * Uses `DATABASE_SERVICE_URL` when set, else `DATABASE_POOL_URL`. The first is for giving `db` a
 * login that RLS applies to, which needs code changes too: see `env.server.ts`.
 *
 * `tests/rls/assessment-submissions.test.ts` covers the contract (anon denied,
 * service role inserts).
 */
export const dbService = openDatabase(
  env.DATABASE_SERVICE_URL ?? env.DATABASE_POOL_URL,
  'db.service',
);
export type DBService = typeof dbService;
