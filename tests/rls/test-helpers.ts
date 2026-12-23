import postgres from 'postgres';

/**
 * Run `fn` in a transaction as a Postgres role that row-level security applies to:
 * `authenticated` with the given claims, or `anon`, who has none.
 *
 * `auth.jwt()` reads the claims from Postgres's `request.jwt.claims` setting.
 *
 * `SET LOCAL` only takes effect inside a transaction block, so we wrap all work in
 * `sql.begin(...)`. Without the transaction, `SET LOCAL ROLE` emits a WARNING and
 * the session stays on the app's own login (which has BYPASSRLS) — making every test
 * silently pass regardless of policy correctness.
 */
export async function withClaims<T>(
  claims: Record<string, unknown>,
  fn: (sql: postgres.Sql) => Promise<T>,
  role: 'authenticated' | 'anon' = 'authenticated',
): Promise<T> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL required');

  const sql = postgres(databaseUrl, { max: 1 });
  try {
    // postgres.js's `sql.begin` unwraps Promise<T> arrays to T arrays in its
    // return type; we cast back to T to keep the helper's signature predictable.
    return (await sql.begin(async (tx) => {
      // `set_config(..., true)` = transaction-local, matching SET LOCAL semantics.
      await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
      await tx.unsafe(`SET LOCAL ROLE ${role}`);
      return await fn(tx as unknown as postgres.Sql);
    })) as T;
  } finally {
    await sql.end();
  }
}

/** A visitor who is not signed in. */
export const asAnon = <T>(fn: (sql: postgres.Sql) => Promise<T>) => withClaims({}, fn, 'anon');

/** Adds a login row for tests that need a `profiles` row to point at. Safe to repeat. */
export async function insertAuthUser(
  sql: postgres.Sql,
  user: { id: string; email: string },
): Promise<void> {
  await sql`
    INSERT INTO auth.users (id, email) VALUES (${user.id}, ${user.email})
    ON CONFLICT (id) DO NOTHING
  `;
}

// The policies read the application role from `user_role`; `role` is the Postgres role.
export const ADMIN_CLAIMS = (userId: string) => ({
  sub: userId,
  role: 'authenticated',
  user_role: 'admin',
});

export const EMPLOYER_CLAIMS = (userId: string, employerId: string) => ({
  sub: userId,
  role: 'authenticated',
  user_role: 'employer',
  employer_id: employerId,
});
