// getAuthContext, signIn and signOut are tested against a database in tests/rls/auth-sessions.test.ts.
import { describe, it, expect } from 'vitest';
import { decodeRoleFromJwtPayload, normaliseEmail } from '~/lib/auth.server';

describe('decodeRoleFromJwtPayload', () => {
  it('returns null if claims are absent', () => {
    expect(decodeRoleFromJwtPayload(null)).toBeNull();
    expect(decodeRoleFromJwtPayload({})).toBeNull();
  });

  it('returns role and employerId from a well-formed payload', () => {
    const payload = {
      user_role: 'employer',
      employer_id: '11111111-1111-1111-1111-111111111101',
    };
    expect(decodeRoleFromJwtPayload(payload)).toEqual({
      role: 'employer',
      employerId: '11111111-1111-1111-1111-111111111101',
    });
  });

  it('returns admin without employerId', () => {
    const payload = { user_role: 'admin' };
    expect(decodeRoleFromJwtPayload(payload)).toEqual({ role: 'admin', employerId: null });
  });

  it('returns null for an unknown role', () => {
    expect(decodeRoleFromJwtPayload({ user_role: 'superuser' })).toBeNull();
  });

  it('ignores top-level role claim (PostgREST role, not app role)', () => {
    // The hook leaves the JWT top-level `role` at 'authenticated' for
    // PostgREST. `decodeRoleFromJwtPayload` must not be fooled by it.
    expect(decodeRoleFromJwtPayload({ role: 'admin' })).toBeNull();
  });
});

describe('normaliseEmail', () => {
  it('trims and lower-cases', () => {
    expect(normaliseEmail('  Admin@Example.com ')).toBe('admin@example.com');
  });
});
