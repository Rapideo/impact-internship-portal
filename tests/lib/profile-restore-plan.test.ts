import { describe, expect, it } from 'vitest';
import { planProfileRestore, type ProfileRow } from '../../db/profile-restore-plan';

const EMPLOYER = '11111111-1111-1111-1111-111111111101';
const staff: ProfileRow = { userId: 'staff', role: 'admin', employerId: null };
const partner: ProfileRow = { userId: 'partner', role: 'employer', employerId: 'their-employer' };
const devAdmin: ProfileRow = { userId: 'dev-admin', role: 'admin', employerId: null };
const devEmployer: ProfileRow = { userId: 'dev-emp', role: 'employer', employerId: EMPLOYER };

describe('planProfileRestore', () => {
  it('restores every existing profile unchanged', () => {
    expect(planProfileRestore([staff, partner], [])).toEqual([staff, partner]);
  });

  it('corrects a development account that `admin:create` made an admin', () => {
    const wrong: ProfileRow = { ...devEmployer, role: 'admin', employerId: null };
    expect(planProfileRestore([staff, wrong], [devAdmin, devEmployer])).toEqual([
      staff,
      devEmployer,
      devAdmin,
    ]);
  });

  it('keeps when each profile was created, also for a development account', () => {
    const createdAt = '2026-05-13 10:00:00.123456+00';
    const existing = [staff, devAdmin].map((row) => ({ ...row, createdAt }));
    expect(planProfileRestore(existing, [devAdmin])).toEqual(existing);
  });

  it('gives a development account without a profile its fixed role', () => {
    expect(planProfileRestore([], [devAdmin, devEmployer])).toEqual([devAdmin, devEmployer]);
  });

  it('restores nothing when there are no accounts', () => {
    expect(planProfileRestore([], [])).toEqual([]);
  });
});
