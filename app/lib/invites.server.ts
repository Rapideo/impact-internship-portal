import { desc, eq, inArray, isNull } from 'drizzle-orm';
import { authUsers, profiles } from '../../db/schema';
import { cancelLinks, type Delivery } from './account-links.server';
import { AccountError, hideDetails } from './auth.server';
import { db } from './db.server';
import { inviteAccount, resendInvite } from './users.server';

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

/** What an employer's page shows. The status and the address are the same account's. */
export async function employerAccount(
  employerId: string,
): Promise<{ status: EmployerAccountStatus; email: string | null }> {
  const account = await chooseAccount(employerId);
  if (!account) return { status: 'none', email: null };
  return { status: account.emailVerified ? 'active' : 'pending', email: account.email };
}

/** Replace the link of the pending invite that this employer's page shows. */
export async function resendEmployerInvite(args: { employerId: string }): Promise<Delivery> {
  const account = await chooseAccount(args.employerId);
  if (!account || account.emailVerified || account.deactivatedAt) {
    throw new AccountError('No pending invite to resend for this employer.');
  }
  return resendInvite({ userId: account.userId });
}

/** Delete every login tied to this employer, active or not. */
export async function revokeEmployerAccess(args: { employerId: string }): Promise<void> {
  await hideDetails('revoking access', async () =>
    db.transaction(async (tx) => {
      const ofEmployer = tx
        .select({ userId: profiles.userId })
        .from(profiles)
        .where(eq(profiles.employerId, args.employerId));
      const deleted = await tx
        .delete(authUsers)
        .where(inArray(authUsers.id, ofEmployer))
        .returning({ id: authUsers.id });
      for (const { id } of deleted) await cancelLinks(tx, id);
    }),
  );
}
