import { config } from 'dotenv';

// ONLY .env.test.local (written by `npm run db:local:start`), never .env.local:
// that file points at a real cloud database. Variables already set win.
config({ path: '.env.test.local' });

// With no local database, fall back to the same fake values CI's unit job uses.
// Modules that build a client at import time still load, and the live-DB suites
// skip themselves because the URL contains "fake".
const FALLBACKS = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'fake',
  SUPABASE_SERVICE_ROLE_KEY: 'fake',
  DATABASE_URL: 'postgresql://fake',
  DATABASE_POOL_URL: 'postgresql://fake',
  BETTER_AUTH_SECRET: 'fake',
  RESEND_API_KEY: 'fake',
  RESEND_FROM: 'fake@example.com',
  APP_URL: 'http://localhost:5173',
};
for (const [name, value] of Object.entries(FALLBACKS)) process.env[name] ??= value;
