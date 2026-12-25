// tests/rls/setup.rls.ts
//
// Hard locality guard for the `rls` Vitest project.
//
// These tests write to and DELETE from real tables, some without a WHERE clause.
// On 2026-09-11 the suite was run with no local database up, connected to the shared
// staging database through `.env.local`, and an unscoped DELETE destroyed every
// assessment submission in it.
//
// Vitest runs this file (`setupFiles` in vitest.config.ts) before each RLS test file, so
// it can throw before any connection is opened. It is also the only place this project
// loads an env file: `.env.test.local`, written by `npm run db:local:start`, and never
// `.env.local`. Variables that are already set win.
//
// It allows only what `databaseTarget` positively recognises as local. There is no
// environment variable to switch it off.
import { config } from 'dotenv';
import { databaseTarget } from '../../db/environments';

config({ path: '.env.test.local' });

const HINT = 'Run `npm run db:local:start` first, then re-run `npm run test:rls`.';

if (!process.env.DATABASE_URL) {
  throw new Error(`[rls-locality-guard] DATABASE_URL is not set. ${HINT}`);
}

// The app's own clients connect through the POOL url (`db`) and, when set, the SERVICE
// url (`dbService`), and these tests use both. So every one that is set must be local.
for (const name of ['DATABASE_URL', 'DATABASE_POOL_URL', 'DATABASE_SERVICE_URL'] as const) {
  const url = process.env[name];
  if (url && databaseTarget(url) !== 'local') {
    throw new Error(
      `[rls-locality-guard] ${name} does not point at a local database.\n\n` +
        'RLS tests delete rows, some without a WHERE clause. Against any other database ' +
        `that DESTROYS REAL DATA, as happened on 2026-09-11.\n\n${HINT}`,
    );
  }
}
