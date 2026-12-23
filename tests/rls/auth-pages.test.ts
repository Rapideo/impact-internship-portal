// The sign-in, forgot, reset, accept and sign-out pages, requested as a browser would and run
// against a real database. No auth function is mocked; only the email provider is.
//
// Owns the users and employer below and the whole of login_attempts.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
  employers,
  loginAttempts,
  profiles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { issueLink } from '~/lib/account-links.server';
import { getAuthContext } from '~/lib/auth.server';
import { getResend } from '~/lib/email.server';
import { reserveLoginAttempt } from '~/lib/login-throttle.server';
import { hashPassword, MAX_PASSWORD_JOBS } from '~/lib/password.server';
import { handleRequest } from './app-handler';

const PASSWORD = 'Made-Up-Passw0rd';
const NEW_PASSWORD = 'Another-Made-Up-1';
const SLOW = 20_000; // for tests that check or hash several passwords

const id = (n: number) => `aeaeaeae-0000-4000-8000-00000000000${n}`;
const EMPLOYER_ORG = 'aeaeaeae-0000-4000-8000-0000000000e1';
const ADMIN = { id: id(1), email: 'pages-test-admin@example.com' };
const EMPLOYER = { id: id(2), email: 'pages-test-employer@example.com' };
const INVITED = { id: id(3), email: 'pages-test-invited@example.com' };
const DEACTIVATED = { id: id(4), email: 'pages-test-deactivated@example.com' };
const NO_PROFILE = { id: id(5), email: 'pages-test-no-profile@example.com' };
const UNKNOWN = { email: 'pages-test-nobody@example.com' };
const USER_IDS = [ADMIN, EMPLOYER, INVITED, DEACTIVATED, NO_PROFILE].map((u) => u.id);

const INVALID = 'Invalid email or password.';
const THROTTLED = 'Too many attempts. Wait 15 minutes and try again.';
const BUSY = 'We&#x27;re handling a lot of sign-ins right now. Wait a moment and try again.';
const NOT_LINKED = 'This account is not linked to an employer. Contact your administrator.';

async function removeFixtures() {
  await db.delete(authVerifications).where(inArray(authVerifications.value, USER_IDS));
  await db.delete(authUsers).where(inArray(authUsers.id, USER_IDS));
  await db.delete(employers).where(eq(employers.id, EMPLOYER_ORG));
  await db.delete(loginAttempts);
}

let password: string;
beforeEach(async () => {
  vi.stubEnv('RESEND_API_KEY', '');
  vi.stubEnv('RESEND_FROM', '');
  await removeFixtures();
  password ??= await bcrypt.hash(PASSWORD, 4);
  await db.insert(employers).values({ id: EMPLOYER_ORG, name: 'Pages Test Employer' });
  await db.insert(authUsers).values([
    { ...ADMIN, emailVerified: true },
    { ...EMPLOYER, emailVerified: true },
    { ...INVITED, emailVerified: false },
    { ...DEACTIVATED, emailVerified: true, deactivatedAt: new Date() },
    { ...NO_PROFILE, emailVerified: true },
  ]);
  await db.insert(profiles).values([
    { userId: ADMIN.id, role: 'admin' },
    { userId: EMPLOYER.id, role: 'employer', employerId: EMPLOYER_ORG },
    { userId: INVITED.id, role: 'employer', employerId: EMPLOYER_ORG },
    { userId: DEACTIVATED.id, role: 'admin' },
  ]);
  for (const { id: userId } of [ADMIN, EMPLOYER, DEACTIVATED, NO_PROFILE]) {
    await db
      .insert(authAccounts)
      .values({ userId, accountId: userId, providerId: 'credential', password });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, VERCEL_CONTEXT);
});
afterAll(removeFixtures);

let nextIp = 1;
interface Options {
  cookie?: string;
  ip?: string;
  method?: string;
  /** What a form POST claims to come from. Defaults to this site, as a browser sends. */
  origin?: string;
}
/** Each request comes from its own address unless one is given. */
async function visit(path: string, form?: Record<string, string>, options: Options = {}) {
  const response = await handleRequest(
    new Request(`http://localhost:5173${path}`, {
      method: options.method ?? (form ? 'POST' : 'GET'),
      headers: {
        'x-vercel-forwarded-for': options.ip ?? `192.0.2.${nextIp++}`,
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(form ? { origin: options.origin ?? 'http://localhost:5173' } : {}),
      },
      ...(form ? { body: new URLSearchParams(form) } : {}),
    }),
  );
  return {
    status: response.status,
    headers: response.headers,
    location: response.headers.get('Location'),
    cookies: response.headers.getSetCookie(),
    html: await response.text(),
  };
}
type Page = Awaited<ReturnType<typeof visit>>;

