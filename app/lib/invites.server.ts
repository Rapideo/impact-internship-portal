import { and, desc, eq, isNull } from 'drizzle-orm';
import { authUsers, profiles } from '../../db/schema';
import { cancelLinks, type Delivery } from './account-links.server';
import { AccountError, hideDetails } from './auth.server';
import { db } from './db.server';
import { inviteAccount, resendInvite } from './users.server';
import { UUID_RE } from './validation';

export { DEFAULT_PROGRAM_NAME, resolveProgramName } from './email.server';

export type EmployerAccountStatus = 'none' | 'pending' | 'active';

export async function inviteEmployerUser(args: {
  employerId: string;
  email: string;
}): Promise<{ userId: string } & Delivery> {
  return inviteAccount({ ...args, role: 'employer' });
}

/**
 * The one account an employer's page is about: an account in use if there is one, else the
 * latest pending invite. Deactivated accounts come last, and are shown only if there is no
 * other. Resending goes through this too, so a link is always for the person on the page.
 */
async function chooseAccount(employerId: string) {
  const [account] = await hideDetails('reading the employer account', async () =>
    db
      .select({
        userId: authUsers.id,
        email: authUsers.email,
        emailVerified: authUsers.emailVerified,
        deactivatedAt: authUsers.deactivatedAt,
      })
      .from(profiles)
      .innerJoin(authUsers, eq(authUsers.id, profiles.userId))
      .where(eq(profiles.employerId, employerId))
      .orderBy(
        desc(isNull(authUsers.deactivatedAt)),
        desc(authUsers.emailVerified),
        desc(authUsers.createdAt),
      )
      .limit(1),
  );
  return account ?? null;
}

/** What an employer's page shows. The id, the status and the address are the same account's. */
export async function employerAccount(
  employerId: string,
): Promise<{ status: EmployerAccountStatus; userId: string | null; email: string | null }> {
  const account = await chooseAccount(employerId);
  if (!account) return { status: 'none', userId: null, email: null };
  const { userId, email, emailVerified } = account;
  return { status: emailVerified ? 'active' : 'pending', userId, email };
}

/** Replace the link of the pending invite that this employer's page shows. */
export async function resendEmployerInvite(args: { employerId: string }): Promise<Delivery> {
  const account = await chooseAccount(args.employerId);
  if (!account || account.emailVerified || account.deactivatedAt) {
    throw new AccountError('No pending invite to resend for this employer.');
  }
  return resendInvite({ userId: account.userId });
}

const ACCOUNT_CHANGED =
  'This account has changed since you opened the page. Check it again before removing it.';

/**
 * Delete the one login that the employer's page showed, with its sessions and links. Refuses if
 * it is no longer this employer's or no longer has the status shown, so nobody is removed whom
 * the admin did not confirm. Whether it is deactivated does not matter, as the page does not say.
 *
 * `accountId` and `shownStatus` come from the form, so they can be anything.
 */
export async function revokeEmployerAccess(args: {
  employerId: string;
  accountId: string;
  shownStatus: string;
}): Promise<void> {
  const { employerId, accountId, shownStatus } = args;
  if (!UUID_RE.test(accountId) || (shownStatus !== 'pending' && shownStatus !== 'active')) {
    throw new AccountError(ACCOUNT_CHANGED);
  }
  await hideDetails('revoking access', async () =>
    db.transaction(async (tx) => {
      // Locks the account and its profile. If either is being changed, by the invite being
      // accepted for instance, this waits and then checks the new values.
      const [account] = await tx
        .select({ userId: authUsers.id })
        .from(authUsers)
        .innerJoin(profiles, eq(profiles.userId, authUsers.id))
        .where(
          and(
            eq(authUsers.id, accountId),
            eq(profiles.employerId, employerId),
            eq(authUsers.emailVerified, shownStatus === 'active'),
          ),
        )
        .for('update');
      if (!account) throw new AccountError(ACCOUNT_CHANGED);
      await tx.delete(authUsers).where(eq(authUsers.id, account.userId));
      await cancelLinks(tx, account.userId); // no foreign key, so they do not cascade
    }),
  );
}
