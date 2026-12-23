// The database pieces the policies stand on: the claim helpers, and which tables the
// `authenticated` and `anon` roles may not touch at all.
import { describe, it, expect } from 'vitest';
import { asAnon, withClaims, ADMIN_CLAIMS } from './test-helpers';

const ID = '00000000-0000-0000-0000-000000000001';
const PRIVATE_TABLES = [
  'auth.users',
  'auth.accounts',
  'auth.sessions',
  'auth.verifications',
  'public.identity_attempts',
  'public.login_attempts',
];

describe('database baseline', () => {
  it('helpers read the transaction claims', async () => {
    await withClaims(ADMIN_CLAIMS(ID), async (sql) => {
      const [r] = await sql`select auth.uid() as uid, auth.jwt() ->> 'user_role' as role`;
      expect(r).toEqual({ uid: ID, role: 'admin' });
    });
  });

  it.each(PRIVATE_TABLES)('authenticated cannot read %s', async (t) => {
    await expect(
      withClaims(ADMIN_CLAIMS(ID), (sql) => sql.unsafe(`select 1 from ${t}`)),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it.each(PRIVATE_TABLES)('anon cannot read %s', async (t) => {
    await expect(asAnon((sql) => sql.unsafe(`select 1 from ${t}`))).rejects.toMatchObject({
      code: '42501',
    });
  });
});
