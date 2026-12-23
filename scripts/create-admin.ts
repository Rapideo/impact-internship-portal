import { config } from 'dotenv';
config({ path: '.env.local' });
config();

import { parseArgs } from 'node:util';
import { safeError } from '../app/lib/safe-error';
import { assertTarget, KNOWN_TARGETS } from '../db/environments';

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
  assertTarget(process.env.DATABASE_POOL_URL, KNOWN_TARGETS, 'DATABASE_POOL_URL');

  // Imported here because it opens the database checked above.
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
    // A database error would print the email and password hash.
    const safe = safeError(err);
    console.error(safe instanceof Error ? safe.message : safe);
    process.exit(1);
  },
);
