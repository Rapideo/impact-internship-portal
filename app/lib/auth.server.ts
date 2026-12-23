import {
  createServerClient,
  parseCookieHeader,
  serializeCookieHeader,
  type CookieOptions,
} from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAPIError } from 'better-auth/api';
import { and, eq, isNull } from 'drizzle-orm';
import { authSessions, authUsers, profiles } from '../../db/schema';
import { getAuth, NO_PROFILE } from './better-auth.server';
import { clientIp } from './client-ip.server';
import { db } from './db.server';
import { env } from './env.server';
import { releaseLoginAttempt, reserveLoginAttempt } from './login-throttle.server';
import { PasswordQueueFullError } from './password.server';
import { pgError } from './pg-error';

export { hashPassword, PasswordQueueFullError } from './password.server';

export type AppRole = 'admin' | 'employer';

/** The signed-in person. Role and employer come from `profiles`, read on every request. */
export interface AuthContext {
  userId: string;
  email: string;
  role: AppRole;
  employerId: string | null;
}

/**
 * Create a Supabase server client bound to the current request's cookies. Being removed:
 * for auth state use `getAuthContext`.
 */
export function createSupabaseServerClient(request: Request, headers: Headers): SupabaseClient {
  const cookies = parseCookieHeader(request.headers.get('Cookie') ?? '');
  return createServerClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return cookies;
      },
      setAll(toSet: { name: string; value: string; options: CookieOptions }[]) {
        for (const { name, value, options } of toSet) {
          headers.append('Set-Cookie', serializeCookieHeader(name, value, options));
        }
      },
    },
  });
}

export const normaliseEmail = (raw: string): string => raw.trim().toLowerCase();

function copyCookies(from: Headers, to: Headers): void {
  for (const cookie of from.getSetCookie()) to.append('Set-Cookie', cookie);
}

/** Something about an account was refused. The message is written for the person asking. */
export class AccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountError';
  }
}

/**
 * What to throw when Better Auth or an account query fails for a reason that is not the
 * visitor's. Leaves out the original error, whose message can quote session tokens, one-time
 * links, password hashes and email addresses.
 */
export function authFailure(step: string, err: unknown): Error {
  return new Error(`Auth: ${step} failed (${pgError(err)?.code ?? 'no database error code'})`);
}

/** Null if the account is gone, deactivated, or has no profile. */
async function loadAuthContext(userId: string): Promise<AuthContext | null> {
  const [row] = await db
    .select({
      userId: authUsers.id,
      email: authUsers.email,
      role: profiles.role,
      employerId: profiles.employerId,
    })
    .from(authUsers)
    .innerJoin(profiles, eq(profiles.userId, authUsers.id))
    .where(and(eq(authUsers.id, userId), isNull(authUsers.deactivatedAt)));
  return row ?? null;
}

/**
 * Who is signed in, or null. Checks the session and account in the database every time.
 * May add cookies to `headers` (a session is extended daily), so return those headers.
 */
export async function getAuthContext(
  request: Request,
  headers: Headers,
): Promise<AuthContext | null> {
  let session;
  try {
    session = await getAuth().api.getSession({ headers: request.headers, returnHeaders: true });
  } catch (err) {
    // The session was deleted while it was being extended.
    if (isAPIError(err) && err.statusCode === 401) return null;
    throw authFailure('reading the session', err);
  }
  copyCookies(session.headers, headers);
  return session.response ? loadAuthContext(session.response.user.id) : null;
}

export type SignInResult =
  | { ok: true; auth: AuthContext }
  | { ok: false; reason: 'invalid' | 'throttled' | 'busy' | 'no-profile' };

/**
 * Sign in with an email and password, adding the session cookie to `headers`.
 *
 * `invalid` covers a wrong password, an unknown email and an invited or deactivated account.
 * Show one message for all of them, or the page tells strangers who has an account.
 *
 * `throttled` and `busy` mean the password was not checked: too many recent failures, or too
 * many other sign-ins in progress. `no-profile` is given only for the right password.
 */
export async function signIn(
  request: Request,
  headers: Headers,
  creds: { email: string; password: string },
): Promise<SignInResult> {
  const email = normaliseEmail(creds.email);
  const attempt = await reserveLoginAttempt([`ip:${clientIp(request)}`, `email:${email}`]);
  if (attempt.limited) return { ok: false, reason: 'throttled' };

  let session;
  let auth;
  try {
    session = await getAuth().api.signInEmail({
      body: { email, password: creds.password },
      headers: request.headers,
      returnHeaders: true,
    });
    auth = await loadAuthContext(session.response.user.id);
  } catch (err) {
    if (isAPIError(err) && err.statusCode < 500) {
      return { ok: false, reason: err.body?.code === NO_PROFILE ? 'no-profile' : 'invalid' };
    }
    // Not the visitor's failure, so it must not count towards locking them out.
    await releaseLoginAttempt(attempt.id);
    if (err instanceof PasswordQueueFullError) return { ok: false, reason: 'busy' };
    throw authFailure('signing in', err);
  }
  // Only if the account changed in the last moment. The cookie is then never sent.
  if (!auth) return { ok: false, reason: 'invalid' };

  await releaseLoginAttempt(attempt.id);
  copyCookies(session.headers, headers);
  return { ok: true, auth };
}

/**
 * End the session, adding cookies to `headers` that clear it from the browser. Throws, and
 * leaves the cookie alone, if the session could not be ended.
 */
export async function signOut(request: Request, headers: Headers): Promise<void> {
  const { api } = getAuth();
  try {
    // Deleted here because Better Auth's signOut reports success even if its delete fails.
    const current = await api.getSession({
      headers: request.headers,
      query: { disableRefresh: true },
    });
    if (current) await db.delete(authSessions).where(eq(authSessions.id, current.session.id));
    await clearSessionCookie(request, headers);
  } catch (err) {
    throw authFailure('signing out', err);
  }
}

/** Better Auth's signOut clears the cookie even if it cannot delete the session. */
async function clearSessionCookie(request: Request, headers: Headers): Promise<void> {
  const result = await getAuth().api.signOut({ headers: request.headers, returnHeaders: true });
  copyCookies(result.headers, headers);
}

/**
 * `signOut` for a page that has already done something it cannot undo. Never throws, and
 * clears the cookie even if the session could not be ended; that is logged.
 */
export async function signOutOfBrowser(request: Request, headers: Headers): Promise<void> {
  try {
    await signOut(request, headers);
  } catch (err) {
    console.error(err);
    await clearSessionCookie(request, headers).catch((e: unknown) =>
      console.error(authFailure('clearing the session cookie', e)),
    );
  }
}
