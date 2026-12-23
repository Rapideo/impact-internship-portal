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

  it('returns anything else as it is', () => {
    const plain = new TypeError('x is not a function', { cause: new Error('why') });
    for (const value of [plain, 'text', undefined, null, { status: 404 }]) {
      expect(safeError(value)).toBe(value);
    }
  });
});
