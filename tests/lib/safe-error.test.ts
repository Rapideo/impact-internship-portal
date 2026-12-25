import { describe, it, expect } from 'vitest';
import { inspect } from 'node:util';
import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import { safeError } from '~/lib/safe-error';

const SAVED = 'saved-value-1234';

/** As `pg` reports it, with the value in every place Postgres can put one. */
function postgresError(over: Record<string, unknown> = {}) {
  const err = new pg.DatabaseError(`duplicate or bad value: "${SAVED}"`, 1, 'error');
  return Object.assign(err, {
    code: '23505',
    constraint: 'users_email_unique',
    routine: '_bt_check_unique',
    detail: `Key (email)=(${SAVED}) already exists.`,
    where: `portal parameter $1 = '${SAVED}'`,
    ...over,
  });
}
const queryError = (cause?: Error) =>
  new DrizzleQueryError('update "users" set "email" = $1', [SAVED], cause);

/** What `console.error` prints, and more. */
const printed = (err: unknown) =>
  inspect(err, { depth: 10, showHidden: true }) + String((err as Error).stack);

describe('safeError', () => {
  it.each([
    ['a query error', () => queryError(postgresError())],
    ['a bare Postgres error', () => postgresError()],
    ['one wrapped twice', () => new Error('saving', { cause: queryError(postgresError()) })],
    [
      'one quoted by the error that wraps it',
      () => {
        const cause = queryError(postgresError());
        return new Error(`Could not save: ${cause.message}`, { cause });
      },
    ],
    ['one inside an AggregateError', () => new AggregateError([queryError(postgresError())], 'x')],
  ])('keeps what diagnoses %s, without the saved values', (_name, make) => {
    const original = make();
    expect(printed(original)).toContain(SAVED);
    const text = printed(safeError(original));
    expect(text).not.toContain(SAVED);
    expect(text).toContain('23505');
    expect(text).toContain('users_email_unique');
    expect(text).toContain('safe-error.test.ts');
  });

  it('keeps the SQL, which has placeholders', () => {
    expect((safeError(queryError()) as Error).message).toBe(
      'Failed query: update "users" set "email" = $1',
    );
  });

  it('removes parameters from a message that has lost its error', () => {
    expect(printed(safeError(new Error(`Oops. ${queryError().message}`)))).not.toContain(SAVED);
  });

  it('drops the stack when a saved value could be hiding in it', () => {
    const err = queryError();
    err.stack = `Error: ${SAVED}\n    at ${SAVED}`;
    expect(printed(safeError(err))).not.toContain(SAVED);
  });

  it('is not fooled by a saved value that looks like a stack line', () => {
    const err = new DrizzleQueryError('select $1', [`\n    at ${SAVED}`]);
    expect(printed(safeError(err))).not.toContain(SAVED);
  });

  it('ends on a chain that loops', () => {
    const err = queryError();
    err.cause = err;
    expect(printed(safeError(err))).not.toContain(SAVED);
  });

  it('returns any other error as it is', () => {
    const plain = new TypeError('x is not a function', { cause: new Error('why') });
    expect(safeError(plain)).toBe(plain);
    const detailed = Object.assign(new Error('no reply'), { code: 'ECONNRESET', socket: {} });
    expect(safeError(detailed)).toBe(detailed);
  });

  it.each([
    [
      'a wrapper quoting the Postgres message, with the query error as its cause',
      () => {
        const cause = queryError(postgresError());
        return new Error(`Could not save: ${(cause.cause as Error).message}`, { cause });
      },
    ],
    [
      'an AggregateError quoting a member',
      () => new AggregateError([postgresError()], `All failed: ${postgresError().message}`),
    ],
    [
      'an error quoting the detail of its cause',
      () => new Error(postgresError().detail, { cause: postgresError() }),
    ],
    [
      'a database error in another property',
      () => Object.assign(new Error('x'), { info: { original: queryError(postgresError()) } }),
    ],
    [
      'a database error that is a plain object',
      () => new Error('x', { cause: { ...postgresError(), message: postgresError().message } }),
    ],
    ['a thrown string', () => postgresError().message],
    ['a thrown object', () => ({ reason: queryError(postgresError()) })],
  ])('removes the saved values from %s', (_name, make) => {
    expect(printed(make())).toContain(SAVED);
    expect(printed(safeError(make()))).not.toContain(SAVED);
  });

  it.each([
    ['text', 'string'],
    [undefined, 'undefined'],
    [null, 'null'],
    [{ status: 404 }, 'Object'],
    [new Response(), 'Response'],
  ])('gives only the type of something thrown that is not an error', (value, type) => {
    const safe = safeError(value);
    expect(safe).toBeInstanceOf(Error);
    expect((safe as Error).message).toBe(`Thrown value of type ${type}`);
  });

  const withGetter = (name: string) =>
    Object.defineProperty(new Error('x'), name, {
      enumerable: true,
      get() {
        throw new Error(SAVED);
      },
    });
  it.each([
    ['a throwing `cause` getter', () => withGetter('cause')],
    ['a throwing `message` getter', () => withGetter('message')],
    ['a throwing `stack` getter', () => withGetter('stack')],
    ['a throwing `errors` getter', () => withGetter('errors')],
    ['a throwing getter with another name', () => withGetter('other')],
    ['an undefined `message`', () => Object.assign(new Error('x'), { message: undefined })],
    ['an object `message`', () => Object.assign(new Error('x'), { message: { a: SAVED } })],
    ['an unreadable cause', () => new Error('outer', { cause: withGetter('message') })],
    ['a null prototype', () => Object.create(null) as unknown],
    [
      'traps that throw',
      () =>
        new Proxy(new Error('x'), {
          getPrototypeOf() {
            throw new Error(SAVED);
          },
        }),
    ],
  ])('never throws: %s', (_name, make) => {
    const safe = safeError(make()) as Error;
    expect(typeof safe.message).toBe('string');
    expect(printed(safe)).not.toContain(SAVED);
  });

  it('keeps the rest of a chain when one error in it cannot be read', () => {
    const safe = safeError(new Error('outer', { cause: withGetter('message') })) as Error;
    expect(safe.message).toBe('outer');
    expect((safe.cause as Error).message).toBe('[unreadable error]');
  });

  // Without a limit these run for ever, or for minutes, so the counting ends them.
  it('ends when each `cause` is a new error', () => {
    let reads = 0;
    const endless = (): Error =>
      Object.defineProperty(new Error('x'), 'cause', {
        get() {
          if (++reads > 10_000) throw new Error('read too often');
          return endless();
        },
      });
    expect(safeError(endless()).message).toBe('x');
    expect(reads).toBeLessThan(5000);
  }, 5000);

  it('copies only so many errors from one that lists itself many times', () => {
    let reads = 0;
    const err = queryError();
    const errors = Array<Error>(30).fill(err);
    Object.defineProperty(err, 'errors', {
      get() {
        if (++reads > 5000) throw new Error('read too often');
        return errors;
      },
    });
    expect(printed(safeError(err))).not.toContain(SAVED);
    expect(reads).toBeLessThan(500);
  }, 5000);
});