const alertIn = (page: Page) => /role="alert"[^>]*>([^<]*)</.exec(page.html)?.[1];
const signInAs = (email: string, options?: Options) =>
  visit('/login', { email, password: PASSWORD }, options);
/** What the browser would send next. A later cookie of the same name replaces an earlier one. */
const cookieFrom = (page: Page) =>
  [...new Map(page.cookies.map((c) => c.split(';')[0]!.split('=') as [string, string]))]
    .map((pair) => pair.join('='))
    .join('; ');
const whoIs = (cookie: string) =>
  getAuthContext(new Request('http://localhost:5173/', { headers: { cookie } }), new Headers());

const sessionsOf = (userId: string) =>
  db.select().from(authSessions).where(eq(authSessions.userId, userId));
const linksOf = (userId: string) =>
  db.select().from(authVerifications).where(eq(authVerifications.value, userId));
const newToken = async (userId: string, kind: 'invite' | 'reset') =>
  new URL((await issueLink(userId, kind)).url).searchParams.get('token')!;
const recordAttempts = async (key: string, n: number) => {
  for (let i = 0; i < n; i++) await reserveLoginAttempt([key]);
};
/** Runs `fn` while no more passwords can be accepted for checking or hashing. */
async function whileQueueIsFull<T>(fn: () => Promise<T>): Promise<T> {
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const hash = vi.spyOn(bcrypt, 'hash').mockImplementation((() => gate) as never);
  const jobs = Array.from({ length: MAX_PASSWORD_JOBS }, () => hashPassword(PASSWORD));
  try {
    return await fn();
  } finally {
    open();
    await Promise.all(jobs);
    hash.mockRestore();
  }
}

/** Where `waitUntil` finds the running request on Vercel. */
const VERCEL_CONTEXT = Symbol.for('@vercel/request-context');

describe('/login', () => {
  it.each([
    ['an admin', ADMIN, '/admin'],
    ['an employer', EMPLOYER, '/employer'],
  ])('signs in %s and sends them to their own pages', async (_, user, home) => {
    const page = await signInAs(user.email);
    expect([page.status, page.location]).toEqual([302, home]);
    const cookie = cookieFrom(page);
    expect(await whoIs(cookie)).toMatchObject({ userId: user.id });
    // Already signed in.
    expect((await visit('/login', undefined, { cookie })).location).toBe(home);
  });

  it(
    'answers alike for a wrong password and for accounts that cannot sign in',
    async () => {
      const wrong = await visit('/login', { email: ADMIN.email, password: 'Wrong-Passw0rd' });
      expect(alertIn(wrong)).toBe(INVALID);
      expect(wrong.cookies).toEqual([]);
      for (const { email } of [UNKNOWN, INVITED, DEACTIVATED]) {
        const page = await signInAs(email);
        expect([page.status, page.html], email).toEqual([wrong.status, wrong.html]);
        expect(page.cookies).toEqual([]);
      }
    },
    SLOW,
  );

  it('says an account is not linked only to someone who knows its password', async () => {
    const page = await signInAs(NO_PROFILE.email);
    expect(alertIn(page)).toBe(NOT_LINKED);
    expect(page.cookies).toEqual([]);
    const wrong = await visit('/login', { email: NO_PROFILE.email, password: 'Wrong-Passw0rd' });
    expect(alertIn(wrong)).toBe(INVALID);
  });

  it('asks for a 15-minute wait at the limit, but not when it is only busy', async () => {
    const busy = await whileQueueIsFull(() => signInAs(ADMIN.email));
    expect(alertIn(busy)).toBe(BUSY);
    await recordAttempts(`email:${ADMIN.email}`, 10);
    expect(alertIn(await signInAs(ADMIN.email))).toBe(THROTTLED);
  });

  it('needs both fields', async () => {
    expect(alertIn(await visit('/login', { email: ' ', password: PASSWORD }))).toBe(
      'Email and password are required.',
    );
  });
});

