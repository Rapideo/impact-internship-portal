// Where an admin is shown an invite or reset link, requested with a real session against a real
// database. The link lets whoever holds it set a password, so it may appear once, in the reply
// to the form that made it, and nowhere else.
//
// Owns every user whose email starts with `one-time-link-`, and the employer below.
// Never sends email: `sendEmail` is replaced.
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';
import bcrypt from 'bcryptjs';
import { eq, like, ne, and, sql } from 'drizzle-orm';
import {
  authAccounts,
  authUsers,
  authVerifications,
  employers,
  loginAttempts,
  profiles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('~/lib/email.server', async (original) => ({
  ...(await original<typeof import('~/lib/email.server')>()),
  sendEmail,
}));
vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { checkLink } from '~/lib/account-links.server';
import * as adminQueries from '~/lib/admin-queries.server';
import * as users from '~/lib/users.server';
import { alertIn, cookieFrom, visit, type Page } from './app-handler';

const PASSWORD = 'Made-Up-Passw0rd';
const id = (n: number) => `bcbcbcbc-0000-4000-8000-00000000000${n}`;
const EMPLOYER = id(9);
const ADMIN = { id: id(1), email: 'one-time-link-admin@example.com' };
const ACTIVE = { id: id(2), email: 'one-time-link-active@example.com' };
const INVITED = { id: id(3), email: 'one-time-link-invited@example.com' };
const DEACTIVATED = { id: id(4), email: 'one-time-link-deactivated@example.com' };
const NEW_EMAIL = 'one-time-link-new@example.com';
const OURS = like(authUsers.email, 'one-time-link-%');

const manage = (user: { id: string }) => `/admin/settings/users/${user.id}`;
const employerPage = `/admin/settings/employers/${EMPLOYER}`;

async function removeUsers(which = OURS) {
  await db.delete(authUsers).where(which);
  await db
    .delete(authVerifications)
    .where(sql`${authVerifications.value} NOT IN (SELECT id::text FROM auth.users)`);
}
async function removeFixtures() {
  await removeUsers();
  await db.delete(employers).where(eq(employers.id, EMPLOYER));
  await db.delete(loginAttempts);
}

let cookie: string;
beforeAll(async () => {
  await removeFixtures();
  await db.insert(employers).values({ id: EMPLOYER, name: 'One-Time Link Test Employer' });
  await db.insert(authUsers).values({ ...ADMIN, emailVerified: true });
  await db.insert(profiles).values({ userId: ADMIN.id, role: 'admin' });
  await db.insert(authAccounts).values({
    userId: ADMIN.id,
    accountId: ADMIN.id,
    providerId: 'credential',
    password: await bcrypt.hash(PASSWORD, 4),
  });
  cookie = cookieFrom(await visit('/login', { email: ADMIN.email, password: PASSWORD }));
});

let logs: { mock: { calls: unknown[][] } }[];
beforeEach(async () => {
  configureEmail(false);
  sendEmail.mockReset().mockResolvedValue(undefined);
  await removeUsers(and(OURS, ne(authUsers.id, ADMIN.id)));
  await db.delete(authVerifications).where(eq(authVerifications.value, ADMIN.id));
  await db.insert(authUsers).values([
    { ...ACTIVE, emailVerified: true },
    { ...DEACTIVATED, emailVerified: true, deactivatedAt: new Date() },
  ]);
  await db.insert(profiles).values([
    { userId: ACTIVE.id, role: 'admin' },
    { userId: DEACTIVATED.id, role: 'admin' },
  ]);
  logs = (['log', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
});
afterEach(() => vi.restoreAllMocks());
afterAll(removeFixtures);

function configureEmail(on: boolean) {
  vi.stubEnv('RESEND_API_KEY', on ? 'made-up' : '');
  vi.stubEnv('RESEND_FROM', on ? 'portal@example.com' : '');
}
async function addInvited() {
  await db.insert(authUsers).values({ ...INVITED, emailVerified: false });
  await db.insert(profiles).values({ userId: INVITED.id, role: 'employer', employerId: EMPLOYER });
}
const ourUsers = () => db.select().from(authUsers).where(OURS);
const post = (path: string, form: Record<string, string>) => visit(path, form, { cookie });
const get = (path: string) => visit(path, undefined, { cookie });
const dataPath = (path: string) => `${path}.data`;
const ourLinks = () =>
  db
    .select()
    .from(authVerifications)
    .where(sql`${authVerifications.value} IN (SELECT id::text FROM auth.users WHERE ${OURS})`);
/** The token of the link in a page or an email, which must be the only link our users have. */
async function tokenIn(text: string) {
  const token = /\?token=([\w-]{43})(?![\w-])/.exec(text)![1]!;
  expect(await ourLinks()).toHaveLength(1);
  expect(await checkLink(token)).not.toBeNull();
  return token;
}
const emailedToken = () => tokenIn((sendEmail.mock.calls[0]![0] as { text: string }).text);

const FORMS = [
  {
    name: 'a new invite',
    path: '/admin/settings/users/new',
    form: { email: NEW_EMAIL, role: 'admin', credential: 'invite' },
    label: 'Invite link',
    to: NEW_EMAIL,
    whenEmailed: '/admin/settings/users?created=1',
  },
  {
    name: 'a resent invite',
    before: addInvited,
    path: manage(INVITED),
    form: { intent: 'resend' },
    label: 'Invite link',
    to: INVITED.email,
    whenEmailed: '/admin/settings/users?resent=1',
  },
  {
    name: 'an employer invite',
    path: employerPage,
    form: { intent: 'invite', email: NEW_EMAIL },
    label: 'Invite link',
    to: NEW_EMAIL,
    whenEmailed: `${employerPage}?account=invited`,
  },
  {
    name: 'a resent employer invite',
    before: addInvited,
    path: employerPage,
    form: { intent: 'resend' },
    label: 'Invite link',
    to: INVITED.email,
    whenEmailed: `${employerPage}?account=resent`,
  },
  {
    name: 'a password reset',
    path: manage(ACTIVE),
    form: { intent: 'reset-link' },
    label: 'Reset link',
    to: ACTIVE.email,
    whenEmailed: null,
  },
] as {
  name: string;
  before?: () => Promise<void>;
  path: string;
  form: Record<string, string>;
  label: string;
  to: string;
  whenEmailed: string | null;
}[];

const expectPrivateReply = (page: Page) => {
  expect([page.status, page.location]).toEqual([200, null]);
  expect(page.headers.get('Cache-Control')).toBe('no-store');
};

describe.each(FORMS)('$name', ({ before, path, form, label, to, whenEmailed }) => {
  beforeEach(() => before?.());

  it('shows the link once, on the page and nowhere else', async () => {
    const page = await post(path, form);
    expectPrivateReply(page);
    const token = await tokenIn(page.html);
    expect(page.html).toMatch(new RegExp(`<input[^>]*value="http[^"]*\\?token=${token}"`));
    expect(page.html).toContain(label);
    expect(page.html).toContain(`Send this link to ${to} yourself.`);
    expect(page.html).not.toContain('The email could not be sent.');
    expect(sendEmail).not.toHaveBeenCalled();

    // Opening the page again, or the browser fetching its data again.
    for (const address of [path, dataPath(path), '/admin/settings/users']) {
      const again = await get(address);
      expect(again.status).toBe(200);
      expect(again.html).not.toContain(token);
    }
    expect(
      inspect(
        logs.map((l) => l.mock.calls),
        { depth: 9 },
      ),
    ).not.toContain(token);
  });

  it('keeps the data reply out of caches too', async () => {
    const reply = await post(dataPath(path), form);
    expectPrivateReply(reply);
    expect(await tokenIn(reply.html)).toBeTruthy();
  });

  it('with email on, sends the link and does not show it', async () => {
    configureEmail(true);
    const page = await post(path, form);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(page.location).toBe(whenEmailed);
    expect(page.html).not.toContain(await emailedToken());
    if (!whenEmailed) expect(page.html).toContain(`Reset link emailed to ${ACTIVE.email}.`);
  });

  it('shows the link, and says so, if the email fails', async () => {
    configureEmail(true);
    sendEmail.mockRejectedValue(new Error('made up'));
    const page = await post(path, form);
    expectPrivateReply(page);
    const token = await emailedToken();
    expect(page.html).toContain(`?token=${token}"`);
    expect(page.html).toContain('The email could not be sent.');
    expect(
      inspect(
        logs.map((l) => l.mock.calls),
        { depth: 9 },
      ),
    ).not.toContain(token);
  });
});

it('a link is kept out of caches even if the page then fails to load', async () => {
  vi.spyOn(adminQueries, 'listAllEmployers').mockRejectedValueOnce(new Error('made up'));
  const page = await post(manage(ACTIVE), { intent: 'reset-link' });
  expect(page.status).toBe(500);
  expect(await ourLinks()).toHaveLength(1);
  expect(page.headers.get('Cache-Control')).toBe('no-store');
});

describe('a new invite', () => {
  const { path, form } = FORMS[0]!;

  it('leads on to the new account, and has no form to send twice', async () => {
    const page = await post(path, form);
    const [user] = await db.select().from(authUsers).where(eq(authUsers.email, NEW_EMAIL));
    expect(page.html).toContain(`href="${manage(user!)}"`);
    expect(page.html).not.toContain('name="credential"');
  });

  it('a refresh that sends the form again makes no second account', async () => {
    const token = await tokenIn((await post(path, form)).html);
    const before = await ourUsers();
    const again = await post(path, form);
    expect(alertIn(again)).toBe('An account with that email already exists.');
    expect(again.html).not.toContain(token);
    expect(await ourUsers()).toEqual(before);
    expect(await checkLink(token)).not.toBeNull();
    expect(await ourLinks()).toHaveLength(1);
  });
});

describe('Create reset link', () => {
  const button = 'Create reset link';
  const reset = { intent: 'reset-link' };

  it('is offered for active accounts, including your own', async () => {
    await addInvited();
    for (const user of [ACTIVE, ADMIN]) expect((await get(manage(user))).html).toContain(button);
    for (const user of [INVITED, DEACTIVATED]) {
      expect((await get(manage(user))).html).not.toContain(button);
    }
    expect(await tokenIn((await post(manage(ADMIN), reset)).html)).toBeTruthy();
  });

  it('says who was emailed, even if the account cannot be read again', async () => {
    configureEmail(true);
    sendEmail.mockImplementation(async () => {
      vi.spyOn(users, 'getAccount').mockRejectedValue(new Error('made up'));
    });
    const reply = await post(dataPath(manage(ACTIVE)), reset);
    expect(reply.html).toContain(`Reset link emailed to ${ACTIVE.email}.`);
  });

  it('is refused for the others, whatever the page offered', async () => {
    await addInvited();
    for (const [user, message] of [
      [INVITED, 'This invite has not been accepted yet. Resend the invite instead.'],
      [DEACTIVATED, 'This account is deactivated.'],
      [{ id: id(8) }, 'Account not found.'],
    ] as const) {
      const reply = await post(dataPath(manage(user)), reset);
      expect(reply.html).toContain(message);
      expect(reply.html).not.toContain('token=');
    }
    expect(await ourLinks()).toEqual([]);
  });
});

describe("the employer page's account card", () => {
  const card = (page: Page) => page.html.slice(page.html.indexOf('EMPLOYER LOGIN'));
  /** Oldest first. Returns their ids. */
  async function addAccounts(...added: { email: string; verified?: true; deactivated?: true }[]) {
    const ids: string[] = [];
    for (const [i, { email, verified, deactivated }] of added.entries()) {
      const [user] = await db
        .insert(authUsers)
        .values({
          email,
          emailVerified: !!verified,
          deactivatedAt: deactivated ? new Date() : null,
          createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
        })
        .returning();
      await db
        .insert(profiles)
        .values({ userId: user!.id, role: 'employer', employerId: EMPLOYER });
      ids.push(user!.id);
    }
    return ids;
  }
  const A = 'one-time-link-a@example.com';
  const B = 'one-time-link-b@example.com';

  it('names the person whose link Resend makes, not a newer deactivated one', async () => {
    await addAccounts({ email: A }, { email: B, deactivated: true });
    expect((await get(employerPage)).html).toContain(`Invited <strong>${A}</strong>`);
    const page = await post(employerPage, { intent: 'resend' });
    expect(await checkLink(await tokenIn(page.html))).toMatchObject({ email: A });
    expect(card(page)).toContain(`Invited <strong>${A}</strong>`);
    expect(card(page)).toContain(`Send this link to ${A} yourself.`);
    expect(page.html).not.toContain(B);
  });

  it('shows an account in use before newer deactivated and pending ones', async () => {
    await addAccounts(
      { email: A, verified: true },
      { email: B, verified: true, deactivated: true },
      { email: INVITED.email },
    );
    const page = await get(employerPage);
    expect(page.html).toContain(`Signed in as <strong>${A}</strong>`);
    expect(page.html).not.toContain(B);
    // The card offers no Resend here, so it must not quietly pick someone else.
    const reply = await post(employerPage, { intent: 'resend' });
    expect(alertIn(reply)).toBe('No pending invite to resend for this employer.');
    expect(await ourLinks()).toEqual([]);
  });

  it('shows a pending invite before a deactivated account that was in use', async () => {
    await addAccounts({ email: A }, { email: B, verified: true, deactivated: true });
    const page = await get(employerPage);
    expect(page.html).toContain(`Invited <strong>${A}</strong>`);
    expect(page.html).not.toContain(B);
  });

  it.each([
    ['invited', {}],
    ['in use', { verified: true }],
  ] as const)('says that the only login is deactivated (was %s)', async (_, was) => {
    await addAccounts({ email: A, deactivated: true }, { email: B, deactivated: true, ...was });
    const shown = card(await get(employerPage));
    expect(shown).toContain('<span class="pill pill--neutral">Deactivated</span>');
    expect(shown).toContain(
      `<strong>${B}</strong> is deactivated. Reactivate it in Settings → Users.`,
    );
    expect(shown).not.toMatch(/value="(resend|invite)"|Invited|Signed in as|Cancel invite/);
    expect(shown).toContain('Revoke access');
    const page = await post(employerPage, { intent: 'resend' });
    expect(alertIn(page)).toBe('No pending invite to resend for this employer.');
    expect(await ourLinks()).toEqual([]);
  });

  it('shows why an invite was refused', async () => {
    const page = await post(employerPage, {
      intent: 'invite',
      email: 'one-time-link-typo@example',
    });
    expect(alertIn(page)).toBe('Enter a valid email address.');
    expect(alertIn(await post(employerPage, { intent: 'invite', email: ' ' }))).toBe(
      'Email is required.',
    );
  });

  describe('Cancel invite and Revoke access', () => {
    const CHANGED =
      'This account has changed since you opened the page. Check it again before removing it.';
    /** What the page's own hidden form would send. */
    function revokeForm(page: Page): Record<string, string> {
      const form = /<form[^>]*id="employer-account-revoke-form"[^]*?<\/form>/.exec(page.html)![0];
      const inputs = form.matchAll(/name="([^"]*)" value="([^"]*)"/g);
      return Object.fromEntries([...inputs].map(([, name, value]) => [name, value]));
    }
    const openForm = async () => revokeForm(await get(employerPage));
    const employerLogins = async () => {
      const logins = await db
        .select({ email: authUsers.email })
        .from(authUsers)
        .innerJoin(profiles, eq(profiles.userId, authUsers.id))
        .where(eq(profiles.employerId, EMPLOYER));
      return logins.map((login) => login.email);
    };
    function expectRefused(page: Page) {
      expect([page.status, page.location]).toEqual([200, null]);
      expect(alertIn(page)).toBe(CHANGED);
    }
    async function signInAsEmployer(user: { id: string; email: string }) {
      await db.insert(authAccounts).values({
        userId: user.id,
        accountId: user.id,
        providerId: 'credential',
        password: await bcrypt.hash(PASSWORD, 4),
      });
      return cookieFrom(await visit('/login', { email: user.email, password: PASSWORD }));
    }

    it('removes only the login shown, ends its session and link, then shows the next', async () => {
      const [a, b] = await addAccounts({ email: A, verified: true }, { email: B, verified: true });
      const theirs = await signInAsEmployer({ id: b!, email: B });
      const colleagues = await signInAsEmployer({ id: a!, email: A });
      const token = await tokenIn((await post(manage({ id: b! }), { intent: 'reset-link' })).html);
      const opens = (as: string) => visit('/employer', undefined, { cookie: as });
      expect((await opens(theirs)).status).toBe(200);

      const form = await openForm();
      expect(form).toEqual({ intent: 'revoke', accountId: b, shownStatus: 'active' });
      const page = await post(employerPage, form);
      expect(page.location).toBe(`${employerPage}?account=revoked`);
      expect(await employerLogins()).toEqual([A]);
      expect((await opens(theirs)).location).toBe('/login');
      expect((await opens(colleagues)).status).toBe(200);
      expect(await checkLink(token)).toBeNull();
      expect((await get(`/auth/reset?token=${token}`)).location).toBe('/login?error=link-invalid');
      const after = await get(page.location!);
      expect(after.html).toContain(`Signed in as <strong>${A}</strong>`);
      expect(after.html).toContain('Access revoked.');
    });

    it('cancels the invite shown, not a login added since', async () => {
      await addAccounts({ email: A });
      const form = await openForm();
      expect(form).toMatchObject({ intent: 'revoke', shownStatus: 'pending' });
      await addAccounts({ email: B, verified: true });
      const { location } = await post(employerPage, form);
      expect(location).toBe(`${employerPage}?account=cancelled`);
      expect(await employerLogins()).toEqual([B]);
      const after = await get(location!);
      expect(after.html).toContain('Invite cancelled.');
      expect(after.html).not.toContain('Access revoked.');
    });

    it('refuses an invite accepted since, and shows it as active', async () => {
      const [a] = await addAccounts({ email: A });
      const form = await openForm();
      await db.update(authUsers).set({ emailVerified: true }).where(eq(authUsers.id, a!));
      const page = await post(employerPage, form);
      expectRefused(page);
      expect(card(page)).toContain(`Signed in as <strong>${A}</strong>`);
      expect(revokeForm(page)).toEqual({ ...form, shownStatus: 'active' });
      expect(await employerLogins()).toEqual([A]);
    });

    it('refuses the same form sent twice, and shows who is left', async () => {
      await addAccounts({ email: A, verified: true }, { email: B, verified: true });
      const form = await openForm();
      await post(employerPage, form);
      const again = await post(employerPage, form);
      expectRefused(again);
      expect(card(again)).toContain(`Signed in as <strong>${A}</strong>`);
      expect(await employerLogins()).toEqual([A]);
    });

    it('says so when nobody is left to show', async () => {
      await addAccounts({ email: A });
      const form = await openForm();
      await post(employerPage, form);
      const again = await post(employerPage, form);
      expectRefused(again);
      expect(card(again)).toContain('No account');
    });

    it.each([
      ['invited', { email: A, deactivated: true }],
      ['in use', { email: A, verified: true, deactivated: true }],
    ] as const)('removes a deactivated account that was %s', async (_, account) => {
      await addAccounts(account);
      const form = await openForm();
      expect(form).toMatchObject({ shownStatus: 'deactivated' });
      expect((await post(employerPage, form)).location).toBe(`${employerPage}?account=revoked`);
      expect(await employerLogins()).toEqual([]);
    });

    it.each([
      ['pending', { email: A }, new Date()],
      ['active', { email: A, verified: true }, new Date()],
      ['deactivated', { email: A, deactivated: true }, null],
      ['deactivated', { email: A, verified: true, deactivated: true }, null],
    ] as const)(
      'refuses an account shown as %s if it was deactivated or reactivated since (%o)',
      async (shownStatus, account, deactivatedAt) => {
        const [a] = await addAccounts(account);
        const form = await openForm();
        expect(form).toMatchObject({ shownStatus });
        await db.update(authUsers).set({ deactivatedAt }).where(eq(authUsers.id, a!));
        const page = await post(employerPage, form);
        expectRefused(page);
        expect(revokeForm(page).shownStatus).not.toBe(shownStatus);
        expect(await employerLogins()).toEqual([A]);
      },
    );

    // A status that is not checked must not pass for "pending", which is what it is here.
    it.each([
      ['no status', {}],
      ['an empty status', { shownStatus: '' }],
      ['a status the card has no button for', { shownStatus: 'none' }],
      ['a made-up status', { shownStatus: 'PENDING' }],
    ])('refuses to cancel an invite when sent %s', async (_, status) => {
      const [accountId] = await addAccounts({ email: A });
      const page = await post(employerPage, { intent: 'revoke', accountId: accountId!, ...status });
      expectRefused(page);
      expect(card(page)).toContain(`Invited <strong>${A}</strong>`);
      expect(await employerLogins()).toEqual([A]);
    });

    describe('refuses, and removes nobody, when sent', () => {
      const OTHER_EMPLOYER = id(7);
      const removeOther = async () => {
        await db.delete(authUsers).where(eq(authUsers.email, B));
        await db.delete(employers).where(eq(employers.id, OTHER_EMPLOYER));
      };
      let ids: Record<'shown' | 'elsewhere', string>;
      beforeEach(async () => {
        await removeOther();
        const [shown, elsewhere] = await addAccounts(
          { email: A, verified: true },
          { email: B, verified: true },
        );
        ids = { shown: shown!, elsewhere: elsewhere! };
        await db.insert(employers).values({ id: OTHER_EMPLOYER, name: 'Another Link Employer' });
        await db
          .update(profiles)
          .set({ employerId: OTHER_EMPLOYER })
          .where(eq(profiles.userId, ids.elsewhere));
      });
      afterEach(removeOther);

      it.each([
        ["another employer's login", () => ({ accountId: ids.elsewhere, shownStatus: 'active' })],
        ["an admin's login", () => ({ accountId: ACTIVE.id, shownStatus: 'active' })],
        ["the admin's own login", () => ({ accountId: ADMIN.id, shownStatus: 'active' })],
        ['an id nobody has', () => ({ accountId: id(8), shownStatus: 'active' })],
        ['neither id nor status', () => ({})],
        ['no id', () => ({ shownStatus: 'active' })],
        ['an empty id', () => ({ accountId: '', shownStatus: 'active' })],
        ['an id that is not a UUID', () => ({ accountId: "x' OR 1=1", shownStatus: 'active' })],
        ['an id with a null byte', () => ({ accountId: `${ids.shown}\0`, shownStatus: 'active' })],
        ['no status', () => ({ accountId: ids.shown })],
        [
          'a status the card has no button for',
          () => ({ accountId: ids.shown, shownStatus: 'none' }),
        ],
        ['a made-up status', () => ({ accountId: ids.shown, shownStatus: 'constructor' })],
        ['another status', () => ({ accountId: ids.shown, shownStatus: 'pending' })],
        ['deactivated', () => ({ accountId: ids.shown, shownStatus: 'deactivated' })],
      ] as [string, () => Record<string, string>][])('%s', async (_, fields) => {
        const before = await ourUsers();
        const page = await post(employerPage, { intent: 'revoke', ...fields() });
        expectRefused(page);
        expect(card(page)).toContain(`Signed in as <strong>${A}</strong>`);
        expect(await ourUsers()).toEqual(before);
        for (const level of logs) expect(level.mock.calls).toEqual([]);
      });
    });
  });
});
