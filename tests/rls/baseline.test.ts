// The database pieces the policies stand on: the claim helpers, and which tables
// the `authenticated` role may not touch at all.
import { describe, it, expect } from 'vitest';
import { withClaims, ADMIN_CLAIMS } from './test-helpers';

const ID = '00000000-0000-0000-0000-000000000001';

describe('database baseline', () => {
  it('helpers read the transaction claims', async () => {
    await withClaims(ADMIN_CLAIMS(ID), async (sql) => {
      const [r] = await sql`select auth.uid() as uid, auth.jwt() ->> 'user_role' as role`;
      expect(r).toEqual({ uid: ID, role: 'admin' });
    });
  });

  it.each([
    'auth.users',
    'auth.accounts',
    'auth.sessions',
    'auth.verifications',
    'public.identity_attempts',
    'public.login_attempts',
  ])('authenticated cannot read %s', async (t) => {
    await expect(
      withClaims(ADMIN_CLAIMS(ID), (sql) => sql.unsafe(`select 1 from ${t}`)),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
