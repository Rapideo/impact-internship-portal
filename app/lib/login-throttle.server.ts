import { createHash, randomUUID } from 'node:crypto';
import { and, gt, inArray, lt, sql } from 'drizzle-orm';
import { loginAttempts } from '../../db/schema';
import { db as defaultDb, type DB } from './db.server';
import { pgError } from './pg-error';
import { withTimeout } from './with-timeout';

/**
 * Limits failed sign-ins per key (one key for the address, one for the email), and requests
 * for a reset link, under keys of their own. Works like
 * `identity-throttle.server.ts`: the attempt is recorded as a failure before the password
 * is checked and removed if it succeeds. Each of N parallel attempts then counts its own
 * row plus every earlier one, so no more than LOGIN_MAX_FAILURES get past.
 *
 * Fails OPEN: if the database errors or is slow here, the attempt goes ahead unlimited.
 */
export const LOGIN_WINDOW_MINUTES = 15;
export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_DB_TIMEOUT_MS = 4_000;
export const LOGIN_LIMIT_MESSAGE = `Too many attempts. Wait ${LOGIN_WINDOW_MINUTES} minutes and try again.`;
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

/** Reservations whose insert has not finished, by reservation id. */
const inserting = new Map<string, Promise<unknown>>();

/**
 * Record an attempt against every key, and say whether any of them is now over the limit.
 * A limited attempt is refused, not failed, so its rows are removed again here.
 *
 * `id` stands for the whole reservation: one row per key, their ids joined by commas. The
 * ids are chosen here, not by the database, so a reservation that timed out can still be
 * released if its insert goes through later.
 */
export async function reserveLoginAttempt(
  keys: string[],
  opts: Opts = {},
): Promise<{ id: string; limited: boolean }> {
  const now = Date.now();
  const hashed = [...new Set(keys.map(stored))];
  const rows = hashed.map((key) => ({ id: randomUUID(), key, attemptedAt: new Date(now) }));
  const id = rows.map((r) => r.id).join(',');

  const limited = await failOpen('reserve', opts, async (db) => {
    const insert = db.insert(loginAttempts).values(rows).execute();
    inserting.set(id, insert);
    await insert.finally(() => inserting.delete(id));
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
    return counts.some((c) => c.n > LOGIN_MAX_FAILURES);
  });

  // Separate steps, so neither can turn a `limited` answer into a failure to answer.
  if (limited) await releaseLoginAttempt(id, opts);
  await failOpen('prune', opts, (db) =>
    db
      .delete(loginAttempts)
      .where(lt(loginAttempts.attemptedAt, new Date(now - RETENTION_HOURS * 3_600_000))),
  );
  return { id, limited: limited ?? false };
}

/** Remove a reservation, because the attempt was not a failure to sign in. */
export async function releaseLoginAttempt(id: string, opts: Opts = {}): Promise<void> {
  await failOpen('release', opts, async (db) => {
    // Deleting before a slow insert has landed would miss it. This step carries on after its
    // timeout, so the rows still go once the insert does.
    await inserting.get(id)?.catch(() => {});
    await db.delete(loginAttempts).where(inArray(loginAttempts.id, id.split(',')));
  });
}
