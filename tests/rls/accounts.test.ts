// Creating, inviting, deactivating and deleting accounts against a real database.
//
// Owns every user whose email starts with `account-test-`, and one employer with its cohort
// and intern. Never sends email: `sendEmail` is replaced and the Resend settings are blank.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { and, eq, inArray, isNull, like, not, sql } from 'drizzle-orm';
import {
  assessmentSubmissions,
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
  cohorts,
  employers,
  interns,
  loginAttempts,
  profiles,
  programInfo,
} from '../../db/schema';
import { db } from '~/lib/db.server';

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('~/lib/email.server', async (original) => ({
  ...(await original<typeof import('~/lib/email.server')>()),
  sendEmail,
}));
vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { checkLink, redeemLink, type Delivery } from '~/lib/account-links.server';
import { signIn } from '~/lib/auth.server';
import {
  employerAccount,
  inviteEmployerUser,
  resendEmployerInvite,
  revokeEmployerAccess,
} from '~/lib/invites.server';
import {
  cancelInvite,
  changeAccountRole,
  createAccountWithPassword,
  createResetLink,
  deactivateAccount,
  deleteAccount,
  getAccount,
  inviteAccount,
  listAccounts,
  reactivateAccount,
  resendInvite,
} from '~/lib/users.server';

const PASSWORD = 'Made-Up-Passw0rd';
const SLOW = 20_000; // for tests that hash several passwords
const EMPLOYER = 'aeaeaeae-0000-4000-8000-0000000000e1';
const COHORT = 'aeaeaeae-0000-4000-8000-0000000000c1';
const INTERN = 'aeaeaeae-0000-4000-8000-0000000000a1';
const MISSING = 'aeaeaeae-0000-4000-8000-0000000000ff';
const OTHER_EMPLOYER = 'aeaeaeae-0000-4000-8000-0000000000e2';
/** What the employer page says when it will not remove an account. */
const CHANGED =
  'This account has changed since you opened the page. Check it again before removing it.';
const OURS = like(authUsers.email, 'account-test-%');
const email = (name: string) => `account-test-${name}@example.com`;

async function removeFixtures() {
  await db.delete(assessmentSubmissions).where(eq(assessmentSubmissions.internId, INTERN));
  await db.delete(authUsers).where(OURS);
  // Links have no foreign key: remove those whose account is gone.
  await db
    .delete(authVerifications)
    .where(sql`${authVerifications.value} NOT IN (SELECT id::text FROM auth.users)`);
  await db.delete(interns).where(eq(interns.id, INTERN));
  await db.delete(employers).where(inArray(employers.id, [EMPLOYER, OTHER_EMPLOYER]));
  await db.delete(loginAttempts);
}

beforeEach(async () => {
  vi.stubEnv('RESEND_API_KEY', '');
  vi.stubEnv('RESEND_FROM', '');
  sendEmail.mockReset().mockResolvedValue(undefined);
  await removeFixtures();
  await db.insert(employers).values({ id: EMPLOYER, name: 'Account Test Employer' });
});
afterEach(() => vi.restoreAllMocks());
afterAll(removeFixtures);

const admin = (name: string) => ({ email: email(name), role: 'admin' as const, employerId: null });
const employer = (name: string) => ({
  email: email(name),
  role: 'employer' as const,
  employerId: EMPLOYER,
});

/** An active account, without the slow password hash. */
async function activeAccount(name: string, role: 'admin' | 'employer' = 'admin') {
  const [user] = await db
    .insert(authUsers)
    .values({ email: email(name), emailVerified: true })
    .returning();
  await db
    .insert(profiles)
    .values({ userId: user!.id, role, employerId: role === 'admin' ? null : EMPLOYER });
  return user!.id;
}
const signInAs = (address: string) =>
  signIn(new Request('http://localhost:5173/login'), new Headers(), {
    email: address,
    password: PASSWORD,
  });
const status = async (userId: string) => (await getAccount(userId))?.status;
const linksOf = (userId: string) =>
  db.select().from(authVerifications).where(eq(authVerifications.value, userId));
const ourUsers = () => db.select().from(authUsers).where(OURS);
function tokenIn(delivery: Delivery): string {
  if (delivery.delivered !== 'link') throw new Error('expected a link');
  return new URL(delivery.url).searchParams.get('token')!;
}

