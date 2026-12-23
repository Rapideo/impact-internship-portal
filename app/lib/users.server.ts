// app/lib/users.server.ts
// Admin user-management: create / invite / list / change-role / deactivate / delete the
// admin + employer login accounts. An account is an `auth.users` row plus a `profiles` row,
// always written together. Interns have neither, so they never appear here.
//
// Callers are gated by requireAdmin / the admin layout.

import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { authAccounts, authSessions, authUsers, employers, profiles } from '../../db/schema';
import {
  cancelLinks,
  deliverLink,
  issueLink,
  issueLinkOn,
  type Delivery,
} from './account-links.server';
import {
  AccountError,
  authFailure,
  emailProblem,
  hashPassword,
  hideDetails,
  normaliseEmail,
} from './auth.server';
import { db, type Tx } from './db.server';
import { passwordProblem } from './password.server';
import { pgError } from './pg-error';

export type AccountRole = 'admin' | 'employer';
export type AccountStatus = 'active' | 'invited' | 'deactivated';

export interface AccountRow {
  userId: string;
  email: string;
  role: AccountRole;
  employerId: string | null;
  employerName: string | null;
  status: AccountStatus;
}

/** Derive display status from an auth.users record. Pure. */
export function deriveAccountStatus(user: {
  deactivatedAt: Date | null;
  emailVerified: boolean;
}): AccountStatus {
  if (user.deactivatedAt) return 'deactivated';
  return user.emailVerified ? 'active' : 'invited';
}

/** Enforce the profiles check constraint at the app layer. Returns an error string or null. Pure. */
export function validateRoleEmployer(role: AccountRole, employerId: string | null): string | null {
  if (role === 'employer' && !employerId)
    return 'An employer must be selected for employer accounts.';
  if (role === 'admin' && employerId) return 'Admin accounts cannot be tied to an employer.';
  return null;
}

const LAST_ADMIN = 'You cannot remove the last active admin.';

/**
 * Prevent self-lockout and removing the last active admin. Returns an error string or null. Pure.
 * `keepAnActiveAdmin` repeats the second check where simultaneous requests cannot slip past it.
 */
export function guardLockout(opts: {
  accounts: AccountRow[];
  actingUserId: string;
  targetUserId: string;
  action: 'deactivate' | 'change-role';
  nextRole?: AccountRole;
}): string | null {
  const { accounts, actingUserId, targetUserId, action, nextRole } = opts;
  const target = accounts.find((a) => a.userId === targetUserId);
  if (!target) return 'Target account not found.';
  const losesAdmin =
    action === 'deactivate'
      ? target.role === 'admin'
      : target.role === 'admin' && nextRole !== 'admin';

  if (targetUserId === actingUserId && (action === 'deactivate' || losesAdmin)) {
    return "You can't change your own account's access.";
  }
  if (losesAdmin && target.status === 'active') {
    const remaining = accounts.filter(
      (a) => a.role === 'admin' && a.status === 'active' && a.userId !== targetUserId,
    ).length;
    if (remaining < 1) return LAST_ADMIN;
  }
  return null;
}

const DELETE_NEEDS_DEACTIVATION = 'Deactivate the account before deleting it.';

/**
 * Deleting is deactivate-first (client punchlist 9.11 #5, decided 2026-09-14):
 * a live account must be deactivated before it can be removed, so the
 * irreversible step is never one click away from an active login. Pure.
 */
export function guardDelete(opts: { actingUserId: string; target: AccountRow }): string | null {
  const { actingUserId, target } = opts;
  if (target.userId === actingUserId) return "You can't remove your own account.";
  if (target.status !== 'deactivated') return DELETE_NEEDS_DEACTIVATION;
  return null;
}

const selectAccounts = () =>
  db
    .select({
      userId: authUsers.id,
      email: authUsers.email,
      emailVerified: authUsers.emailVerified,
      deactivatedAt: authUsers.deactivatedAt,
      role: profiles.role,
      employerId: profiles.employerId,
      employerName: employers.name,
    })
    .from(profiles)
    .innerJoin(authUsers, eq(authUsers.id, profiles.userId))
    .leftJoin(employers, eq(employers.id, profiles.employerId));

