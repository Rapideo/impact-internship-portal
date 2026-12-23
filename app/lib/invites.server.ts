import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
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

/** Replace the link of this employer's most recent pending invite. */
export async function resendEmployerInvite(args: { employerId: string }): Promise<Delivery> {
  const [pending] = await hideDetails('finding the invite', async () =>
    db
      .select({ userId: authUsers.id })
      .from(profiles)
      .innerJoin(authUsers, eq(authUsers.id, profiles.userId))
      .where(
        and(
          eq(profiles.employerId, args.employerId),
          eq(authUsers.emailVerified, false),
          isNull(authUsers.deactivatedAt),
        ),
      )
      .orderBy(desc(authUsers.createdAt))
      .limit(1),
  );
  if (!pending) throw new AccountError('No pending invite to resend for this employer.');
  return resendInvite(pending);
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

export async function employerAccountStatus(employerId: string): Promise<EmployerAccountStatus> {
  const accounts = await db
    .select({ emailVerified: authUsers.emailVerified })
    .from(profiles)
    .innerJoin(authUsers, eq(authUsers.id, profiles.userId))
    .where(eq(profiles.employerId, employerId));
  if (accounts.length === 0) return 'none';
  return accounts.some((a) => a.emailVerified) ? 'active' : 'pending';
}

/** The account to show for an employer: one in use if there is one, else the latest invite. */
export async function employerAccountEmail(employerId: string): Promise<string | null> {
  const [account] = await db
    .select({ email: authUsers.email })
    .from(profiles)
    .innerJoin(authUsers, eq(authUsers.id, profiles.userId))
    .where(eq(profiles.employerId, employerId))
    .orderBy(desc(authUsers.emailVerified), desc(authUsers.createdAt))
    .limit(1);
  return account?.email ?? null;
}
