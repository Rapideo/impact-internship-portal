import { sql } from 'drizzle-orm';
import type { AppRole } from './auth.server';
import { db, type DB, type Tx } from './db.server';
import { pgError } from './pg-error';

/** The signed-in user a transaction runs as. Take it from the session, never from input. */
export interface UserDbAuth {
  userId: string;
  role: AppRole;
  employerId: string | null;
}

/**
 * Run `fn` in one transaction as the signed-in user, under row-level security.
 *
 * The app's login bypasses RLS, so only queries made on `tx` are restricted: inside
 * `fn`, never use `db`. The role and claims are local to the transaction, so commit
 * or rollback clears them before the connection returns to the pool.
 *
 * RLS raises 42501 for a row the user may not store, but it only hides rows from
 * UPDATE and DELETE. Pass those through `requireWritten`.
 *
 * Handle database errors outside this call. One caught inside `fn` has already aborted the
 * transaction, so the call rejects even if `fn` returns normally.
 */
export function withUserDb<T>(auth: UserDbAuth, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withUserDbOn(db, auth, fn);
}

/** `withUserDb` on a given database. Exported for tests, which need a one-connection pool. */
export function withUserDbOn<T>(
  database: DB,
  auth: UserDbAuth,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  // The policies read the application role from `user_role`; `role` is the Postgres role.
  const claims = JSON.stringify({
    sub: auth.userId,
    role: 'authenticated',
    user_role: auth.role,
    employer_id: auth.employerId,
  });
  return database.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('request.jwt.claims', ${claims}, true)`);
    await tx.execute(sql`SET LOCAL ROLE authenticated`);
    const result = await fn(tx);
    // Postgres answers COMMIT on an aborted transaction with a silent rollback, so ask first.
    await tx.execute(sql`SELECT 1`);
    return result;
  });
}

/** A write matched no rows: the row does not exist, or RLS hid it from this user. */
export class NothingWrittenError extends Error {
  constructor() {
    super('Nothing was written: the row does not exist or this user may not change it');
    this.name = 'NothingWrittenError';
  }
}

/** The first row of a `.returning()` result. Throws `NothingWrittenError` if there is none. */
export function requireWritten<R>(rows: R[]): R {
  const [row] = rows;
  if (row === undefined) throw new NothingWrittenError();
  return row;
}

/** Raises 42501 for a row the policies refuse. A missing grant is 42501 too, from elsewhere. */
const POLICY_CHECK = 'ExecWithCheckOptions';

/**
 * What to tell someone whose `withUserDb` write failed. A row that is gone and one that
 * belongs to somebody else get the same reply, so it never reveals that the other exists.
 *
 * Logs an unexpected failure by its code alone: database errors quote the values being saved.
 * That includes a 42501 that is not about the row, which means the database is set up wrongly.
 */
export function writeFailure(step: string, err: unknown): { status: 403 | 500; message: string } {
  const pg = pgError(err);
  const code = pg?.code;
  const refused = err instanceof NothingWrittenError || pg?.routine === POLICY_CHECK;
  if (!refused) console.error(`[db] ${step} failed (${code ?? 'no database error code'})`);
  if (refused || code === '42501') {
    return {
      status: 403,
      message:
        'Nothing was changed. This record may have been removed, or you may not have access to it.',
    };
  }
  return {
    status: 500,
    message:
      'Something went wrong, so this may not have been saved. Reload the page to check, then try again.',
  };
}
