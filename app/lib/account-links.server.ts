import { randomBytes } from 'node:crypto';
import { isAPIError } from 'better-auth/api';
import { and, eq, gt, isNull, like, sql } from 'drizzle-orm';
import { authUsers, authVerifications } from '../../db/schema';
import { renderEmployerInvite } from '../emails/employer-invite';
import { renderPasswordReset } from '../emails/password-reset';
import { AccountError, authFailure } from './auth.server';
import { getAuth, LINK_PREFIX, linkIdentifier } from './better-auth.server';
import { db, type Tx } from './db.server';
import { emailConfigured, EmailSendError, resolveProgramName, sendEmail } from './email.server';
import { env } from './env.server';
import { passwordProblem, PasswordQueueFullError } from './password.server';

/**
 * One-time links for setting a password: accepting an invite, or replacing a forgotten one.
 *
 * Whoever holds a link can take over the account, so never log one, and never let a database
 * error out of here as it is: Drizzle quotes the token in it.
 */

export type LinkKind = 'invite' | 'reset';

const HOUR = 3_600_000;
const LINKS = {
  invite: { path: '/auth/accept', lifetime: 7 * 24 * HOUR },
  reset: { path: '/auth/reset', lifetime: HOUR },
} as const;

/** 32 bytes in base64url. Anything else is not ours, and may be bytes Postgres rejects. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface IssuedLink {
  /** Whose link it is, read from the account it was made for. Never show the link without it. */
  email: string;
  url: string;
  expiresAt: Date;
}

/** Cancel every outstanding link for one person. */
export async function cancelLinks(tx: Tx, userId: string): Promise<void> {
  await tx
    .delete(authVerifications)
    .where(
      and(
        eq(authVerifications.value, userId),
        like(authVerifications.identifier, `${LINK_PREFIX}%`),
      ),
    );
}

/**
 * `issueLink` inside a transaction. The account row is locked, so of two links issued at once
 * only the later survives, and none can be issued to an account being deactivated.
 */
export async function issueLinkOn(tx: Tx, userId: string, kind: LinkKind): Promise<IssuedLink> {
  const [user] = await tx
    .select({
      email: authUsers.email,
      emailVerified: authUsers.emailVerified,
      deactivatedAt: authUsers.deactivatedAt,
    })
    .from(authUsers)
    .where(eq(authUsers.id, userId))
    .for('update');
  if (!user) throw new AccountError('Account not found.');
  if (user.deactivatedAt) throw new AccountError('This account is deactivated.');
  if (kind === 'invite' && user.emailVerified) {
    throw new AccountError('This invite has already been accepted.');
  }
  if (kind === 'reset' && !user.emailVerified) {
    throw new AccountError('This invite has not been accepted yet. Resend the invite instead.');
  }

  await cancelLinks(tx, userId);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + LINKS[kind].lifetime);
  await tx
    .insert(authVerifications)
    .values({ identifier: linkIdentifier(token), value: userId, expiresAt });
  const url = `${new URL(env.APP_URL).origin}${LINKS[kind].path}?token=${token}`;
  return { email: user.email, url, expiresAt };
}

/**
 * Make a link, cancelling that person's earlier ones. An invite needs an account that has not
 * accepted one yet, a reset one that has; otherwise throws `AccountError`.
 */
export async function issueLink(userId: string, kind: LinkKind): Promise<IssuedLink> {
  try {
    return await db.transaction((tx) => issueLinkOn(tx, userId, kind));
  } catch (err) {
    if (err instanceof AccountError) throw err;
    throw authFailure('creating a link', err);
  }
}

/** Whose link this is, without using it up. Null if used, expired, cancelled or deactivated. */
export async function checkLink(token: string): Promise<{ userId: string; email: string } | null> {
  if (!TOKEN.test(token)) return null;
  try {
    const [link] = await db
      .select({ userId: authUsers.id, email: authUsers.email })
      .from(authVerifications)
      .innerJoin(authUsers, eq(sql`${authUsers.id}::text`, authVerifications.value))
      .where(
        and(
          eq(authVerifications.identifier, linkIdentifier(token)),
          gt(authVerifications.expiresAt, new Date()),
          isNull(authUsers.deactivatedAt),
        ),
      );
    return link ?? null;
  } catch (err) {
    throw authFailure('checking a link', err);
  }
}

/**
 * Why a link was not redeemed. Only `invalid-link` is final. After `invalid-password` (see
 * `passwordProblem` for the message) or `busy` (too many passwords being processed), the same
 * link still works.
 */
export type RedeemResult =
  { ok: true; email: string } | { ok: false; reason: 'invalid-link' | 'invalid-password' | 'busy' };

/**
 * Use up a link: store the password, confirm the account and end all its sessions. These
 * happen together or not at all, so if this throws, the link still works.
 */
export async function redeemLink(token: string, password: string): Promise<RedeemResult> {
  // Always first. Better Auth also accepts a token exactly as the database holds it, so without
  // this check a stolen hash would open the link. It does not know about deactivation either; an
  // account deactivated after this check is still safe, because that cancels its links.
  const link = await checkLink(token);
  if (!link) return { ok: false, reason: 'invalid-link' };
  if (passwordProblem(password)) return { ok: false, reason: 'invalid-password' };
  try {
    await getAuth().api.resetPassword({ body: { token, newPassword: password } });
  } catch (err) {
    if (err instanceof PasswordQueueFullError) return { ok: false, reason: 'busy' };
    if (isAPIError(err) && err.statusCode < 500) return { ok: false, reason: 'invalid-link' };
    throw authFailure('redeeming a link', err);
  }
  return { ok: true, email: link.email };
}

/** A link for the admin to pass on, because email is not set up or, if `emailFailed`, failed. */
export interface OneTimeLink extends IssuedLink {
  delivered: 'link';
  kind: LinkKind;
  emailFailed: boolean;
}

/** How a link reaches its owner: by email, or handed to the admin to pass on. */
export type Delivery = { delivered: 'email'; email: string } | OneTimeLink;

/**
 * Email a link to its owner, or return it if email is not set up or fails. A returned link is for a
 * signed-in admin only; never show one to whoever asked for the reset.
 */
export async function deliverLink(
  link: IssuedLink,
  to: { kind: LinkKind; employerName?: string | null },
): Promise<Delivery> {
  const tryEmail = emailConfigured();
  if (tryEmail) {
    try {
      const programName = await resolveProgramName();
      const mail =
        to.kind === 'invite'
          ? renderEmployerInvite({
              employerName: to.employerName ?? null,
              acceptUrl: link.url,
              programName,
            })
          : renderPasswordReset({ resetUrl: link.url, programName });
      await sendEmail({ to: link.email, ...mail });
      return { delivered: 'email', email: link.email };
    } catch (err) {
      // Only our own error's reason: any other message could quote the address or the link.
      const reason = err instanceof EmailSendError ? err.reason : 'unexpected error';
      console.warn(`[account-links] ${to.kind} email not sent (${reason})`);
    }
  }
  return { delivered: 'link', kind: to.kind, ...link, emailFailed: tryEmail };
}
