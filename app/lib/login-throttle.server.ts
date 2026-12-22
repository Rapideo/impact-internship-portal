import { createHash } from 'node:crypto';
import { and, gt, inArray, lt, sql } from 'drizzle-orm';
import { loginAttempts } from '../../db/schema';
import { db as defaultDb, type DB } from './db.server';
import { pgError } from './pg-error';
import { withTimeout } from './with-timeout';

/**
 * Limits failed sign-ins per key (one key for the address, one for the email). Works like
 * `identity-throttle.server.ts`: the attempt is recorded as a failure before the password
 * is checked and removed if it succeeds. Each of N parallel attempts then counts its own
 * row plus every earlier one, so no more than LOGIN_MAX_FAILURES get past.
 *
 * Fails OPEN: if the database errors or is slow here, the attempt goes ahead unlimited.
 */
export const LOGIN_WINDOW_MINUTES = 15;
export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_DB_TIMEOUT_MS = 4_000;
const RETENTION_HOURS = 24;

interface Opts {
  db?: DB;
  timeoutMs?: number;
}

/** Run one database step; on an error or timeout, log it and return null. */
async function failOpen<T>(label: string, opts: Opts, step: (db: DB) => Promise<T>) {
  try {
    return await withTimeout(
      label,
      opts.timeoutMs ?? LOGIN_DB_TIMEOUT_MS,
      step(opts.db ?? defaultDb),
    );
  } catch (err) {
    // Not the error itself: drizzle puts the query's parameters in its message.
    console.error('[login-throttle] %s failed; failing open (%s)', label, pgError(err)?.code ?? '');
    return null;
  }
}

/**
 * Keys are stored hashed, so the table holds no email addresses and no input can be too
 * long to index, which would make the insert fail and so let the attempt through.
 */
const stored = (key: string) => createHash('sha256').update(key).digest('hex');

/**
 * Record an attempt against every key, and say whether any of them is now over the limit.
 * A limited attempt is refused, not failed, so its rows are removed again here.
 *
 * `id` stands for the whole reservation: one row per key, their ids joined by commas.
 */
export async function reserveLoginAttempt(
  keys: string[],
  opts: Opts = {},
): Promise<{ id: string; limited: boolean } | null> {
  const now = Date.now();
  const hashed = [...new Set(keys.map(stored))];

  const reserved = await failOpen('reserve', opts, async (db) => {
    const rows = await db
      .insert(loginAttempts)
      .values(hashed.map((key) => ({ key, attemptedAt: new Date(now) })))
      .returning({ id: loginAttempts.id });
    // A separate statement, so it sees every attempt committed before it.
    const counts = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(loginAttempts)
      .where(
        and(
          inArray(loginAttempts.key, hashed),
          gt(loginAttempts.attemptedAt, new Date(now - LOGIN_WINDOW_MINUTES * 60_000)),
        ),
      )
      .groupBy(loginAttempts.key);
    return {
      id: rows.map((r) => r.id).join(','),
      limited: counts.some((c) => c.n > LOGIN_MAX_FAILURES),
    };
  });

  // Separate steps, so neither can turn a `limited` answer into a failure to answer.
  if (reserved?.limited) await releaseLoginAttempt(reserved.id, opts);
  await failOpen('prune', opts, (db) =>
    db
      .delete(loginAttempts)
      .where(lt(loginAttempts.attemptedAt, new Date(now - RETENTION_HOURS * 3_600_000))),
  );
  return reserved;
}

/** Remove a reservation: the attempt succeeded, so it is not a failure. */
export async function releaseLoginAttempt(id: string, opts: Opts = {}): Promise<void> {
  await failOpen('release', opts, (db) =>
    db.delete(loginAttempts).where(inArray(loginAttempts.id, id.split(','))),
  );
}
