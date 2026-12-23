// An employer whose record is removed while their page is loading.
//
// `profiles` constraints rule out the other cases: an employer login always has an employer, and
// an employer with logins cannot be deleted. What is left is both going at once, between the
// layout reading the session and reading the employer. `no-employer` cannot be reached at all.
//
// Owns the user and employer below.
import { it, expect, beforeEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { authAccounts, authUsers, employers, loginAttempts, profiles } from '../../db/schema';
import { db } from '~/lib/db.server';

vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

const { afterAuth } = vi.hoisted(() => ({ afterAuth: vi.fn(async () => {}) }));
vi.mock('~/lib/auth.server', async (original) => {
  const real = await original<typeof import('~/lib/auth.server')>();
  const getAuthContext: typeof real.getAuthContext = async (...args) => {
    const auth = await real.getAuthContext(...args);
    await afterAuth();
    return auth;
  };
  return { ...real, getAuthContext };
});

import { cookieFrom, visit } from './app-handler';

const PASSWORD = 'Made-Up-Passw0rd';
const USER = {
  id: 'acacacac-0000-4000-8000-000000000001',
  email: 'employer-layout-test@example.com',
};
const EMPLOYER = 'acacacac-0000-4000-8000-000000000002';

async function removeFixtures() {
  await db.delete(authUsers).where(eq(authUsers.id, USER.id));
  await db.delete(employers).where(eq(employers.id, EMPLOYER));
  await db.delete(loginAttempts);
}
beforeEach(async () => {
  await removeFixtures();
  await db.insert(employers).values({ id: EMPLOYER, name: 'Employer Layout Test' });
  await db.insert(authUsers).values({ ...USER, emailVerified: true });
  await db.insert(profiles).values({ userId: USER.id, role: 'employer', employerId: EMPLOYER });
  await db.insert(authAccounts).values({
    userId: USER.id,
    accountId: USER.id,
    providerId: 'credential',
    password: await bcrypt.hash(PASSWORD, 4),
  });
});
afterAll(removeFixtures);

it('is sent to sign in, with the reason', async () => {
  const cookie = cookieFrom(await visit('/login', { email: USER.email, password: PASSWORD }));
  const open = () => visit('/employer.data?_routes=routes/employer.tsx', undefined, { cookie });
  expect((await open()).html).toContain('Employer Layout Test');

  afterAuth.mockImplementationOnce(removeFixtures);
  expect((await open()).html).toContain('/login?error=employer-missing');
});