describe.each([
  { path: '/auth/reset', kind: 'reset', user: EMPLOYER },
  { path: '/auth/accept', kind: 'invite', user: INVITED },
] as const)('$path', ({ path, kind, user }) => {
  const url = (token: string) => `${path}?token=${token}`;
  const submit = (token: string, options?: Options, confirm = NEW_PASSWORD) =>
    visit(url(token), { token, password: NEW_PASSWORD, confirm }, options);
  const expectPrivate = (page: Page) => {
    expect(page.headers.get('Referrer-Policy')).toBe('strict-origin');
    expect(page.headers.get('Cache-Control')).toBe('no-store');
  };
  const expectFormWith = (page: Page, token: string) => {
    expect(page.status).toBe(200);
    expect(page.html).toContain(`<input type="hidden" name="token" value="${token}"/>`);
    expectPrivate(page);
  };
  const expectRefused = (page: Page) => {
    expect([page.status, page.location]).toEqual([302, '/login?error=link-invalid']);
    expectPrivate(page);
  };

  it('opening the link any number of times does not use it up', async () => {
    const token = await newToken(user.id, kind);
    await visit(url(token), undefined, { method: 'HEAD' });
    for (let i = 0; i < 2; i++) expectFormWith(await visit(url(token)), token);
    expect(await linksOf(user.id)).toHaveLength(1);
    expect((await submit(token)).location).not.toContain('error');
  });

  it('refuses a missing, used or expired link', async () => {
    expectRefused(await visit(path));
    expectRefused(await visit(path, { password: NEW_PASSWORD, confirm: NEW_PASSWORD }));

    const used = await newToken(user.id, kind);
    await submit(used);
    expectRefused(await visit(url(used)));
    expectRefused(await submit(used));

    await db
      .update(authUsers)
      .set({ emailVerified: kind === 'reset' })
      .where(eq(authUsers.id, user.id));
    const expired = await newToken(user.id, kind);
    await db
      .update(authVerifications)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authVerifications.value, user.id));
    expectRefused(await visit(url(expired)));
    expectRefused(await submit(expired));
  });

  it.each(['', '.data'])(
    'keeps the address private when the database fails (%s)',
    async (suffix) => {
      const token = await newToken(user.id, kind);
      const link = `${path}${suffix}?token=${token}`;
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const select = vi.spyOn(db, 'select').mockImplementation(() => {
        throw new Error('database unavailable');
      });
      const form = { token, password: NEW_PASSWORD, confirm: NEW_PASSWORD };
      for (const page of [await visit(link), await visit(link, form)]) {
        expect(page.status).toBe(500);
        expectPrivate(page);
      }
      expect(log).toHaveBeenCalled();
      select.mockRestore();
      expect(await linksOf(user.id)).toHaveLength(1);
    },
  );

  it.each([
    `${path.toUpperCase()}/`,
    `${path.slice(0, -1)}%${path.charCodeAt(path.length - 1).toString(16)}`,
  ])('keeps the address private however it is written: %s', async (written) => {
    const token = await newToken(user.id, kind);
    expectFormWith(await visit(`${written}?token=${token}`), token);
  });

  it('keeps the link when the password is refused or the server is busy', async () => {
    const token = await newToken(user.id, kind);
    const short = await visit(url(token), { token, password: 'short', confirm: 'short' });
    expect(alertIn(short)).toBe('Password must be at least 12 characters.');
    expectFormWith(short, token);

    const mismatched = await submit(token, {}, 'Something-Else-1');
    expect(alertIn(mismatched)).toBe('Passwords do not match.');
    expectFormWith(mismatched, token);

    const busy = await whileQueueIsFull(() => submit(token));
    expect(alertIn(busy)).toBe(BUSY);
    expectFormWith(busy, token);

    expect((await submit(token)).location).not.toContain('error');
  });
});

/** Deleting a session fails, with an error that quotes `secret`. Returns what is logged. */
function failToDeleteSessions(secret: string) {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const remove = db.delete.bind(db);
  vi.spyOn(db, 'delete').mockImplementation(((table: never) => {
    if (table === authSessions) throw new Error(`Failed query: params: ${secret}`);
    return remove(table);
  }) as never);
  return log;
}

