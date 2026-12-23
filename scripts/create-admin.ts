import { config } from 'dotenv';
config({ path: '.env.local' });
config();

import { parseArgs } from 'node:util';
import { refuseSupabase } from '../db/refuse-supabase';

const args = parseArgs({
  options: {
    email: { type: 'string' },
    password: { type: 'string' },
  },
}).values;

async function main() {
  const { email, password } = args;
  if (!email || !password) {
    throw new Error('Usage: npm run admin:create -- --email=<email> --password=<password>');
  }
  if (!process.env.DATABASE_POOL_URL) throw new Error('Missing DATABASE_POOL_URL');
  refuseSupabase('DATABASE_POOL_URL', process.env.DATABASE_POOL_URL);
  refuseSupabase('DATABASE_URL', process.env.DATABASE_URL);

  // Imported here because it opens the database named by the variables checked above.
  const { createAccountWithPassword } = await import('../app/lib/users.server');
  const { userId } = await createAccountWithPassword({
    email,
    password,
    role: 'admin',
    employerId: null,
  });
  console.log(`Admin account ready: ${email} (${userId})`);
}

main().then(
  () => process.exit(0), // without waiting for idle connections to close
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