describe('createAccountWithPassword', () => {
  it('creates an active account that can sign in', async () => {
    const { userId } = await createAccountWithPassword({ ...employer('new'), password: PASSWORD });
    expect(await getAccount(userId)).toEqual({
      userId,
      ...employer('new'),
      employerName: 'Account Test Employer',
      status: 'active',
    });
    expect(await signInAs(email('new'))).toEqual({
      ok: true,
      auth: { userId, ...employer('new') },
    });
  });

  it('refuses an email already in use, whatever its capitals', async () => {
    await activeAccount('taken');
    const again = { ...admin('taken'), email: ` ${email('taken').toUpperCase()} ` };
    const message = 'An account with that email already exists.';
    await expect(createAccountWithPassword({ ...again, password: PASSWORD })).rejects.toThrow(
      message,
    );
    await expect(inviteAccount(again)).rejects.toThrow(message);
    expect(await ourUsers()).toHaveLength(1);
  });

  // Signing in refuses such an address, so the account could never be used.
  it('refuses an address that signing in would not accept, before storing anything', async () => {
    const typos = [
      'account-test-typo@example',
      'account-test-typo@@example.com',
      'account-test-typo',
    ];
    for (const typo of [
      ...typos,
      'account-test-typö@example.com',
      'account-test typo@example.com',
    ]) {
      const message = 'Enter a valid email address.';
      const args = { ...admin('typo'), email: typo };
      await expect(createAccountWithPassword({ ...args, password: PASSWORD })).rejects.toThrow(
        message,
      );
      await expect(inviteAccount(args)).rejects.toThrow(message);
      await expect(inviteEmployerUser({ employerId: EMPLOYER, email: typo })).rejects.toThrow(
        message,
      );
    }
    expect(await ourUsers()).toEqual([]);
    await inviteAccount({ ...admin('typo'), email: ` ${email('typo').toUpperCase()} ` });
    expect(await ourUsers()).toMatchObject([{ email: email('typo') }]);
  });

  it('refuses a password that is too short or over 72 bytes', async () => {
    for (const [password, message] of [
      ['eleven-char', 'at least 12 characters'],
      ['é'.repeat(36) + 'x', 'too long'],
    ] as const) {
      await expect(createAccountWithPassword({ ...admin('new'), password })).rejects.toThrow(
        message,
      );
    }
    expect(await ourUsers()).toEqual([]);
  });

  it('leaves no user behind when the profile cannot be stored, and names nobody', async () => {
    const failure = (await createAccountWithPassword({
      ...employer('orphan'),
      employerId: MISSING,
      password: PASSWORD,
    }).catch((e: unknown) => e)) as Error;
    expect(failure.message).toBe('Auth: creating the account failed (23503)');
    expect(failure.stack).not.toContain('orphan');
    expect(failure.cause).toBeUndefined();
    expect(await ourUsers()).toEqual([]);
  });
});