describe('/auth/reset', () => {
  const reset = async (options?: Options) => {
    const token = await newToken(EMPLOYER.id, 'reset');
    const form = { token, password: NEW_PASSWORD, confirm: NEW_PASSWORD };
    return visit(`/auth/reset?token=${token}`, form, options);
  };

  it(
    'changes the password and ends signed out, whoever was signed in',
    async () => {
      for (const before of [EMPLOYER, ADMIN]) {
        const cookie = cookieFrom(await signInAs(before.email));
        const page = await reset({ cookie });
        expect([page.status, page.location]).toEqual([302, '/login?reset=ok']);
        expect(await sessionsOf(before.id)).toEqual([]);
        expect(page.cookies.join()).toMatch(/session_token=;.*Max-Age=0/i);
        await db.update(authAccounts).set({ password }).where(eq(authAccounts.userId, EMPLOYER.id));
      }
      await reset();
      const signedIn = await visit('/login', { email: EMPLOYER.email, password: NEW_PASSWORD });
      expect(signedIn.location).toBe('/employer');
    },
    SLOW,
  );

  it('signs this browser out even if the earlier session could not be deleted', async () => {
    const cookie = cookieFrom(await signInAs(ADMIN.email));
    const log = failToDeleteSessions(cookie);
    const page = await reset({ cookie });
    expect(page.location).toBe('/login?reset=ok');
    expect(page.cookies.join()).toMatch(/session_token=;.*Max-Age=0/i);
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls.flat().map(String).join()).not.toContain(cookie);
  });
});

describe('/auth/accept', () => {
  const accept = async (options?: Options, suffix = '') => {
    const token = await newToken(INVITED.id, 'invite');
    const form = { token, password: NEW_PASSWORD, confirm: NEW_PASSWORD };
    return visit(`/auth/accept${suffix}?token=${token}`, form, options);
  };

  it.each(['', '.data'])(
    'signs in the invited person and ends the session of whoever was signed in (%s)',
    async (suffix) => {
      const cookie = cookieFrom(await signInAs(ADMIN.email));
      const page = await accept({ cookie }, suffix); // .data is what the browser requests
      if (suffix) expect(page.html).toContain('/employer');
      else expect([page.status, page.location]).toEqual([302, '/employer']);
      expect(page.headers.get('Cache-Control')).toBe('no-store');
      expect(await whoIs(cookieFrom(page))).toMatchObject({ userId: INVITED.id, role: 'employer' });
      expect(await sessionsOf(ADMIN.id)).toEqual([]);
    },
  );

  it('sends an invited admin to the admin pages', async () => {
    await db
      .update(profiles)
      .set({ role: 'admin', employerId: null })
      .where(eq(profiles.userId, INVITED.id));
    expect((await accept()).location).toBe('/admin');
  });

  it('sends them to sign in themselves if signing in fails once the password is set', async () => {
    const cookie = cookieFrom(await signInAs(ADMIN.email));
    await recordAttempts(`email:${INVITED.email}`, 10);
    const limited = await accept({ cookie });
    expect(limited.location).toBe('/login?accept=ok');
    expect(limited.cookies.join()).toMatch(/session_token=;.*Max-Age=0/i);
    expect(await sessionsOf(ADMIN.id)).toEqual([]);
    expect(await sessionsOf(INVITED.id)).toEqual([]);
    expect(alertIn(await visit(limited.location!))).toBe(
      'Your password is set. Sign in with your email and new password.',
    );

    // The same when the earlier session could not be deleted either.
    await db.update(authUsers).set({ emailVerified: false }).where(eq(authUsers.id, INVITED.id));
    const other = cookieFrom(await signInAs(ADMIN.email));
    failToDeleteSessions(other);
    const stuck = await accept({ cookie: other });
    expect(stuck.location).toBe('/login?accept=ok');
    expect(stuck.cookies.join()).toMatch(/session_token=;.*Max-Age=0/i);
    vi.restoreAllMocks();

    // The database failing at that point, rather than the sign-in being refused.
    await db.update(authUsers).set({ emailVerified: false }).where(eq(authUsers.id, INVITED.id));
    await db.delete(loginAttempts);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const insert = db.insert.bind(db);
    vi.spyOn(db, 'insert').mockImplementation(((table: never) => {
      if (table === authSessions) throw new Error('database unavailable');
      return insert(table);
    }) as never);
    expect((await accept()).location).toBe('/login?accept=ok');
    expect(log).toHaveBeenCalled();
  });
});

