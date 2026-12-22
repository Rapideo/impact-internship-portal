import { describe, it, expect } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm';
import { pgError } from '~/lib/pg-error';

// Shaped like node-postgres's DatabaseError: `code` plus `constraint`.
const pgViolation = () =>
  Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    constraint: 'interns_intern_code_unique',
  });

describe('pgError', () => {
  it('reads a bare pg error', () => {
    expect(pgError(pgViolation())).toEqual({
      code: '23505',
      constraint: 'interns_intern_code_unique',
    });
  });

  it('reads the error drizzle wraps under `cause`', () => {
    const wrapped = new DrizzleQueryError('a failed query', [], pgViolation());
    expect(pgError(wrapped)).toEqual({ code: '23505', constraint: 'interns_intern_code_unique' });
  });

  it('accepts the postgres-js field name `constraint_name`', () => {
    expect(pgError({ code: '23503', constraint_name: 'cohorts_role_id_fk' })).toEqual({
      code: '23503',
      constraint: 'cohorts_role_id_fk',
    });
  });

  it('returns an empty constraint when the error names none', () => {
    expect(pgError({ code: '22P02' })).toEqual({ code: '22P02', constraint: '' });
  });

  it('returns null for a non-Postgres error', () => {
    expect(pgError(new Error('boom'))).toBeNull();
    expect(pgError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBeNull();
    expect(pgError(Object.assign(new Error('pipe'), { code: 'EPIPE' }))).toBeNull();
    expect(pgError(null)).toBeNull();
    expect(pgError('23505')).toBeNull();
  });

  it('returns null, without hanging, when `cause` refers to itself', () => {
    const err = new Error('loop') as Error & { cause?: unknown };
    err.cause = err;
    expect(pgError(err)).toBeNull();
  });
});
