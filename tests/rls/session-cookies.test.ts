// A session is extended once a day, by whichever loader or action reads it first, and the new
// cookie travels in the headers that one returns. If any of them drops its headers the browser
// keeps a cookie that runs out early, so every signed-in route is checked here on its own.
//
// Owns the users and employer below, and everything belonging to that employer.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
import {
  assessmentSubmissions,
  authAccounts,
  authSessions,
  authUsers,
  cohorts,
  employers,
  interns,
  loginAttempts,
  profiles,
  roles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { getAuthContext } from '~/lib/auth.server';
import { cookieFrom, routes, visit, type Page } from './app-handler';

const PASSWORD = 'Made-Up-Passw0rd';
const DAY = 86_400_000;
const id = (suffix: string) => `afafafaf-0000-4000-8000-0000000000${suffix}`;
const ADMIN = { id: id('01'), email: 'cookies-test-admin@example.com' };
const EMPLOYER = { id: id('02'), email: 'cookies-test-employer@example.com' };
const USERS = [ADMIN.id, EMPLOYER.id];

/** Real records for every address, so each page reaches its ordinary reply. */
const PRESENT: Record<string, string> = {
  employerId: id('11'),
  roleId: id('12'),
  cohortId: id('13'),
  internId: id('14'),
  id: id('15'),
  userId: EMPLOYER.id,
  setId: 'competency-core',
};
/** None of these exist, so each page reaches its refusal. */
const MISSING = Object.fromEntries(
  Object.keys(PRESENT).map((key) => [key, key === 'setId' ? 'missing' : id('99')]),
);

async function removeFixtures() {
  const { internId, employerId } = PRESENT as { internId: string; employerId: string };
  await db.delete(assessmentSubmissions).where(eq(assessmentSubmissions.internId, internId));
  await db.delete(interns).where(eq(interns.id, internId));
  await db.delete(cohorts).where(eq(cohorts.employerId, employerId));
  await db.delete(authUsers).where(inArray(authUsers.id, USERS));
  await db.delete(employers).where(eq(employers.id, employerId));
  await db.delete(loginAttempts);
}

const cookies = { admin: '', employer: '' };
beforeAll(async () => {
  await removeFixtures();
  const { employerId, roleId, cohortId, internId } = PRESENT as Record<string, string> & {
    employerId: string;
    roleId: string;
    cohortId: string;
    internId: string;
  };
  await db.insert(employers).values({ id: employerId, name: 'Cookies Test Employer' });
  await db.insert(roles).values({ id: roleId, employerId, label: 'Cookies Test Role' });
  await db.insert(cohorts).values({ id: cohortId, employerId, name: 'Cookies Test Cohort' });
  await db.insert(interns).values({ id: internId, cohortId, internCode: 'IMP-19-9907' });
  await db
    .insert(assessmentSubmissions)
    .values({ id: PRESENT.id, internId, type: 'competency', phase: 'made up', answers: {} });
  const password = await bcrypt.hash(PASSWORD, 4);
  for (const user of [ADMIN, EMPLOYER]) {
    await db.insert(authUsers).values({ ...user, emailVerified: true });
    await db
      .insert(authAccounts)
      .values({ userId: user.id, accountId: user.id, providerId: 'credential', password });
  }
  await db.insert(profiles).values([
    { userId: ADMIN.id, role: 'admin' },
    { userId: EMPLOYER.id, role: 'employer', employerId },
  ]);
  const signIn = async ({ email }: typeof ADMIN) =>
    cookieFrom(await visit('/login', { email, password: PASSWORD }));
  cookies.admin = await signIn(ADMIN);
  cookies.employer = await signIn(EMPLOYER);
});
// Old enough to be extended by the next request.
beforeEach(() =>
  db
    .update(authSessions)
    .set({ expiresAt: new Date(Date.now() + 5.5 * DAY) })
    .where(inArray(authSessions.userId, USERS)),
);
afterAll(removeFixtures);

const expectNewCookie = async (page: Page, userId: string) => {
  expect(page.cookies.join(), `status ${page.status}`).toMatch(/session_token=[^;]+;.*Max-Age=6/i);
  const headers = { cookie: cookieFrom(page) };
  const request = new Request('http://localhost:5173/', { headers });
  expect(await getAuthContext(request, new Headers())).toMatchObject({ userId });
};

const shells = [
  { shell: 'admin', layout: 'routes/admin.tsx', user: ADMIN },
  { shell: 'employer', layout: 'routes/employer.tsx', user: EMPLOYER },
] as const;

describe.each(shells)('the $shell shell', ({ shell, layout, user }) => {
  const options = () => ({ cookie: cookies[shell] });
  const children = Object.values(routes).filter((r) => r.parentId === layout);
  const address = (path: string, ids: Record<string, string>, only = '') => {
    const filled = path.replace(/:(\w+)/g, (_, name: string) => ids[name]!);
    const { internId, id: submission } = ids;
    return `/${filled}.data?internId=${internId}&id=${submission}&type=personal-goals${only}`;
  };

  it('a whole page, opened directly', async () => {
    const paths = { admin: '/admin/settings/users', employer: '/employer/interns' };
    const page = await visit(paths[shell], undefined, options());
    expect(page.status).toBe(200);
    await expectNewCookie(page, user.id);
  });

  it('the layout by itself', async () => {
    const page = await visit(`/${shell}.data?_routes=${layout}`, undefined, options());
    expect(page.status).toBe(200);
    await expectNewCookie(page, user.id);
  });

  const loaders = children.filter((r) => r.module.loader);
  const actions = children.filter((r) => r.module.action);
  it('finds the routes to check', () => {
    expect(loaders.length).toBeGreaterThan(10);
    expect(actions.length).toBeGreaterThan(5);
  });

  it.each(loaders)('loader of $id', async (route) => {
    for (const ids of [PRESENT, MISSING]) {
      const page = await visit(
        address(route.path!, ids, `&_routes=${route.id}`),
        undefined,
        options(),
      );
      expect(page.status, page.html).toBeLessThan(500);
      await expectNewCookie(page, user.id);
      await db
        .update(authSessions)
        .set({ expiresAt: new Date(Date.now() + 5.5 * DAY) })
        .where(eq(authSessions.userId, user.id));
    }
  });

  // An empty form: every action refuses it, and none changes anything.
  it.each(actions)('action of $id', async (route) => {
    const page = await visit(address(route.path!, MISSING), {}, options());
    expect(page.status, page.html).toBeLessThan(500);
    await expectNewCookie(page, user.id);
  });
});

// The session is extended, or its cookie cleared, before the sign-in page finds it cannot use it.
it('the sign-in page, for someone whose account has lost its profile', async () => {
  await db.delete(profiles).where(eq(profiles.userId, ADMIN.id));
  try {
    const page = await visit('/login', undefined, { cookie: cookies.admin });
    expect(page.status).toBe(200);
    expect(page.cookies.join()).toMatch(/session_token=[^;]+;.*Max-Age=6/i);
  } finally {
    await db.insert(profiles).values({ userId: ADMIN.id, role: 'admin' });
  }
});

it('someone sent away from the wrong shell', async () => {
  const toEmployer = await visit('/admin', undefined, { cookie: cookies.employer });
  expect(toEmployer.location).toBe('/employer');
  await expectNewCookie(toEmployer, EMPLOYER.id);
  const toAdmin = await visit('/employer/roles/new', undefined, { cookie: cookies.admin });
  expect(toAdmin.location).toBe('/admin');
  await expectNewCookie(toAdmin, ADMIN.id);
});
