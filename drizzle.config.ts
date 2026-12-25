import { config } from 'dotenv';
import { defineConfig } from 'drizzle-kit';
import { assertTarget, KNOWN_TARGETS } from './db/environments';

// Load .env.local first (project convention — gitignored, holds real values),
// then fall back to .env. This matches how the React Router runtime loads env.
config({ path: '.env.local' });
config();

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  assertTarget(url, KNOWN_TARGETS);
  return url;
}

// `generate` only compares files, so it needs no database and is not given one.
const offline = process.argv[2] === 'generate';

export default defineConfig({
  schema: './db/schema.ts',
  out: './db/migrations',
  dialect: 'postgresql',
  ...(offline ? {} : { dbCredentials: { url: databaseUrl() } }),
  verbose: true,
  strict: true,
});
