// From a real sign-in to a write under row-level security, with nothing made up between:
// the session has to turn into the claims and Postgres role the policies expect.
//
// In May 2026 the application role ended up in the `role` claim, every employer write
// failed with `role "employer" does not exist`, and no test noticed, because each one
// supplied its own claims. user-db.test.ts covers the policies themselves.
//
// Owns one user and two employers.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { authUsers, employers } from '../../db/schema';
import { db } from '~/lib/db.server';

// Made up here so the suite needs no secret from the environment. Read on first use.
vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { getAuthContext, signIn } from '~/lib/auth.server';
import { requireWritten, withUserDb } from '~/lib/user-db.server';
import { createAccountWithPassword } from '~/lib/users.server';

const EMPLOYER = 'aeaeaeae-0000-4000-8000-0000000000e1';
const OTHER_EMPLOYER = 'aeaeaeae-0000-4000-8000-0000000000e2';
const EMAIL = 'employer-writes-test@example.com';
const PASSWORD = 'Made-Up-Passw0rd';

async function removeFixtures() {
  await db.delete(authUsers).where(eq(authUsers.email, EMAIL));
  await db.delete(employers).where(inArray(employers.id, [EMPLOYER, OTHER_EMPLOYER]));
}

let userId: string;
beforeAll(async () => {
  await removeFixtures();
  await db.insert(employers).values([
    { id: EMPLOYER, name: 'Employer Writes Test' },
    { id: OTHER_EMPLOYER, name: 'Employer Writes Test, Other' },
  ]);
  ({ userId } = await createAccountWithPassword({
    email: EMAIL,
    password: PASSWORD,
    role: 'employer',
    employerId: EMPLOYER,
  }));
});
afterAll(removeFixtures);

/** Who the app takes the person to be on the request after signing in. */
async function signedIn() {
  const headers = new Headers();
  const login = new Request('http://localhost:5173/login', {
    headers: { 'x-vercel-forwarded-for': '192.0.2.77' },
  });
  expect(await signIn(login, headers, { email: EMAIL, password: PASSWORD })).toMatchObject({
    ok: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const next = new Request('http://localhost:5173/employer', { headers: { cookie } });
  const auth = await getAuthContext(next, new Headers());
  if (!auth) throw new Error('not signed in');
  return auth;
}

describe('employer writes after a real sign-in', () => {
  it('runs as role authenticated, with the application role and employer in the claims', async () => {
    const { rows } = await withUserDb(await signedIn(), (tx) =>
      tx.execute(
        sql`SELECT current_user AS postgres_role, auth.uid() AS uid, auth.jwt() AS claims`,
      ),
    );
    expect(rows).toEqual([
      {
        postgres_role: 'authenticated',
        uid: userId,
        claims: {
          sub: userId,
          role: 'authenticated',
          user_role: 'employer',
          employer_id: EMPLOYER,
        },
      },
    ]);
  });

  it('updates its own employer row, reads it back, and reaches no other', async () => {
    const notes = `written ${Date.now()}`;
    const visible = await withUserDb(await signedIn(), async (tx) => {
      // Aimed at both: the policy alone decides which rows this reaches.
      const both = inArray(employers.id, [EMPLOYER, OTHER_EMPLOYER]);
      requireWritten(await tx.update(employers).set({ notes }).where(both).returning());
      return tx.select({ id: employers.id, notes: employers.notes }).from(employers);
    });
    expect(visible).toEqual([{ id: EMPLOYER, notes }]);

    const written = await db
      .select({ id: employers.id })
      .from(employers)
      .where(eq(employers.notes, notes));
    expect(written).toEqual([{ id: EMPLOYER }]);
  });
});