describe('invites', () => {
  it('shows as invited, then active once redeemed, and can sign in', async () => {
    const invite = await inviteAccount(admin('invitee'));
    expect(invite).toMatchObject({
      delivered: 'link',
      url: expect.stringContaining('/auth/accept?'),
    });
    expect(await status(invite.userId)).toBe('invited');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await redeemLink(tokenIn(invite), PASSWORD)).toEqual({
      ok: true,
      email: email('invitee'),
    });
    expect(await status(invite.userId)).toBe('active');
    expect(await signInAs(email('invitee'))).toMatchObject({ ok: true });
  });

  it('resending keeps the account and replaces the link', async () => {
    const invite = await inviteAccount(admin('invitee'));
    const again = await resendInvite({ userId: invite.userId });
    expect(await checkLink(tokenIn(invite))).toBeNull();
    expect(await checkLink(tokenIn(again))).toEqual({
      userId: invite.userId,
      email: email('invitee'),
    });
    expect(await ourUsers()).toHaveLength(1);
  });

  it('cancelling removes a pending account but not an accepted one', async () => {
    const { userId } = await inviteAccount(admin('invitee'));
    await cancelInvite({ userId });
    expect(await ourUsers()).toEqual([]);
    expect(await linksOf(userId)).toEqual([]);
    const accepted = await activeAccount('accepted');
    await expect(cancelInvite({ userId: accepted })).rejects.toThrow(/Only pending/);
    await expect(resendInvite({ userId: accepted })).rejects.toThrow(/already been accepted/);
    expect(await status(accepted)).toBe('active');
  });

  it('refuses a missing employer and creates nothing', async () => {
    await expect(
      inviteEmployerUser({ employerId: MISSING, email: email('nobody') }),
    ).rejects.toThrow('Employer not found.');
    expect(await ourUsers()).toEqual([]);
  });

  it('employer invites: status, resend and revoke', async () => {
    const bystander = await activeAccount('bystander');
    expect((await employerAccount(EMPLOYER)).status).toBe('none');
    const invite = await inviteEmployerUser({ employerId: EMPLOYER, email: email('boss') });
    expect((await employerAccount(EMPLOYER)).status).toBe('pending');
    const again = await resendEmployerInvite({ employerId: EMPLOYER });
    expect(await checkLink(tokenIn(again))).toMatchObject({ userId: invite.userId });
    await db.update(authUsers).set({ emailVerified: true }).where(eq(authUsers.id, invite.userId));
    expect((await employerAccount(EMPLOYER)).status).toBe('active');
    await expect(resendEmployerInvite({ employerId: EMPLOYER })).rejects.toThrow(/No pending/);
    await revokeEmployerAccess({
      employerId: EMPLOYER,
      accountId: invite.userId,
      shownStatus: 'active',
    });
    expect((await employerAccount(EMPLOYER)).status).toBe('none');
    expect((await ourUsers()).map((u) => u.id)).toEqual([bystander]);
    expect(await linksOf(invite.userId)).toEqual([]);
  });

  it('employer resend passes over a deactivated account to an older pending invite', async () => {
    const older = await inviteEmployerUser({ employerId: EMPLOYER, email: email('older') });
    const newer = await inviteEmployerUser({ employerId: EMPLOYER, email: email('newer') });
    await deactivateAccount({ userId: newer.userId });
    const again = await resendEmployerInvite({ employerId: EMPLOYER });
    expect(await checkLink(tokenIn(again))).toMatchObject({ userId: older.userId });
    await deactivateAccount({ userId: older.userId });
    await expect(resendEmployerInvite({ employerId: EMPLOYER })).rejects.toThrow(/No pending/);
  });
});

