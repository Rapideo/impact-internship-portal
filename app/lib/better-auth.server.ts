import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { eq } from 'drizzle-orm';
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
  profiles,
} from '../../db/schema';
import { db } from './db.server';
import { env } from './env.server';
import { hashPassword, verifyPassword } from './password.server';

/**
 * Better Auth's configuration. Its HTTP handler is deliberately not mounted: the app calls
 * `getAuth().api` through auth.server.ts, which adds the sign-in limit. Mounting the
 * handler would open a way around that limit.
 */

const DAY = 60 * 60 * 24; // seconds

/** The error code when a person's password is right but they have no `profiles` row. */
export const NO_PROFILE = 'NO_PROFILE';

/** Refuse a session to a deactivated account or one with no profile, however it is requested. */
async function refuseUnusableAccount({ userId }: { userId: string }): Promise<void> {
  const [user] = await db
    .select({ deactivatedAt: authUsers.deactivatedAt, role: profiles.role })
    .from(authUsers)
    .leftJoin(profiles, eq(profiles.userId, authUsers.id))
    .where(eq(authUsers.id, userId));
  if (!user || user.deactivatedAt) throw new APIError('FORBIDDEN', { code: 'DEACTIVATED' });
  if (!user.role) throw new APIError('FORBIDDEN', { code: NO_PROFILE });
}

function createAuth() {
  return betterAuth({
    baseURL: env.APP_URL,
    trustedOrigins: [new URL(env.APP_URL).origin],
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
      },
    }),
    advanced: {
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: ['x-vercel-forwarded-for', 'x-forwarded-for'] },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      // An invited account is unconfirmed until its invite is accepted.
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    // Read from the database every time, so a deactivation applies at once.
    session: { expiresIn: 7 * DAY, updateAge: DAY, cookieCache: { enabled: false } },
    databaseHooks: { session: { create: { before: refuseUnusableAccount } } },
    // `verification.storeIdentifier` stays at its default, plain: the one-time links look
    // tokens up by identifier.
    logger: {
      // The message only. The arguments can be database errors, which quote tokens and emails.
      log: (level, message) => console[level === 'error' ? 'error' : 'warn'](`[auth] ${message}`),
    },
  });
}

let instance: ReturnType<typeof createAuth> | undefined;

/** Built on first use, so importing this module needs no environment variables. */
export const getAuth = () => (instance ??= createAuth());
