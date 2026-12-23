import { pgError } from './pg-error';

/**
 * Makes errors safe to log and to send to Sentry. Database errors quote what was being saved:
 * drizzle-orm's message lists every parameter, and Postgres puts values in its message
 * ("invalid input syntax for type uuid: ...") and detail ("Key (email)=(...)"). Here those
 * can be assessment answers, addresses, password hashes and one-time links.
 */

/** Bounds the walk, so a `cause` chain that loops still ends. */
const MAX_DEPTH = 5;

/** The end of drizzle-orm's message: `Failed query: <sql>\nparams: <values>`. */
const DRIZZLE_PARAMS = /(Failed query: [\s\S]*?)\nparams: [\s\S]*/;

const isDrizzleQueryError = (err: Error) => 'query' in err && 'params' in err;

/** The error's message without any saved value. SQL text stays: its values are `$1`, `$2`. */
export function safeMessage(err: Error): string {
  if (isDrizzleQueryError(err))
    return `Failed query: ${String((err as { query?: unknown }).query)}`;
  // This error itself, not one further down its `cause` chain.
  const own = pgError({ ...err, cause: undefined });
  if (own) {
    const where = own.constraint && ` on ${own.constraint}`;
    return `Postgres error ${own.code}${where}${own.routine ? ` (${own.routine})` : ''}`;
  }
  const { cause } = err;
  // Wrapping an error often means quoting it.
  const message =
    cause instanceof Error && cause.message
      ? err.message.replaceAll(cause.message, () => safeMessage(cause))
      : err.message;
  return message.replace(DRIZZLE_PARAMS, '$1');
}

/** The `at ...` lines. Empty if they cannot be told apart from the message above them. */
function stackFrames(err: Error): string {
  const stack = err.stack ?? '';
  const start = stack.indexOf(err.message);
  const rest = start < 0 ? '' : stack.slice(start + err.message.length);
  return /^\n\s+at /.test(rest) ? rest : '';
}

function redact(err: unknown, depth: number): unknown {
  if (!(err instanceof Error)) return err;
  if (depth === MAX_DEPTH) return undefined;

  const message = safeMessage(err);
  const cause = redact(err.cause, depth + 1);
  const errors = 'errors' in err && Array.isArray(err.errors) ? err.errors : [];
  const safeErrors = errors.map((e: unknown) => redact(e, depth + 1));
  const unchanged =
    message === err.message && cause === err.cause && safeErrors.every((e, i) => e === errors[i]);
  if (unchanged) return err;

  // A new error, because the original's other properties hold the values too.
  const safe = new Error(message, cause === undefined ? undefined : { cause });
  safe.name = err.name === 'Error' ? err.constructor.name : err.name;
  safe.stack = `${safe.name}: ${message}${stackFrames(err)}`;
  return safeErrors.length ? Object.assign(safe, { errors: safeErrors }) : safe;
}

/**
 * What to log or report instead of `err`. A database error anywhere in it is replaced by a copy
 * that keeps the SQL, the SQLSTATE code, the constraint name and the stack, and nothing that
 * was saved. Anything else comes back as it is.
 */
export const safeError = (err: unknown): unknown => redact(err, 0);