function toAccountRow({
  emailVerified,
  deactivatedAt,
  ...row
}: Awaited<ReturnType<typeof selectAccounts>>[number]): AccountRow {
  return { ...row, status: deriveAccountStatus({ emailVerified, deactivatedAt }) };
}

/** All admin + employer accounts with derived status. */
export async function listAccounts(): Promise<AccountRow[]> {
  const rows = await hideDetails('reading the accounts', async () =>
    selectAccounts().orderBy(authUsers.email),
  );
  return rows.map(toAccountRow);
}

export async function getAccount(userId: string): Promise<AccountRow | null> {
  const [row] = await hideDetails('reading the account', async () =>
    selectAccounts().where(eq(profiles.userId, userId)),
  );
  return row ? toAccountRow(row) : null;
}

/** Run a transaction; a failure other than `AccountError` loses its details, which quote secrets. */
async function write<T>(step: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return hideDetails(step, async () => {
    try {
      return await db.transaction(fn);
    } catch (err) {
      const pg = pgError(err);
      if (pg?.code === '23505' && pg.constraint === 'users_email_unique') {
        throw new AccountError('An account with that email already exists.');
      }
      throw err;
    }
  });
}

interface NewAccount {
  email: string;
  role: AccountRole;
  employerId: string | null;
}

async function insertAccount(tx: Tx, args: NewAccount, emailVerified: boolean) {
  const [user] = await tx
    .insert(authUsers)
    .values({ email: normaliseEmail(args.email), emailVerified })
    .returning({ id: authUsers.id, email: authUsers.email });
  await tx
    .insert(profiles)
    .values({ userId: user!.id, role: args.role, employerId: args.employerId });
  return user!;
}

/** Create an account that can sign in at once. */
export async function createAccountWithPassword(
  args: NewAccount & { password: string },
): Promise<{ userId: string }> {
  const invalid =
    validateRoleEmployer(args.role, args.employerId) ??
    emailProblem(args.email) ??
    passwordProblem(args.password);
  if (invalid) throw new AccountError(invalid);

  const password = await hashPassword(args.password);
  return write('creating the account', async (tx) => {
    const { id: userId } = await insertAccount(tx, args, true);
    // The row Better Auth looks for when checking a password.
    await tx
      .insert(authAccounts)
      .values({ userId, accountId: userId, providerId: 'credential', password });
    return { userId };
  });
}

async function employerName(tx: Tx, employerId: string | null): Promise<string | null> {
  if (!employerId) return null;
  const [employer] = await tx
    .select({ name: employers.name })
    .from(employers)
    .where(eq(employers.id, employerId));
  if (!employer) throw new AccountError('Employer not found.');
  return employer.name;
}

/** Create an account with no password, and a link for its owner to set one. */
export async function inviteAccount(args: NewAccount): Promise<{ userId: string } & Delivery> {
  const invalid = validateRoleEmployer(args.role, args.employerId) ?? emailProblem(args.email);
  if (invalid) throw new AccountError(invalid);

  const invite = await write('creating the invite', async (tx) => {
    const name = await employerName(tx, args.employerId);
    const user = await insertAccount(tx, args, false);
    return { user, name, link: await issueLinkOn(tx, user.id, 'invite') };
  });
  const delivery = await deliverLink(invite.link, {
    kind: 'invite',
    email: invite.user.email,
    employerName: invite.name,
  });
  return { userId: invite.user.id, ...delivery };
}

/** Replace a pending invite's link. The account stays the same. */
export async function resendInvite(args: { userId: string }): Promise<Delivery> {
  return sendLink(args.userId, 'invite');
}

/** A link for someone who forgot their password. */
export async function createResetLink(args: { userId: string }): Promise<Delivery> {
  return sendLink(args.userId, 'reset');
}

/**
 * Email a reset link to whoever asked for one on the forgot-password page. Never throws and
 * returns nothing, so the page cannot reveal whether the account exists, or the link.
 */
export async function emailResetLink(address: string): Promise<void> {
  try {
    const [user] = await db
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(eq(authUsers.email, normaliseEmail(address)));
    if (user) await createResetLink({ userId: user.id });
  } catch (err) {
    // An invited or deactivated account, which gets no link.
    if (err instanceof AccountError) return;
    console.error(authFailure('sending a reset link', err).message);
  }
}

