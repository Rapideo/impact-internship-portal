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
/** The only link our users have: each test makes one. */
async function newToken() {
  const links = await ourLinks();
  expect(links).toHaveLength(1);
  return links[0]!.identifier.replace('reset-password:', '');
}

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
    const token = await newToken();
    expect(await checkLink(token)).not.toBeNull();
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
    expect(reply.html).toContain(await newToken());
  });

  it('with email on, sends the link and does not show it', async () => {
    configureEmail(true);
    const page = await post(path, form);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(page.location).toBe(whenEmailed);
    expect(page.html).not.toContain(await newToken());
    if (!whenEmailed) expect(page.html).toContain(`Reset link emailed to ${ACTIVE.email}.`);
  });

  it('shows the link, and says so, if the email fails', async () => {
    configureEmail(true);
    sendEmail.mockRejectedValue(new Error('made up'));
    const page = await post(path, form);
    expectPrivateReply(page);
    const token = await newToken();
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
  expect(await newToken()).toBeTruthy();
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
    await post(path, form);
    const before = await ourUsers();
    const token = await newToken();
    const again = await post(path, form);
    expect(alertIn(again)).toBe('An account with that email already exists.');
    expect(again.html).not.toContain(token);
    expect(await ourUsers()).toEqual(before);
    expect(await newToken()).toBe(token);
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
    expect((await post(manage(ADMIN), reset)).html).toContain(await newToken());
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
  /** Oldest first. */
  async function addAccounts(...added: { email: string; verified?: true; deactivated?: true }[]) {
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
    }
  }
  const A = 'one-time-link-a@example.com';
  const B = 'one-time-link-b@example.com';

  it('names the person whose link Resend makes, not a newer deactivated one', async () => {
    await addAccounts({ email: A }, { email: B, deactivated: true });
    expect((await get(employerPage)).html).toContain(`Invited <strong>${A}</strong>`);
    const page = await post(employerPage, { intent: 'resend' });
    expect(await checkLink(await newToken())).toMatchObject({ email: A });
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

  it('with only deactivated accounts, still shows one but resends nothing', async () => {
    await addAccounts({ email: A, deactivated: true }, { email: B, deactivated: true });
    expect((await get(employerPage)).html).toContain(`Invited <strong>${B}</strong>`);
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

  it('revokes access', async () => {
    await addInvited();
    const page = await post(employerPage, { intent: 'revoke' });
    expect(page.location).toBe(`${employerPage}?account=revoked`);
    expect((await ourUsers()).map((u) => u.id)).not.toContain(INVITED.id);
  });
});
