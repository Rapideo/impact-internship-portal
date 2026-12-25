// The intern throttle's table is for the service client only: a visitor who could write to
// it could lock others out, and one who could read it would see addresses.
import { describe, it, expect } from 'vitest';
import { asAnon, withClaims, EMPLOYER_CLAIMS } from './test-helpers';

const REFUSED = { code: '42501', message: 'permission denied for table identity_attempts' };
const EMPLOYER = EMPLOYER_CLAIMS(
  '00000000-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111102',
);

describe('RLS: identity_attempts is out of reach of anon and authenticated', () => {
  it('anon cannot select', async () => {
    await expect(
      asAnon((sql) => sql`SELECT id FROM public.identity_attempts LIMIT 1`),
    ).rejects.toMatchObject(REFUSED);
  });

  it('anon cannot insert', async () => {
    await expect(
      asAnon((sql) => sql`INSERT INTO public.identity_attempts (ip) VALUES ('203.0.113.1')`),
    ).rejects.toMatchObject(REFUSED);
  });

  it('authenticated cannot select', async () => {
    await expect(
      withClaims(EMPLOYER, (sql) => sql`SELECT id FROM public.identity_attempts LIMIT 1`),
    ).rejects.toMatchObject(REFUSED);
  });
});