async function sendLink(userId: string, kind: 'invite' | 'reset'): Promise<Delivery> {
  const account = await getAccount(userId);
  if (!account) throw new AccountError('Account not found.');
  const link = await issueLink(userId, kind);
  return deliverLink(link, { kind, email: account.email, employerName: account.employerName });
}

/**
 * Refuse if `leavingUserId` is the only active admin. Holds a lock until the transaction ends,
 * so of two requests that each remove one of the last two admins, the second sees the first.
 */
async function keepAnActiveAdmin(tx: Tx, leavingUserId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('last-active-admin'))`);
  // A separate statement, so that it sees what was committed while waiting for the lock.
  const admins = await tx
    .select({ userId: authUsers.id })
    .from(authUsers)
    .innerJoin(profiles, eq(profiles.userId, authUsers.id))
    .where(
      and(
        eq(profiles.role, 'admin'),
        eq(authUsers.emailVerified, true),
        isNull(authUsers.deactivatedAt),
      ),
    );
  if (admins.length === 1 && admins[0]!.userId === leavingUserId)
    throw new AccountError(LAST_ADMIN);
}

function requireFound(rows: unknown[]): void {
  if (rows.length === 0) throw new AccountError('Account not found.');
}

export async function changeAccountRole(args: {
  userId: string;
  role: AccountRole;
  employerId: string | null;
}): Promise<void> {
  const employerId = args.role === 'admin' ? null : args.employerId;
  const invalid = validateRoleEmployer(args.role, employerId);
  if (invalid) throw new AccountError(invalid);
  await write('changing the role', async (tx) => {
    if (args.role !== 'admin') await keepAnActiveAdmin(tx, args.userId);
    requireFound(
      await tx
        .update(profiles)
        .set({ role: args.role, employerId })
        .where(eq(profiles.userId, args.userId))
        .returning({ userId: profiles.userId }),
    );
  });
}

/** Sign the person out everywhere, cancel their links, and block signing in. Reversible. */
export async function deactivateAccount(args: { userId: string }): Promise<void> {
  const { userId } = args;
  await write('deactivating the account', async (tx) => {
    await keepAnActiveAdmin(tx, userId);
    const now = new Date();
    requireFound(
      await tx
        .update(authUsers)
        .set({ deactivatedAt: now, updatedAt: now })
        .where(eq(authUsers.id, userId))
        .returning({ id: authUsers.id }),
    );
    await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    await cancelLinks(tx, userId);
  });
}

export async function reactivateAccount(args: { userId: string }): Promise<void> {
  await write('reactivating the account', async (tx) =>
    requireFound(
      await tx
        .update(authUsers)
        .set({ deactivatedAt: null, updatedAt: new Date() })
        .where(eq(authUsers.id, args.userId))
        .returning({ id: authUsers.id }),
    ),
  );
}

/** Delete an account that has not accepted its invite. Refuses if it has, even just now. */
export async function cancelInvite(args: { userId: string }): Promise<void> {
  await write('cancelling the invite', async (tx) => {
    const deleted = await tx
      .delete(authUsers)
      .where(
        and(
          eq(authUsers.id, args.userId),
          eq(authUsers.emailVerified, false),
          isNull(authUsers.deactivatedAt),
        ),
      )
      .returning({ id: authUsers.id });
    if (!deleted.length) throw new AccountError('Only pending invite accounts can be cancelled.');
    await cancelLinks(tx, args.userId); // no foreign key, so they do not cascade
  });
}

/**
 * Hard-delete a deactivated account. `profiles` cascades (FK on delete cascade);
 * `assessment_submissions.submitted_by` is set null, so everything they
 * submitted stays — only the attribution is cleared. Irreversible.
 *
 * Checks for deactivation in the delete itself, so one reactivated a moment ago survives and
 * this can never remove the last active admin.
 */
export async function deleteAccount(args: { userId: string }): Promise<void> {
  await write('deleting the account', async (tx) => {
    const deleted = await tx
      .delete(authUsers)
      .where(and(eq(authUsers.id, args.userId), isNotNull(authUsers.deactivatedAt)))
      .returning({ id: authUsers.id });
    if (!deleted.length) throw new AccountError(DELETE_NEEDS_DEACTIVATION);
  });
}
