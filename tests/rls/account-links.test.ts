// One-time links against a real database. Owns the users below; everything else cascades,
// except their links, which have no foreign key.
import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
  profiles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { checkLink, issueLink, issueLinkOn, redeemLink } from '~/lib/account-links.server';
import { getAuth } from '~/lib/better-auth.server';
import { hashPassword, MAX_PASSWORD_JOBS } from '~/lib/password.server';
import { cancelInvite, deactivateAccount } from '~/lib/users.server';
import { visit } from './app-handler';

const PASSWORD = 'Made-Up-Passw0rd';
const NEW_PASSWORD = 'Another-Made-Up-1';
const HOUR = 3_600_000;
const SLOW = 20_000; // for tests that hash several passwords

const id = (n: number) => `adadadad-0000-4000-8000-00000000000${n}`;
const ACTIVE = { id: id(1), email: 'link-test-active@example.com' };
const INVITED = { id: id(2), email: 'link-test-invited@example.com' };
const OTHER = { id: id(3), email: 'link-test-other@example.com' };
const USER_IDS = [ACTIVE, INVITED, OTHER].map((u) => u.id);

async function removeFixtures() {
  await db.execute(sql`DROP TRIGGER IF EXISTS link_test_fail ON auth.accounts`);
  await db.execute(sql`DROP FUNCTION IF EXISTS public.link_test_fail()`);
  await db.delete(authVerifications).where(inArray(authVerifications.value, USER_IDS));
  await db.delete(authUsers).where(inArray(authUsers.id, USER_IDS));
}

let oldHash: string;
beforeEach(async () => {
  await removeFixtures();
  oldHash ??= await bcrypt.hash(PASSWORD, 4);
  await db.insert(authUsers).values([
    { ...ACTIVE, emailVerified: true },
    { ...INVITED, emailVerified: false },
    { ...OTHER, emailVerified: true },
  ]);
  for (const userId of USER_IDS) await db.insert(profiles).values({ userId, role: 'admin' });
  for (const userId of [ACTIVE.id, OTHER.id]) {
    await db
      .insert(authAccounts)
      .values({ userId, accountId: userId, providerId: 'credential', password: oldHash });
    await db
      .insert(authSessions)
      .values({ userId, token: `link-test-${userId}`, expiresAt: new Date(Date.now() + HOUR) });
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(removeFixtures);

const tokenIn = (url: string) => new URL(url).searchParams.get('token')!;
const newToken = async (userId: string, kind: 'invite' | 'reset') =>
  tokenIn((await issueLink(userId, kind)).url);
const linksOf = (userId: string) =>
  db.select().from(authVerifications).where(eq(authVerifications.value, userId));
const sessionsOf = (userId: string) =>
  db.select().from(authSessions).where(eq(authSessions.userId, userId));
const isConfirmed = async (userId: string) =>
  (await db.select().from(authUsers).where(eq(authUsers.id, userId)))[0]!.emailVerified;
async function passwordIs(userId: string, password: string) {
  const rows = await db
    .select()
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, 'credential')));
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows.length === 1 && bcrypt.compare(password, rows[0]!.password!);
}
/** Holds every hash until opened. */
function holdHashes() {
  const { hash } = bcrypt;
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const spy = vi.spyOn(bcrypt, 'hash').mockImplementation((async (s: string) => {
    await gate;
    return hash(s, 4);
  }) as never);
  return { open, started: () => vi.waitFor(() => expect(spy).toHaveBeenCalled()) };
}

const INVALID = { ok: false, reason: 'invalid-link' };

