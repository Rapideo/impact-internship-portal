/**
 * Which `profiles` rows `db:seed` writes back. Truncating `employers` empties `profiles`
 * too, and an account without a profile cannot sign in. The login tables (`auth.*`) refer
 * to nothing the seed truncates, so accounts, passwords and sessions are not affected.
 *
 * Pure, so it can be tested without a database. tests/rls/seed.test.ts covers the whole.
 */
export interface ProfileRow {
  userId: string;
  role: 'admin' | 'employer';
  employerId: string | null;
  createdAt?: string;
}

/**
 * Every row that was there, except that the development accounts always get their fixed
 * role and employer: `admin:create` makes every account an admin, so what they had may
 * be wrong, and they may have had no row at all.
 */
export function planProfileRestore(
  existing: ProfileRow[],
  developmentAccounts: ProfileRow[],
): ProfileRow[] {
  const byUser = new Map(existing.map((row) => [row.userId, row]));
  for (const row of developmentAccounts) {
    byUser.set(row.userId, { ...byUser.get(row.userId), ...row });
  }
  return [...byUser.values()];
}
