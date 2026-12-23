// getAuthContext, signIn and signOut are tested against a database in tests/rls/auth-sessions.test.ts.
import { describe, it, expect } from 'vitest';
import { normaliseEmail } from '~/lib/auth.server';

describe('normaliseEmail', () => {
  it('trims and lower-cases', () => {
    expect(normaliseEmail('  Admin@Example.com ')).toBe('admin@example.com');
  });
});
