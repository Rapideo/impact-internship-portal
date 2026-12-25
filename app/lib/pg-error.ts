/**
 * Read the Postgres error out of whatever a database call threw.
 *
 * drizzle-orm wraps driver errors in `DrizzleQueryError` and keeps the Postgres
 * error under `.cause`, so checking `err.code` directly misses it. `pg` names the
 * violated constraint `constraint`; postgres-js names it `constraint_name`.
 */
export interface PgError {
  /** SQLSTATE, e.g. `23505` (unique violation) or `23503` (foreign key violation). */
  code: string;
  /** Violated constraint or unique index name; empty when the error names none. */
  constraint: string;
  /** The Postgres function that raised it. Tells apart errors that share a code. */
  routine?: string;
}

/** Bounds the walk, so a `cause` chain that loops cannot hang a request. */
const MAX_CAUSE_DEPTH = 5;

/** Five characters, at least one of them a digit: rules out Node codes such as `EPIPE`. */
const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;

export function pgError(err: unknown): PgError | null {
  let current = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (typeof current !== 'object' || current === null) return null;
    const e = current as {
      code?: unknown;
      constraint?: unknown;
      constraint_name?: unknown;
      routine?: unknown;
      cause?: unknown;
    };
    if (typeof e.code === 'string' && SQLSTATE.test(e.code)) {
      const constraint = e.constraint ?? e.constraint_name;
      return {
        code: e.code,
        constraint: typeof constraint === 'string' ? constraint : '',
        routine: typeof e.routine === 'string' ? e.routine : undefined,
      };
    }
    current = e.cause;
  }
  return null;
}
