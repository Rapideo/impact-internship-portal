// Sign-in, sessions and the login limiter against a real database.
//
// Owns every user below (and so their accounts, sessions and profiles, which cascade),
// one employer, and the whole of login_attempts, which nothing else writes locally.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq, inArray, or } from 'drizzle-orm';
import {
  authAccounts,
  authSessions,
  authUsers,
  employers,
  loginAttempts,
  profiles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

// Made up here so the suite needs no secret from the environment. Read on first use.
vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');
// Every sign-in does real bcrypt work, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

import { getAuthContext, hashPassword, signIn, signOut } from '~/lib/auth.server';
import { getAuth } from '~/lib/better-auth.server';
import { reserveLoginAttempt } from '~/lib/login-throttle.server';

const PASSWORD = 'Made-Up-Passw0rd';
// PASSWORD hashed by PostgreSQL's pgcrypto: crypt(..., gen_salt('bf', 10)).
const FOREIGN_HASH = '$2a$10$yylYX68.FEL.H6.nOKxpv.RhwnEnTKvEWhOBG7B7B1pVkfQkoY1rG';

const id = (n: number) => `acacacac-0000-4000-8000-00000000000${n}`;
const EMPLOYER = 'acacacac-0000-4000-8000-0000000000e1';
const ADMIN = { id: id(1), email: 'auth-test-admin@example.com' };
const INVITED = { id: id(2), email: 'auth-test-invited@example.com' };
const NO_PROFILE = { id: id(3), email: 'auth-test-no-profile@example.com' };
const UNCONFIRMED = { id: id(4), email: 'auth-test-unconfirmed@example.com' };
const USER_IDS = [ADMIN, INVITED, NO_PROFILE, UNCONFIRMED].map((u) => u.id);

/** Never created, unless sign-up is wrongly on. */
const SIGN_UP_EMAIL = 'auth-test-signup@example.com';

const setPassword = (userId: string) =>
  db
    .insert(authAccounts)
    .values({ userId, accountId: userId, providerId: 'credential', password: FOREIGN_HASH });

async function removeFixtures() {
  await db
    .delete(authUsers)
    .where(or(inArray(authUsers.id, USER_IDS), eq(authUsers.email, SIGN_UP_EMAIL)));
  await db.delete(employers).where(eq(employers.id, EMPLOYER));
  await db.delete(loginAttempts);
}

beforeEach(async () => {
  await removeFixtures();
  await db.insert(employers).values({ id: EMPLOYER, name: 'Auth Test Employer' });
  await db.insert(authUsers).values([
    { ...ADMIN, emailVerified: true },
    { ...INVITED, emailVerified: false },
    { ...NO_PROFILE, emailVerified: true },
    { ...UNCONFIRMED, emailVerified: false },
  ]);
  for (const { id: userId } of [ADMIN, NO_PROFILE, UNCONFIRMED]) await setPassword(userId);
  for (const { id: userId } of [ADMIN, INVITED, UNCONFIRMED]) {
    await db.insert(profiles).values({ userId, role: 'admin' });
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(removeFixtures);

let nextIp = 1;
/** A sign-in from its own address unless one is given. Returns what the browser would get. */
async function attempt(email: string, password: string, ip = `192.0.2.${nextIp++}`) {
  const headers = new Headers();
  const request = new Request('http://localhost:5173/login', {
    headers: { 'x-vercel-forwarded-for': ip, 'user-agent': 'auth-test' },
  });
  return { result: await signIn(request, headers, { email, password }), headers };
}

const cookiePairs = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
const withCookie = (cookie: string) =>
  new Request('http://localhost:5173/admin', { headers: { cookie } });
const contextFor = (cookie: string) => getAuthContext(withCookie(cookie), new Headers());

async function signedIn() {
  const { result, headers } = await attempt(ADMIN.email, PASSWORD);
  expect(result.ok).toBe(true);
  return cookiePairs(headers);
}

const sessionsOf = (userId: string) =>
  db.select().from(authSessions).where(eq(authSessions.userId, userId));
const deactivate = () =>
  db.update(authUsers).set({ deactivatedAt: new Date() }).where(eq(authUsers.id, ADMIN.id));

const ADMIN_CONTEXT = { userId: ADMIN.id, email: ADMIN.email, role: 'admin', employerId: null };

describe('signIn', () => {
  it('signs in with a $2a$10$ hash made by another bcrypt library', async () => {
    const { result, headers } = await attempt(ADMIN.email, PASSWORD, '192.0.2.200');
    expect(result).toEqual({ ok: true, auth: ADMIN_CONTEXT });
    expect(await contextFor(cookiePairs(headers))).toEqual(ADMIN_CONTEXT);
    expect(await sessionsOf(ADMIN.id)).toMatchObject([{ ipAddress: '192.0.2.200' }]);
  });

  it('signs in with a hash from hashPassword', async () => {
    const password = await hashPassword('Another-Made-Up-1');
    expect(bcrypt.getRounds(password)).toBe(12);
    await db.update(authAccounts).set({ password }).where(eq(authAccounts.userId, ADMIN.id));
    expect((await attempt(ADMIN.email, 'Another-Made-Up-1')).result.ok).toBe(true);
  });

  it('accepts stray spaces and capitals in the address', async () => {
    const { result } = await attempt('  Auth-Test-ADMIN@Example.com ', PASSWORD);
    expect(result).toEqual({ ok: true, auth: ADMIN_CONTEXT });
  });

  it('refuses a wrong password, an unknown email and an invited account with the same reason', async () => {
    for (const [email, password] of [
      [ADMIN.email, 'Wrong-Passw0rd'],
      ['auth-test-nobody@example.com', PASSWORD],
      ['not an address', PASSWORD],
      [INVITED.email, PASSWORD],
      [UNCONFIRMED.email, PASSWORD],
    ] as const) {
      const { result, headers } = await attempt(email, password);
      expect(result, email).toEqual({ ok: false, reason: 'invalid' });
      expect(headers.getSetCookie(), email).toEqual([]);
    }
    expect(
      await db.select().from(authSessions).where(inArray(authSessions.userId, USER_IDS)),
    ).toEqual([]);
  });

  it('refuses a deactivated account', async () => {
    await deactivate();
    const { result, headers } = await attempt(ADMIN.email, PASSWORD);
    expect(result).toEqual({ ok: false, reason: 'invalid' });
    expect(headers.getSetCookie()).toEqual([]);
    expect(await sessionsOf(ADMIN.id)).toEqual([]);
  });

  it('a login with no profile gets no session', async () => {
    const { result, headers } = await attempt(NO_PROFILE.email, PASSWORD);
    expect(result).toEqual({ ok: false, reason: 'no-profile' });
    expect(headers.getSetCookie()).toEqual([]);
    expect(await sessionsOf(NO_PROFILE.id)).toEqual([]);
  });

  // Work rather than time, so the test cannot flake: bcrypt's cost doubles per round.
  it('does the same bcrypt work for an unknown email as for a wrong password', async () => {
    let work = 0;
    const { hash, compare } = bcrypt;
    vi.spyOn(bcrypt, 'hash').mockImplementation((async (s: string, rounds: number) => {
      work += 2 ** rounds;
      return hash(s, rounds);
    }) as never);
    vi.spyOn(bcrypt, 'compare').mockImplementation((async (s: string, h: string) => {
      work += 2 ** bcrypt.getRounds(h);
      return compare(s, h);
    }) as never);
    const workFor = async (email: string) => {
      work = 0;
      await attempt(email, 'Wrong-Passw0rd');
      return work;
    };
    expect(await workFor(ADMIN.email)).toBe(2 ** 12); // stored at cost 10
    expect(await workFor('auth-test-nobody@example.com')).toBe(2 ** 12);
    expect(await workFor(INVITED.email)).toBe(2 ** 12);
  });

  it('does not put the address in the error when the database fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw new Error(`Failed query: params: ${ADMIN.email}`);
    });
    const failure = await attempt(ADMIN.email, PASSWORD).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(String((failure as Error).stack)).not.toContain(ADMIN.email);
    expect((failure as Error).cause).toBeUndefined();
  });
});

describe('login limiter', () => {
  const WRONG = 'Wrong-Passw0rd';

  it('the 11th failure in 15 minutes for one address is throttled, even with the right password', async () => {
    const ip = '198.51.100.1';
    for (let i = 0; i < 10; i++) {
      const { result } = await attempt(`auth-test-nobody-${i}@example.com`, WRONG, ip);
      expect(result).toEqual({ ok: false, reason: 'invalid' });
    }
    const blocked = await attempt(ADMIN.email, PASSWORD, ip);
    expect(blocked.result).toEqual({ ok: false, reason: 'throttled' });
    expect(blocked.headers.getSetCookie()).toEqual([]);
    // Someone else is unaffected.
    expect((await attempt(ADMIN.email, PASSWORD)).result.ok).toBe(true);

    // Once the failures are over 15 minutes old, the address may try again.
    await db.update(loginAttempts).set({ attemptedAt: new Date(Date.now() - 15 * 60_000 - 1000) });
    expect((await attempt(ADMIN.email, PASSWORD, ip)).result.ok).toBe(true);
  });

  it('the 11th failure for one email is throttled, whatever the address or capitals', async () => {
    for (let i = 0; i < 10; i++) await attempt(ADMIN.email, WRONG);
    expect((await attempt(ADMIN.email.toUpperCase(), PASSWORD)).result).toEqual({
      ok: false,
      reason: 'throttled',
    });
  });

  it('a parallel burst gets no more than ten password checks', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, () => attempt(ADMIN.email, WRONG, '198.51.100.2')),
    );
    const checked = results.filter((r) => !r.result.ok && r.result.reason === 'invalid');
    const throttled = results.filter((r) => !r.result.ok && r.result.reason === 'throttled');
    expect(checked.length).toBeLessThanOrEqual(10);
    expect(checked.length + throttled.length).toBe(30);
  });

  it('a success is not counted, and leaves earlier failures in place', async () => {
    await attempt(ADMIN.email, WRONG);
    const before = await db.select().from(loginAttempts);
    expect(before).toHaveLength(2); // one row per key
    expect((await attempt(ADMIN.email, PASSWORD)).result.ok).toBe(true);
    expect(await db.select().from(loginAttempts)).toEqual(before);
  });

  it('a refused attempt leaves no row, so retrying does not extend the block', async () => {
    for (let i = 0; i < 10; i++) await reserveLoginAttempt(['ip:198.51.100.3']);
    expect(await reserveLoginAttempt(['ip:198.51.100.3'])).toMatchObject({ limited: true });
    expect(await db.select().from(loginAttempts)).toHaveLength(10);
  });

  it('stores no address, still counts oversized input, and prunes rows after a day', async () => {
    const old = new Date(Date.now() - 25 * 3_600_000);
    await db.insert(loginAttempts).values({ key: 'old', attemptedAt: old });
    // Past the size a Postgres index entry can hold, and with a byte text cannot hold.
    const email = `${'x'.repeat(5000)}\0@example.com`;
    expect(await reserveLoginAttempt([`email:${email}`])).toMatchObject({ limited: false });
    await reserveLoginAttempt([`email:${ADMIN.email}`]);
    const keys = (await db.select().from(loginAttempts)).map((r) => r.key);
    expect(keys).toHaveLength(2);
    expect(keys.join()).not.toContain('@');
    expect(keys).not.toContain('old');
  });
});