describe('issueLink', () => {
  it.each([
    ['invite', INVITED, '/auth/accept', 7 * 24 * HOUR],
    ['reset', ACTIVE, '/auth/reset', HOUR],
  ] as const)(
    'makes an %s link with 32 random bytes and its own lifetime',
    async (kind, user, path, ms) => {
      const { url, expiresAt } = await issueLink(user.id, kind);
      expect(url).toMatch(new RegExp(`^http://localhost:5173${path}\\?token=[\\w-]{43}$`));
      expect(Math.abs(expiresAt.getTime() - Date.now() - ms)).toBeLessThan(10_000);
      expect(await linksOf(user.id)).toMatchObject([{ expiresAt }]);
      expect(await checkLink(tokenIn(url))).toEqual({ userId: user.id, email: user.email });
    },
  );

  it("cancels that person's earlier links and nobody else's", async () => {
    const other = await newToken(OTHER.id, 'reset');
    const first = await newToken(ACTIVE.id, 'reset');
    const second = await newToken(ACTIVE.id, 'reset');
    expect(await redeemLink(first, NEW_PASSWORD)).toEqual(INVALID);
    expect(await checkLink(second)).not.toBeNull();
    expect(await checkLink(other)).not.toBeNull();
  });

  it('cancelling an invite cancels its link', async () => {
    const token = await newToken(INVITED.id, 'invite');
    await cancelInvite({ userId: INVITED.id });
    expect(await linksOf(INVITED.id)).toEqual([]);
    expect(await checkLink(token)).toBeNull();
    expect(await redeemLink(token, NEW_PASSWORD)).toEqual(INVALID);
  });

  it('leaves one link when two are issued at once', async () => {
    let second: Promise<{ url: string }> | undefined;
    await db.transaction(async (tx) => {
      await issueLinkOn(tx, ACTIVE.id, 'reset');
      second = issueLink(ACTIVE.id, 'reset');
      // Time for the second to go ahead without seeing the first, if nothing stopped it.
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const token = tokenIn((await second!).url);
    expect(await linksOf(ACTIVE.id)).toHaveLength(1);
    expect(await checkLink(token)).not.toBeNull();
  });

  it('refuses a deactivated or missing account and a kind that does not fit', async () => {
    await expect(issueLink(ACTIVE.id, 'invite')).rejects.toThrow(/already been accepted/);
    await expect(issueLink(INVITED.id, 'reset')).rejects.toThrow(/not been accepted yet/);
    await expect(issueLink(id(9), 'reset')).rejects.toThrow('Account not found.');
    await db
      .update(authUsers)
      .set({ deactivatedAt: new Date() })
      .where(eq(authUsers.id, ACTIVE.id));
    await expect(issueLink(ACTIVE.id, 'reset')).rejects.toThrow(/deactivated/);
    for (const userId of USER_IDS) expect(await linksOf(userId)).toEqual([]);
  });
});

// Whoever can read the database, or a backup of it, must not be able to open anyone's link.
describe('what the database holds', () => {
  const WAYS = [
    ['invite', INVITED, '/auth/accept'],
    ['reset', ACTIVE, '/auth/reset'],
  ] as const;

  it.each(WAYS)('is only a hash of an %s token', async (kind, user) => {
    const token = await newToken(user.id, kind);
    const [link] = await linksOf(user.id);
    const hash = createHash('sha256').update(token).digest('hex');
    expect(link!.identifier).toBe(`reset-password:${hash}`);
    expect(inspect(link)).not.toContain(token);
  });

  it.each(WAYS)('does not open the %s page or set a password', async (kind, user, path) => {
    const token = await newToken(user.id, kind);
    const [link] = await linksOf(user.id);
    const before = await sessionsOf(user.id);
    const hash = link!.identifier.replace('reset-password:', '');
    for (const stolen of [hash, link!.identifier, link!.id]) {
      expect(await checkLink(stolen)).toBeNull();
      expect(await redeemLink(stolen, NEW_PASSWORD)).toEqual(INVALID);
      const address = `${path}?token=${encodeURIComponent(stolen)}`;
      const form = { token: stolen, password: NEW_PASSWORD, confirm: NEW_PASSWORD };
      for (const page of [await visit(address), await visit(address, form)]) {
        expect(page.location).toBe('/login?error=link-invalid');
      }
    }
    expect(await passwordIs(user.id, NEW_PASSWORD)).toBe(false);
    expect(await sessionsOf(user.id)).toEqual(before);
    expect(await isConfirmed(user.id)).toBe(kind === 'reset');
    expect(await linksOf(user.id)).toEqual([link]); // and the real one still works
    expect(await redeemLink(token, NEW_PASSWORD)).toMatchObject({ ok: true });
    expect(await linksOf(user.id)).toEqual([]);
  });

  // Why `redeemLink` asks `checkLink` first. If this fails, Better Auth no longer accepts it.
  it('would be accepted by Better Auth itself', async () => {
    await newToken(ACTIVE.id, 'reset');
    const [link] = await linksOf(ACTIVE.id);
    const token = link!.identifier.replace('reset-password:', '');
    await getAuth().api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } });
    expect(await passwordIs(ACTIVE.id, NEW_PASSWORD)).toBe(true);
  });
});

