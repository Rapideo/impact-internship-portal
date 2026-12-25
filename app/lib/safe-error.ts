import { pgError } from './pg-error';

/**
 * Makes errors safe to log and to send to Sentry. Database errors quote what was being saved:
 * drizzle-orm's message lists every parameter, and Postgres puts values in its message
 * ("invalid input syntax for type uuid: ...") and detail ("Key (email)=(...)"). Here those
 * can be assessment answers, addresses, password hashes and one-time links.
 *
 * Nothing exported here throws, whatever it is given: it runs inside error handlers.
 */

/** Bounds a copy, so a `cause` chain that loops still ends. */
const MAX_DEPTH = 5;
/** Bounds it again, as each error can list any number of others, itself included. */
const MAX_COPIES = 100;
/** Bounds the search. An error with more than this attached is copied without its extras. */
const MAX_VALUES = 2000;

const UNREADABLE = '[unreadable error]';
const unreadable = () => named(new Error(UNREADABLE), 'Error', '');

/** The end of drizzle-orm's message: `Failed query: <sql>\nparams: <values>`. */
const DRIZZLE_PARAMS = /(Failed query: [\s\S]*?)\nparams: [\s\S]*/;

type Clean = (text: unknown) => string;

function named(err: Error, name: string, frames: string): Error {
  err.name = name;
  err.stack = `${name}: ${err.message}${frames}`;
  return err;
}

/** What to say instead of this database error's own message, or null if it is not one. */
function databaseMessage(value: object): string | null {
  if ('query' in value && 'params' in value) return `Failed query: ${String(value.query)}`;
  if (!('message' in value)) return null;
  // This error itself, not one further down its `cause` chain.
  const { code, constraint, constraint_name, routine } = value as Record<string, unknown>;
  const own = pgError({ code, constraint, constraint_name, routine });
  if (!own) return null;
  const where = own.constraint && ` on ${own.constraint}`;
  return `Postgres error ${own.code}${where}${own.routine ? ` (${own.routine})` : ''}`;
}

/**
 * Looks through everything `root` holds, however it holds it. Returns what replaces the text of
 * each database error found, or null if there is nothing to hide.
 */
function findSavedValues(root: unknown): Clean | null {
  const replacements = new Map<string, string>();
  const seen = new Set<unknown>([root]);
  let found = false;
  for (const value of seen) {
    if (seen.size > MAX_VALUES) found = true;
    if (typeof value === 'string' && DRIZZLE_PARAMS.test(value)) found = true;
    if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) continue;
    try {
      const message = databaseMessage(value);
      if (message !== null) {
        found = true;
        const { message: original, detail, where, hint } = value as Record<string, unknown>;
        for (const text of [detail, where, hint]) {
          if (typeof text === 'string' && text) replacements.set(text, '[removed]');
        }
        if (typeof original === 'string' && original) replacements.set(original, message);
      }
      // Before adding any more: a getter can return a new error every time.
      if (seen.size > MAX_VALUES) continue;
      if (value instanceof Error) {
        const { name, stack, cause } = value;
        if ([name, value.message, stack].some((text) => typeof text !== 'string')) found = true;
        seen.add(cause);
        seen.add((value as { errors?: unknown }).errors);
      }
      // Not getters: printing does not run them, and they may do anything.
      for (const key of Reflect.ownKeys(value)) {
        seen.add(Reflect.getOwnPropertyDescriptor(value, key)?.value);
      }
    } catch {
      found = true;
    }
  }
  if (!found) return null;

  // Longest first, as one may be part of another.
  const inOrder = [...replacements].sort(([a], [b]) => b.length - a.length);
  return (text) => {
    if (typeof text !== 'string') return '[no message]';
    const replaced = inOrder.reduce((t, [from, to]) => t.replaceAll(from, () => to), text);
    return replaced.replace(DRIZZLE_PARAMS, '$1');
  };
}

/** The `at ...` lines. Empty if they cannot be told apart from the message above them. */
function stackFrames({ stack, message }: Error): string {
  if (typeof stack !== 'string' || typeof message !== 'string') return '';
  const start = stack.indexOf(message);
  const rest = start < 0 ? '' : stack.slice(start + message.length);
  return /^\n\s+at /.test(rest) ? rest : '';
}

/** For something thrown that is not an error: it could hold anything, so only what it is. */
function describe(value: unknown): string {
  const type =
    typeof value === 'object' && value !== null
      ? (Object.getPrototypeOf(value) as object | null)?.constructor?.name
      : value === null
        ? 'null'
        : typeof value;
  return `Thrown value of type ${typeof type === 'string' ? type : 'object'}`;
}

/**
 * A new error, because the original's other properties can hold the values too. `budget` is
 * shared by everything copied for one error.
 */
function copy(
  value: unknown,
  clean: Clean,
  depth = 0,
  budget = { left: MAX_COPIES },
): Error | undefined {
  if (depth === MAX_DEPTH || budget.left === 0) return undefined;
  budget.left--;
  try {
    const own = typeof value === 'object' && value !== null ? databaseMessage(value) : null;
    if (!(value instanceof Error)) return named(new Error(own ?? describe(value)), 'Error', '');

    const { cause, errors } = value as { cause?: unknown; errors?: unknown };
    const safeCause = cause === undefined ? undefined : copy(cause, clean, depth + 1, budget);
    const safe = new Error(own ?? clean(value.message), safeCause && { cause: safeCause });
    const name = value.name === 'Error' ? value.constructor.name : value.name;
    named(safe, clean(name), clean(stackFrames(value)));
    if (!Array.isArray(errors)) return safe;
    const listed: unknown[] = errors.slice(0, budget.left);
    return Object.assign(safe, { errors: listed.map((e) => copy(e, clean, depth + 1, budget)) });
  } catch {
    return unreadable();
  }
}

/**
 * What to log or report instead of `err`. If there is a database error anywhere in it, this is
 * a copy that keeps the SQL, the SQLSTATE code, the constraint name and the stack, and nothing
 * that was saved. Any other error comes back as it is, and anything else as its type.
 */
export function safeError(err: unknown): Error {
  try {
    if (!(err instanceof Error)) return copy(err, String) ?? unreadable();
    const clean = findSavedValues(err);
    return clean ? (copy(err, clean) ?? unreadable()) : err;
  } catch {
    return unreadable();
  }
}

/** Replaces the saved values from `err` in text made from it. Null if it holds none. */
export function savedValuesIn(err: unknown): Clean | null {
  if (err instanceof Error) return findSavedValues(err);
  const { message } = safeError(err);
  return () => message;
}