describe('revokeEmployerAccess', () => {
  const revoke = (accountId: string, shownStatus: string, employerId = EMPLOYER) =>
    revokeEmployerAccess({ employerId, accountId, shownStatus });
  const invite = (name: string) => inviteEmployerUser({ employerId: EMPLOYER, email: email(name) });

  it('removes one login and its links, and leaves the others with theirs', async () => {
    const shown = await activeAccount('shown', 'employer');
    const colleague = await activeAccount('colleague', 'employer');
    const pending = await invite('pending');
    const shownReset = await createResetLink({ userId: shown });
    const colleagueReset = await createResetLink({ userId: colleague });
    await db.insert(authSessions).values(
      [shown, colleague].map((userId) => ({
        userId,
        token: `account-test-${userId}`,
        expiresAt: new Date(Date.now() + 60_000),
      })),
    );

    await revoke(shown, 'active');
    expect((await ourUsers()).map((u) => u.id).sort()).toEqual([colleague, pending.userId].sort());
    expect(await linksOf(shown)).toEqual([]);
    expect(await checkLink(tokenIn(shownReset))).toBeNull();
    expect(await checkLink(tokenIn(colleagueReset))).toMatchObject({ userId: colleague });
    expect(await checkLink(tokenIn(pending))).toMatchObject({ userId: pending.userId });
    const sessions = await db
      .select({ userId: authSessions.userId })
      .from(authSessions)
      .where(inArray(authSessions.userId, [shown, colleague]));
    expect(sessions).toEqual([{ userId: colleague }]);
  });

  it('refuses an account whose status is not the one shown', async () => {
    const pending = (await invite('pending')).userId;
    const active = await activeAccount('active', 'employer');
    await expect(revoke(pending, 'active')).rejects.toThrow(CHANGED);
    await expect(revoke(active, 'pending')).rejects.toThrow(CHANGED);
    expect(await ourUsers()).toHaveLength(2);
    expect(await linksOf(pending)).toHaveLength(1);
  });

  it('refuses an account deactivated since the page was opened, until it is shown so', async () => {
    const pending = (await invite('pending')).userId;
    const active = await activeAccount('active', 'employer');
    for (const [userId, shown] of [
      [pending, 'pending'],
      [active, 'active'],
    ] as const) {
      await expect(revoke(userId, 'deactivated')).rejects.toThrow(CHANGED);
      await deactivateAccount({ userId });
      await expect(revoke(userId, shown)).rejects.toThrow(CHANGED);
      await revoke(userId, 'deactivated');
    }
    expect(await ourUsers()).toEqual([]);
  });

  describe('at the same moment as another change', () => {
    /** Queries in this database that are waiting for a lock. */
    const expectWaiting = (count: number) =>
      vi.waitFor(
        async () => {
          const { rows } = await db.execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`);
          expect(rows[0]!.n).toBe(count);
        },
        { timeout: 8000 },
      );
    /** Start both while the account is locked, so that they get it in this order. */
    async function inOrder<A, B>(
      userId: string,
      first: () => Promise<A>,
      second: () => Promise<B>,
    ) {
      let both!: Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]>;
      await db.transaction(async (tx) => {
        await tx.select().from(authUsers).where(eq(authUsers.id, userId)).for('update');
        const a = first();
        a.catch(() => {});
        await expectWaiting(1);
        both = Promise.allSettled([a, second()]);
        await expectWaiting(2);
      });
      return both;
    }
    const refused = { status: 'rejected', reason: expect.objectContaining({ message: CHANGED }) };

    it('refuses an invite that is being accepted, which then works', async () => {
      const pending = await invite('pending');
      const results = await inOrder(
        pending.userId,
        () => redeemLink(tokenIn(pending), PASSWORD),
        () => revoke(pending.userId, 'pending'),
      );
      expect(results).toEqual([
        { status: 'fulfilled', value: { ok: true, email: email('pending') } },
        refused,
      ]);
      expect(await status(pending.userId)).toBe('active');
      expect(await signInAs(email('pending'))).toMatchObject({ ok: true });
    });

    it('once an invite is being cancelled, it cannot be accepted', async () => {
      const pending = await invite('pending');
      const results = await inOrder(
        pending.userId,
        () => revoke(pending.userId, 'pending'),
        () => redeemLink(tokenIn(pending), PASSWORD),
      );
      expect(results).toEqual([
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: { ok: false, reason: 'invalid-link' } },
      ]);
      expect(await ourUsers()).toEqual([]);
      expect(await linksOf(pending.userId)).toEqual([]);
    });

    it('two removals of one account: the second is refused', async () => {
      const shown = await activeAccount('shown', 'employer');
      const colleague = await activeAccount('colleague', 'employer');
      const remove = () => revoke(shown, 'active');
      expect(await inOrder(shown, remove, remove)).toEqual([
        { status: 'fulfilled', value: undefined },
        refused,
      ]);
      expect((await ourUsers()).map((u) => u.id)).toEqual([colleague]);
    });

    it.each([
      ['moved to another employer', { role: 'employer', employerId: OTHER_EMPLOYER }],
      ['made an admin', { role: 'admin', employerId: null }],
    ] as const)('refuses an account being %s', async (_, change) => {
      await db
        .insert(employers)
        .values({ id: OTHER_EMPLOYER, name: 'Other Account Test Employer' });
      const userId = await activeAccount('mover', 'employer');
      let revoking!: Promise<PromiseSettledResult<void>[]>;
      await db.transaction(async (tx) => {
        await tx.update(profiles).set(change).where(eq(profiles.userId, userId));
        revoking = Promise.allSettled([revoke(userId, 'active')]);
        await expectWaiting(1);
      });
      expect(await revoking).toEqual([refused]);
      expect(await getAccount(userId)).toMatchObject(change);
    });
  });
});

// The admin pages show these messages, and Drizzle quotes the query and its values.
describe('a database failure', () => {
  it.each([
    ['reading one account', () => getAccount(MISSING)],
    ['reading the accounts', () => listAccounts()],
    ['reading the account for a reset link', () => createResetLink({ userId: MISSING })],
    ['reading the account for an invite', () => resendInvite({ userId: MISSING })],
    ['finding the invite to resend', () => resendEmployerInvite({ employerId: MISSING })],
    [
      'revoking access',
      () =>
        revokeEmployerAccess({ employerId: MISSING, accountId: MISSING, shownStatus: 'active' }),
    ],
  ])('%s: the error quotes nothing', async (_, call) => {
    const fail = () => {
      throw new Error(`Failed query: select secrets params: ${MISSING}`);
    };
    vi.spyOn(db, 'select').mockImplementation(fail as never);
    vi.spyOn(db, 'transaction').mockImplementation(fail as never);
    const failure = (await call().catch((e: unknown) => e)) as Error;
    expect(failure.message).toMatch(/^Auth: .+ failed \(no database error code\)$/);
    expect(failure.stack).not.toContain(MISSING);
    expect(failure.cause).toBeUndefined();
  });
});

describe('email', () => {
  beforeEach(() => {
    vi.stubEnv('RESEND_API_KEY', 'made-up');
    vi.stubEnv('RESEND_FROM', 'portal@example.com');
  });

  it('sends the invite and the reset link when configured', async () => {
    const { userId, ...delivery } = await inviteAccount(employer('mail'));
    expect(delivery).toEqual({ delivered: 'email', email: email('mail') });
    expect(sendEmail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: email('mail'),
        text: expect.stringMatching(/Account Test Employer[^]*\/auth\/accept\?token=/),
      }),
    );
    await db.update(authUsers).set({ emailVerified: true }).where(eq(authUsers.id, userId));
    expect(await createResetLink({ userId })).toEqual({ delivered: 'email', email: email('mail') });
    expect(sendEmail).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: expect.stringContaining('/auth/reset?token=') }),
    );
  });

  it('names the program as Settings does', async () => {
    const [before] = await db.select().from(programInfo);
    const rename = (programName: string) => db.update(programInfo).set({ programName });
    try {
      await rename('Renamed Test Program');
      await inviteAccount(admin('mail'));
    } finally {
      await rename(before!.programName);
    }
    expect(sendEmail.mock.lastCall![0].subject).toContain('Renamed Test Program');
  });

  it('returns the link if sending fails, and logs neither it nor the address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sendEmail.mockImplementation(async (mail: { to: string; text: string }) => {
      throw new Error(`could not send ${mail.text} to ${mail.to}`);
    });
    const invite = await inviteAccount(admin('mail'));
    expect(await checkLink(tokenIn(invite))).not.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('invite email not sent');
    expect(logged).not.toMatch(/account-test|token|http/);
  });
});

describe('deactivating', () => {
  it(
    'ends sessions, cancels links and blocks signing in until reactivated',
    async () => {
      const { userId } = await createAccountWithPassword({
        ...employer('leaver'),
        password: PASSWORD,
      });
      expect(await signInAs(email('leaver'))).toMatchObject({ ok: true });
      const reset = await createResetLink({ userId });

      await deactivateAccount({ userId });
      expect(await status(userId)).toBe('deactivated');
      expect(await db.select().from(authSessions).where(eq(authSessions.userId, userId))).toEqual(
        [],
      );
      expect(await signInAs(email('leaver'))).toEqual({ ok: false, reason: 'invalid' });
      await expect(createResetLink({ userId })).rejects.toThrow(/deactivated/);

      await reactivateAccount({ userId });
      expect(await status(userId)).toBe('active');
      expect(await checkLink(tokenIn(reset))).toBeNull();
      expect(await signInAs(email('leaver'))).toMatchObject({ ok: true });
    },
    SLOW,
  );

  it('says so when the account does not exist', async () => {
    for (const change of [
      () => deactivateAccount({ userId: MISSING }),
      () => reactivateAccount({ userId: MISSING }),
      () => changeAccountRole({ userId: MISSING, role: 'admin', employerId: null }),
      () => resendInvite({ userId: MISSING }),
    ]) {
      await expect(change()).rejects.toThrow('Account not found.');
    }
  });
});

describe('changeAccountRole', () => {
  it('drops the employer when the role becomes admin, even if one was supplied', async () => {
    const userId = await activeAccount('promoted', 'employer');
    await changeAccountRole({ userId, role: 'admin', employerId: EMPLOYER });
    expect(await getAccount(userId)).toMatchObject({ role: 'admin', employerId: null });
  });
});

describe('the last active admin', () => {
  // Any other active admins in this database are set aside for the test.
  let setAside: string[] = [];
  beforeEach(async () => {
    const others = await db
      .select({ id: authUsers.id })
      .from(authUsers)
      .innerJoin(profiles, eq(profiles.userId, authUsers.id))
      .where(and(eq(profiles.role, 'admin'), isNull(authUsers.deactivatedAt), not(OURS)));
    setAside = others.map((u) => u.id);
    await db
      .update(authUsers)
      .set({ deactivatedAt: new Date() })
      .where(inArray(authUsers.id, setAside));
  });
  afterEach(() =>
    db.update(authUsers).set({ deactivatedAt: null }).where(inArray(authUsers.id, setAside)),
  );

  const demote = (userId: string) =>
    changeAccountRole({ userId, role: 'employer', employerId: EMPLOYER });

  it('cannot be deactivated or demoted; invited and deactivated admins do not count', async () => {
    const last = await activeAccount('last');
    await inviteAccount(admin('invited'));
    const gone = await activeAccount('gone');
    await deactivateAccount({ userId: gone });

    await expect(deactivateAccount({ userId: last })).rejects.toThrow(/last active admin/);
    await expect(demote(last)).rejects.toThrow(/last active admin/);
    expect(await getAccount(last)).toMatchObject({ role: 'admin', status: 'active' });

    // Everyone else can still be changed.
    await demote(gone);
    const boss = await activeAccount('boss', 'employer');
    await deactivateAccount({ userId: boss });
    await reactivateAccount({ userId: boss });
    await changeAccountRole({ userId: boss, role: 'admin', employerId: null });
    await deactivateAccount({ userId: last });
    expect(await status(last)).toBe('deactivated');
  });

  it('survives two requests at once that each remove a different one of the last two', async () => {
    const pairs = [
      [
        (u: string) => deactivateAccount({ userId: u }),
        (u: string) => deactivateAccount({ userId: u }),
      ],
      [demote, (u: string) => deactivateAccount({ userId: u })],
      [demote, demote],
    ] as const;
    for (const [first, second] of pairs) {
      await db.delete(authUsers).where(OURS);
      const [a, b] = [await activeAccount('a'), await activeAccount('b')];
      const results = await Promise.allSettled([first(a), second(b)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const left = (await listAccounts()).filter(
        (u) => u.role === 'admin' && u.status === 'active',
      );
      expect(left).toHaveLength(1);
    }
  });
});

describe('deleteAccount', () => {
  it('refuses an account that is not deactivated', async () => {
    const userId = await activeAccount('live');
    await expect(deleteAccount({ userId })).rejects.toThrow(/Deactivate the account/);
    expect(await status(userId)).toBe('active');
  });

  it('removes the login and profile but keeps submissions, without a name', async () => {
    const userId = await activeAccount('author', 'employer');
    await db.insert(cohorts).values({ id: COHORT, employerId: EMPLOYER, name: 'Account Test' });
    await db.insert(interns).values({ id: INTERN, cohortId: COHORT, internCode: 'TST-00-0005' });
    await db.insert(assessmentSubmissions).values({
      type: 'exit-employer-survey',
      internId: INTERN,
      submittedBy: userId,
      answers: { kept: true },
    });
    await deactivateAccount({ userId });
    await deleteAccount({ userId });

    expect(await ourUsers()).toEqual([]);
    expect(await db.select().from(profiles).where(eq(profiles.userId, userId))).toEqual([]);
    expect(await db.select().from(authAccounts).where(eq(authAccounts.userId, userId))).toEqual([]);
    expect(
      await db
        .select()
        .from(assessmentSubmissions)
        .where(eq(assessmentSubmissions.internId, INTERN)),
    ).toMatchObject([{ submittedBy: null, answers: { kept: true } }]);
  });
});