describe('redeemLink', () => {
  it('stores the password, ends every session of that person, and works once', async () => {
    const token = await newToken(ACTIVE.id, 'reset');
    expect(await redeemLink(token, NEW_PASSWORD)).toEqual({ ok: true, email: ACTIVE.email });
    expect(await passwordIs(ACTIVE.id, NEW_PASSWORD)).toBe(true);
    expect(await sessionsOf(ACTIVE.id)).toEqual([]);
    expect(await sessionsOf(OTHER.id)).toHaveLength(1);

    expect(await checkLink(token)).toBeNull();
    expect(await redeemLink(token, 'A-Third-Made-Up-1')).toEqual(INVALID);
    expect(await passwordIs(ACTIVE.id, NEW_PASSWORD)).toBe(true);
  });

  it('confirms an invited account and gives it a password', async () => {
    const token = await newToken(INVITED.id, 'invite');
    expect(await isConfirmed(INVITED.id)).toBe(false);
    expect(await redeemLink(token, NEW_PASSWORD)).toEqual({ ok: true, email: INVITED.email });
    expect(await isConfirmed(INVITED.id)).toBe(true);
    expect(await passwordIs(INVITED.id, NEW_PASSWORD)).toBe(true);
  });

  it.each([
    ['invite', INVITED, 7 * 24 * HOUR],
    ['reset', ACTIVE, HOUR],
  ] as const)('refuses an %s link once its lifetime has passed', async (kind, user, ms) => {
    const token = await newToken(user.id, kind);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: now + ms - 60_000 });
    try {
      expect(await checkLink(token)).not.toBeNull();
      vi.setSystemTime(now + ms + 1000);
      expect(await checkLink(token)).toBeNull();
      expect(await redeemLink(token, NEW_PASSWORD)).toEqual(INVALID);
    } finally {
      vi.useRealTimers();
    }
    expect(await passwordIs(user.id, NEW_PASSWORD)).toBe(false);
    expect(await isConfirmed(user.id)).toBe(kind === 'reset');
  });

  // Better Auth deletes expired links as it goes, through the hook that confirms accounts.
  it('an expired invite being cleared out does not confirm its account', async () => {
    const token = await newToken(INVITED.id, 'invite');
    await db
      .update(authVerifications)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authVerifications.value, INVITED.id));
    await expect(
      getAuth().api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } }),
    ).rejects.toThrow();
    expect(await linksOf(INVITED.id)).toEqual([]);
    expect(await isConfirmed(INVITED.id)).toBe(false);
  });

  it(
    'gives one success when the same link is redeemed twice at once',
    async () => {
      const token = await newToken(ACTIVE.id, 'reset');
      const passwords = [NEW_PASSWORD, 'A-Third-Made-Up-1'];
      const results = await Promise.all(passwords.map((p) => redeemLink(token, p)));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([INVALID]);
      const winner = passwords[results.findIndex((r) => r.ok)]!;
      expect(await passwordIs(ACTIVE.id, winner)).toBe(true);
    },
    SLOW,
  );

  it('refuses a deactivated account, even with its link still in place', async () => {
    const token = await newToken(ACTIVE.id, 'reset');
    await db
      .update(authUsers)
      .set({ deactivatedAt: new Date() })
      .where(eq(authUsers.id, ACTIVE.id));
    expect(await linksOf(ACTIVE.id)).toHaveLength(1);
    expect(await checkLink(token)).toBeNull();
    expect(await redeemLink(token, NEW_PASSWORD)).toEqual(INVALID);
    expect(await passwordIs(ACTIVE.id, PASSWORD)).toBe(true);
  });

  it('refuses an account deactivated while its password was being hashed', async () => {
    const token = await newToken(INVITED.id, 'invite');
    const hashes = holdHashes();
    const redeeming = redeemLink(token, NEW_PASSWORD);
    await hashes.started();
    await deactivateAccount({ userId: INVITED.id });
    hashes.open();
    expect(await redeeming).toEqual(INVALID);
    expect(await isConfirmed(INVITED.id)).toBe(false);
    expect(await passwordIs(INVITED.id, NEW_PASSWORD)).toBe(false);
  });

  it('a password that is too short or too long does not use up the link', async () => {
    const token = await newToken(INVITED.id, 'invite');
    // The last is 37 characters but 73 bytes.
    for (const bad of ['eleven-char', 'x'.repeat(73), 'é'.repeat(36) + 'x']) {
      expect(await redeemLink(token, bad)).toEqual({ ok: false, reason: 'invalid-password' });
    }
    expect(await isConfirmed(INVITED.id)).toBe(false);
    expect(await redeemLink(token, 'é'.repeat(36))).toMatchObject({ ok: true }); // 72 bytes
  });

  it('a full password queue says busy and does not use up the link', async () => {
    const token = await newToken(ACTIVE.id, 'reset');
    const hashes = holdHashes();
    const others = Array.from({ length: MAX_PASSWORD_JOBS }, () => hashPassword(PASSWORD));
    expect(await redeemLink(token, NEW_PASSWORD)).toEqual({ ok: false, reason: 'busy' });
    expect(await sessionsOf(ACTIVE.id)).toHaveLength(1);
    hashes.open();
    await Promise.all(others);
    expect(await redeemLink(token, NEW_PASSWORD)).toMatchObject({ ok: true });
  });

  it.each([
    ['invite', INVITED],
    ['reset', ACTIVE],
  ] as const)(
    'a database failure while storing the password undoes everything (%s)',
    async (kind, user) => {
      const token = await newToken(user.id, kind);
      const before = await sessionsOf(user.id);
      // The password is the last thing written, so all the other steps have already run.
      await db.execute(sql`CREATE FUNCTION public.link_test_fail() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'made-up failure'; END $$`);
      await db.execute(sql`CREATE TRIGGER link_test_fail BEFORE INSERT OR UPDATE ON auth.accounts
        FOR EACH ROW EXECUTE FUNCTION public.link_test_fail()`);
      const logs = (['log', 'warn', 'error'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => {}),
      );

      const failure = await redeemLink(token, NEW_PASSWORD).catch((e: unknown) => e);
      expect(String(failure)).toBe('Error: Auth: redeeming a link failed (P0001)');
      expect((failure as Error).cause).toBeUndefined();
      const logged = logs.flatMap((l) => l.mock.calls.flat()).map((entry) => inspect(entry));
      expect(logged.join('\n')).not.toContain(token);
      expect(logged.join('\n')).not.toMatch(/\$2[aby]\$/); // a password hash
      expect(await isConfirmed(user.id)).toBe(kind === 'reset');
      expect(await sessionsOf(user.id)).toEqual(before);
      expect(await passwordIs(user.id, NEW_PASSWORD)).toBe(false);

      await db.execute(sql`DROP TRIGGER link_test_fail ON auth.accounts`);
      expect(await redeemLink(token, NEW_PASSWORD)).toMatchObject({ ok: true });
      expect(await isConfirmed(user.id)).toBe(true);
    },
    SLOW,
  );

  it('refuses tokens that are not ours', async () => {
    for (const token of ['', 'x', '%', 'a\0b', 'A'.repeat(43)]) {
      expect(await checkLink(token)).toBeNull();
      expect(await redeemLink(token, NEW_PASSWORD)).toEqual(INVALID);
    }
  });

  it('keeps the token out of errors and logs when the database fails', async () => {
    const token = await newToken(ACTIVE.id, 'reset');
    const logs = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    vi.spyOn(db, 'select').mockImplementation(() => {
      throw new Error(`Failed query: params: ${token}`);
    });
    const failure = (await redeemLink(token, NEW_PASSWORD).catch((e: unknown) => e)) as Error;
    expect(failure).toBeInstanceOf(Error);
    expect(failure.stack).not.toContain(token);
    expect(failure.cause).toBeUndefined();
    expect(JSON.stringify(logs.flatMap((l) => l.mock.calls))).not.toContain(token);
  });
});