describe('sessions', () => {
  it('ends an open session as soon as the account is deactivated', async () => {
    const cookie = await signedIn();
    expect(await contextFor(cookie)).toEqual(ADMIN_CONTEXT);
    await deactivate();
    expect(await contextFor(cookie)).toBeNull();
  });

  it('a role change shows on the next getAuthContext call', async () => {
    const cookie = await signedIn();
    await db
      .update(profiles)
      .set({ role: 'employer', employerId: EMPLOYER })
      .where(eq(profiles.userId, ADMIN.id));
    expect(await contextFor(cookie)).toEqual({
      ...ADMIN_CONTEXT,
      role: 'employer',
      employerId: EMPLOYER,
    });
    await db.delete(profiles).where(eq(profiles.userId, ADMIN.id));
    expect(await contextFor(cookie)).toBeNull();
  });

  it('a tampered session cookie yields null', async () => {
    const cookie = await signedIn();
    const [name, value] = cookie.split('=') as [string, string];
    const [token, signature] = decodeURIComponent(value).split('.') as [string, string];
    const cookieWith = (v: string) => `${name}=${encodeURIComponent(v)}`;
    expect(await contextFor(cookieWith(`${token}.${signature}`))).toEqual(ADMIN_CONTEXT);

    const otherToken = (token[0] === 'a' ? 'b' : 'a') + token.slice(1);
    const otherSignature = (signature[0] === 'a' ? 'b' : 'a') + signature.slice(1);
    for (const forged of [
      `${otherToken}.${signature}`,
      `${token}.${otherSignature}`,
      `${token}.`,
      token,
    ]) {
      expect(await contextFor(cookieWith(forged)), forged).toBeNull();
    }
    expect(await contextFor('')).toBeNull();
  });

  it('an expired session yields null', async () => {
    const cookie = await signedIn();
    await db
      .update(authSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authSessions.userId, ADMIN.id));
    expect(await contextFor(cookie)).toBeNull();
  });

  it('lasts 7 days, and is extended with a new cookie once a day old', async () => {
    const DAY = 86_400_000;
    const cookie = await signedIn();
    const daysLeft = async () =>
      ((await sessionsOf(ADMIN.id))[0]!.expiresAt.getTime() - Date.now()) / DAY;
    expect(await daysLeft()).toBeCloseTo(7, 1);

    const fresh = new Headers();
    await getAuthContext(withCookie(cookie), fresh);
    expect(fresh.getSetCookie()).toEqual([]);

    await db
      .update(authSessions)
      .set({ expiresAt: new Date(Date.now() + 5.5 * DAY) })
      .where(eq(authSessions.userId, ADMIN.id));
    const refreshed = new Headers();
    expect(await getAuthContext(withCookie(cookie), refreshed)).toEqual(ADMIN_CONTEXT);
    expect(await daysLeft()).toBeCloseTo(7, 1);
    expect(await contextFor(cookiePairs(refreshed))).toEqual(ADMIN_CONTEXT);
  });

  it('signOut deletes the session and clears the cookie', async () => {
    const cookie = await signedIn();
    const headers = new Headers();
    await signOut(withCookie(cookie), headers);
    expect(await sessionsOf(ADMIN.id)).toEqual([]);
    expect(headers.getSetCookie().join()).toMatch(/session_token=;.*Max-Age=0/i);
    expect(await contextFor(cookie)).toBeNull();
  });

  it('the session cookie is HttpOnly, SameSite=Lax, and Secure when APP_URL is https', async () => {
    const { headers } = await attempt(ADMIN.email, PASSWORD);
    const [http] = headers.getSetCookie();
    expect(http).toMatch(/; HttpOnly/i);
    expect(http).toMatch(/; SameSite=Lax/i);
    expect(http).not.toMatch(/; Secure/i);

    vi.stubEnv('APP_URL', 'https://portal.example.com');
    vi.resetModules();
    try {
      const fresh = await import('~/lib/auth.server');
      const secureHeaders = new Headers();
      const request = new Request('https://portal.example.com/login');
      await fresh.signIn(request, secureHeaders, { email: ADMIN.email, password: PASSWORD });
      const [https] = secureHeaders.getSetCookie();
      expect(https).toMatch(/; HttpOnly/i);
      expect(https).toMatch(/; SameSite=Lax/i);
      expect(https).toMatch(/; Secure/i);
    } finally {
      vi.stubEnv('APP_URL', 'http://localhost:5173');
      vi.resetModules();
    }
  });
});

it('public sign-up is off', async () => {
  const email = SIGN_UP_EMAIL;
  await expect(
    getAuth().api.signUpEmail({ body: { email, password: PASSWORD, name: '' } }),
  ).rejects.toThrow();
  expect(await db.select().from(authUsers).where(eq(authUsers.email, email))).toEqual([]);
});
