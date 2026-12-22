import {
  createServerClient,
  parseCookieHeader,
  serializeCookieHeader,
  type CookieOptions,
} from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAPIError } from 'better-auth/api';
import { and, eq, isNull } from 'drizzle-orm';
import { authUsers, profiles } from '../../db/schema';
import { getAuth, NO_PROFILE } from './better-auth.server';
import { clientIp } from './client-ip.server';
import { db } from './db.server';
import { env } from './env.server';
import { releaseLoginAttempt, reserveLoginAttempt } from './login-throttle.server';
import { pgError } from './pg-error';

export { hashPassword } from './better-auth.server';

export type AppRole = 'admin' | 'employer';

/** The signed-in person. Role and employer come from `profiles`, read on every request. */
export interface AuthContext {
  userId: string;
  email: string;
  role: AppRole;
  employerId: string | null;
}

/**
 * Pull the role + employer_id claims out of a verified Supabase token's payload. Returns
 * null for missing or unknown claims. Only the login page still uses this.
 *
 * Reads `user_role`, not the top-level `role` claim, which is the Postgres role and stays
 * at 'authenticated'.
 */
export function decodeRoleFromJwtPayload(
  payload: unknown,
): Pick<AuthContext, 'role' | 'employerId'> | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const role = obj['user_role'];
  if (role !== 'admin' && role !== 'employer') return null;
  const employerId = typeof obj['employer_id'] === 'string' ? (obj['employer_id'] as string) : null;
  return { role, employerId };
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

/**
 * What to throw when Better Auth fails for a reason that is not the visitor's. Leaves out
 * the original error, whose message can quote session tokens and email addresses.
 */
function authFailure(step: string, err: unknown): Error {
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
  { ok: true; auth: AuthContext } | { ok: false; reason: 'invalid' | 'throttled' | 'no-profile' };

/**
 * Sign in with an email and password, adding the session cookie to `headers`.
 *
 * `invalid` covers a wrong password, an unknown email and an invited or deactivated account.
 * Show one message for all of them, or the page tells strangers who has an account.
 */
export async function signIn(
  request: Request,
  headers: Headers,
  creds: { email: string; password: string },
): Promise<SignInResult> {
  const email = normaliseEmail(creds.email);
  const attempt = await reserveLoginAttempt([`ip:${clientIp(request)}`, `email:${email}`]);
  if (attempt?.limited) return { ok: false, reason: 'throttled' };

  let session;
  try {
    session = await getAuth().api.signInEmail({
      body: { email, password: creds.password },
      headers: request.headers,
      returnHeaders: true,
    });
  } catch (err) {
    if (!isAPIError(err) || err.statusCode >= 500) throw authFailure('signing in', err);
    return { ok: false, reason: err.body?.code === NO_PROFILE ? 'no-profile' : 'invalid' };
  }

  // Null only if the account changed in the last moment. The cookie is then never sent.
  const auth = await loadAuthContext(session.response.user.id);
  if (!auth) return { ok: false, reason: 'invalid' };

  if (attempt) await releaseLoginAttempt(attempt.id);
  copyCookies(session.headers, headers);
  return { ok: true, auth };
}

/** End the session, adding cookies to `headers` that clear it from the browser. */
export async function signOut(request: Request, headers: Headers): Promise<void> {
  const result = await getAuth().api.signOut({ headers: request.headers, returnHeaders: true });
  copyCookies(result.headers, headers);
}
