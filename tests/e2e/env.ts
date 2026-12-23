// The only place the browser tests read env files: `.env.test.local`, written by
// `npm run db:local:start`, then `.env.test` for the E2E_* accounts. Never `.env.local`,
// which holds cloud credentials. Variables that are already set win.
//
// Importing this throws unless every database URL is local, so nothing can connect before
// the check. There is no environment variable to switch it off.
import { config } from 'dotenv';
import { databaseTarget } from '../../db/environments';

config({ path: ['.env.test.local', '.env.test'] });

const HINT = 'Run `npm run db:local:start` first. See .env.example for the accounts and data.';

if (!process.env.DATABASE_URL) throw new Error(`[e2e] DATABASE_URL is not set. ${HINT}`);

for (const name of ['DATABASE_URL', 'DATABASE_POOL_URL', 'DATABASE_SERVICE_URL']) {
  const url = process.env[name];
  if (url && databaseTarget(url) !== 'local') {
    throw new Error(
      `[e2e] ${name} does not point at a local database, and the browser tests ` +
        `delete and change rows. ${HINT}`,
    );
  }
}

/** The one database that both the tests and the server they start use. */
export const databaseUrl = process.env.DATABASE_URL;