describe('/auth/forgot', () => {
  const NOT_CONFIGURED =
    'Password resets are handled by your program administrator. ' +
    'Contact them and they’ll send you a link to set a new password.';
  const ask = (email: string, options?: Options) => visit('/auth/forgot', { email }, options);

  /** Turns email on, with a stand-in for the provider. Nothing is sent. */
  function configureEmail() {
    vi.stubEnv('RESEND_API_KEY', 'made-up');
    vi.stubEnv('RESEND_FROM', 'portal@example.com');
    return vi
      .spyOn(getResend().emails, 'send')
      .mockResolvedValue({ data: { id: 'made-up' }, error: null });
  }
  /** Stands in for Vercel. Returns the work each request asked it to wait for. */
  function onVercel() {
    const work: Promise<unknown>[] = [];
    const context = { waitUntil: (promise: Promise<unknown>) => void work.push(promise) };
    Reflect.set(globalThis, VERCEL_CONTEXT, { get: () => context });
    return work;
  }

  it('without email, points to the administrator, sends nothing and makes no link', async () => {
    const page = await visit('/auth/forgot');
    expect(page.html).toContain(NOT_CONFIGURED);
    expect(page.html).not.toContain('<form');
    const work = onVercel();
    const posted = await ask(EMPLOYER.email);
    expect(posted.html).toContain(NOT_CONFIGURED);
    expect(work).toEqual([]);
    expect(await linksOf(EMPLOYER.id)).toEqual([]);
  });

  it('gives every email the same reply, and only a usable account gets a link', async () => {
    const log = vi.spyOn(console, 'error');
    const send = configureEmail();
    const work = onVercel();
    const seen: unknown[] = [];
    for (const { email } of [EMPLOYER, UNKNOWN, INVITED, DEACTIVATED, NO_PROFILE]) {
      const page = await ask(email.toUpperCase());
      seen.push([page.status, [...page.headers], page.html]);
    }
    expect((seen[0] as string[])[2]).toContain('Check your email.');
    for (const reply of seen) expect(reply).toEqual(seen[0]);

    await Promise.all(work);
    expect(work).toHaveLength(5);
    expect(log).not.toHaveBeenCalled(); // having no link to send is not a failure
    expect(send).toHaveBeenCalledTimes(1);
    const [link] = await linksOf(EMPLOYER.id);
    const token = link!.identifier.replace('reset-password:', '');
    expect(send.mock.calls[0]![0]).toMatchObject({
      to: EMPLOYER.email,
      text: expect.stringContaining(`/auth/reset?token=${token}`),
    });
    for (const { id: userId } of [INVITED, DEACTIVATED, NO_PROFILE]) {
      expect(await linksOf(userId)).toEqual([]);
    }
  });

  it('replies without waiting for the email, and hands the rest to Vercel', async () => {
    let finish = () => {};
    const sent = new Promise<void>((resolve) => (finish = resolve));
    const send = configureEmail().mockImplementation((async () => {
      await sent;
      return { data: { id: 'made-up' }, error: null };
    }) as never);
    const work = onVercel();
    expect((await ask(EMPLOYER.email)).html).toContain('Check your email.');
    expect(work).toHaveLength(1);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    finish();
    await work[0];
  });

  it('sends the email off Vercel too', async () => {
    const send = configureEmail();
    await ask(EMPLOYER.email);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it('never shows or logs the link or the address, even when sending fails', async () => {
    const logs = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const logged = () => logs.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');
    configureEmail().mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: `bad address ${EMPLOYER.email}` },
    });
    const work = onVercel();
    const page = await ask(EMPLOYER.email);
    await Promise.all(work);
    const token = (await linksOf(EMPLOYER.id))[0]!.identifier.replace('reset-password:', '');
    expect(page.html).not.toContain(token);
    expect(logged()).toContain('validation_error');
    expect(logged()).not.toContain('returning the link'); // it was thrown away

    // A database failure in the background must not become an unhandled rejection either.
    vi.spyOn(db, 'select').mockImplementation((() => {
      throw new Error(`Failed query: params: ${EMPLOYER.email}`);
    }) as never);
    await ask(EMPLOYER.email);
    await Promise.all(work);
    expect(logged()).toContain('sending a reset link failed');
    expect(logged()).not.toContain(token);
    expect(logged()).not.toContain(EMPLOYER.email);
  });

  it('is limited per email and per address, alike for known and unknown emails', async () => {
    const send = configureEmail();
    const work = onVercel();
    const replies = [];
    for (const { email } of [EMPLOYER, UNKNOWN]) {
      for (let i = 0; i < 10; i++) {
        expect((await ask(email)).html).toContain('Check your email.');
      }
      replies.push(await ask(email));
    }
    expect(alertIn(replies[0]!)).toBe(THROTTLED);
    expect(replies[1]!.html).toBe(replies[0]!.html);
    await Promise.all(work);
    expect(send).toHaveBeenCalledTimes(10);

    const ip = '198.51.100.7';
    for (let i = 0; i < 10; i++) await ask(`pages-test-${i}@example.com`, { ip });
    expect(alertIn(await ask(ADMIN.email, { ip }))).toBe(THROTTLED);
    // Neither limit touches signing in.
    expect((await signInAs(EMPLOYER.email, { ip })).location).toBe('/employer');
  });

  it('still works for someone locked out of signing in', async () => {
    const send = configureEmail();
    const work = onVercel();
    await recordAttempts(`email:${EMPLOYER.email}`, 10);
    await ask(EMPLOYER.email);
    await Promise.all(work);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('needs an email', async () => {
    configureEmail();
    expect(alertIn(await ask('  '))).toBe('Email is required.');
    expect(await db.select().from(loginAttempts)).toEqual([]);
  });
});

describe('/sign-out', () => {
  it('ends the session on POST, and only on POST', async () => {
    const cookie = cookieFrom(await signInAs(ADMIN.email));
    expect((await visit('/sign-out', undefined, { cookie })).location).toBe('/login');
    expect(await sessionsOf(ADMIN.id)).toHaveLength(1);

    const page = await visit('/sign-out', {}, { cookie });
    expect([page.status, page.location]).toEqual([302, '/login']);
    expect(page.cookies.join()).toMatch(/session_token=;.*Max-Age=0/i);
    expect(await sessionsOf(ADMIN.id)).toEqual([]);
  });
});

// Otherwise another site could sign a visitor in to somebody else's account.
describe('forms sent from elsewhere', () => {
  // `null` is what a browser sends from a page whose referrer policy hides everything.
  it.each(['https://elsewhere.example', 'null'])('are refused (%s)', async (origin) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const token = await newToken(INVITED.id, 'invite');
    const accept = { token, password: NEW_PASSWORD, confirm: NEW_PASSWORD };
    const signIn = { email: ADMIN.email, password: PASSWORD };
    for (const suffix of ['', '.data']) {
      for (const page of [
        await visit(`/login${suffix}`, signIn, { origin }),
        await visit(`/auth/accept${suffix}?token=${token}`, accept, { origin }),
      ]) {
        expect(page.status).toBe(400);
        expect(page.cookies).toEqual([]);
      }
    }
    expect(await linksOf(INVITED.id)).toHaveLength(1);
    expect(await db.select().from(authAccounts).where(eq(authAccounts.userId, INVITED.id))).toEqual(
      [],
    );
    for (const { id: userId } of [ADMIN, INVITED]) expect(await sessionsOf(userId)).toEqual([]);
    expect(await db.select().from(loginAttempts)).toEqual([]);

    // The same forms from this site work.
    expect((await visit('/login', signIn)).location).toBe('/admin');
    expect((await visit(`/auth/accept?token=${token}`, accept)).location).toBe('/employer');
  });
});

it('/auth/callback is gone', async () => {
  const page = await visit('/auth/callback?code=x&next=/auth/reset');
  expect(page.status).toBe(404);
  expect(page.html).toContain('Page not found.');
});

it('an address that cannot be decoded is an ordinary 404', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await visit('/%E0%A4')).status).toBe(404);
});
