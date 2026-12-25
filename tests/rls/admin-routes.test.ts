// The admin pages that name an account, and the admin forms that record who submitted them,
// requested with a real session against a real database.
//
// Owns the users, employer and phase below, and everything belonging to that employer.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { and, eq, inArray } from 'drizzle-orm';
import {
  assessmentSubmissions,
  authAccounts,
  authUsers,
  cohortPhases,
  cohorts,
  employers,
  interns,
  loginAttempts,
  phases,
  profiles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { loadQuestionSet, stitchedCompetencyQuestions } from '~/lib/question-engine.server';
import { answerAll } from './answers';
import { overlapping } from './overlapping';
import { cookieFrom, visit } from './app-handler';

const PASSWORD = 'Made-Up-Passw0rd';
const id = (suffix: string) => `babababa-0000-4000-8000-0000000000${suffix}`;
const ADMIN = { id: id('01'), email: 'robin.admin-routes@example.com' };
const ACTIVE = { id: id('02'), email: 'admin-routes-active@example.com', emailVerified: true };
const INVITED = { id: id('03'), email: 'admin-routes-invited@example.com', emailVerified: false };
const NEWEST = { id: id('04'), email: 'admin-routes-newest@example.com', emailVerified: false };
const USERS = [ADMIN, ACTIVE, INVITED, NEWEST].map((u) => u.id);
const EMPLOYER = id('11');
const COHORT = id('12');
const INTERN = id('13');
const SUBMISSION = id('14');
const PHASE = id('15');

async function removeFixtures() {
  await db.delete(assessmentSubmissions).where(eq(assessmentSubmissions.internId, INTERN));
  await db.delete(interns).where(eq(interns.id, INTERN));
  await db.delete(cohorts).where(eq(cohorts.id, COHORT));
  await db.delete(authUsers).where(inArray(authUsers.id, USERS));
  await db.delete(employers).where(eq(employers.id, EMPLOYER));
  await db.delete(phases).where(eq(phases.id, PHASE));
  await db.delete(loginAttempts);
}

let cookie: string;
beforeAll(async () => {
  await removeFixtures();
  await db.insert(phases).values({ id: PHASE, label: 'Admin Routes Test', sortOrder: 99 });
  await db.insert(employers).values({ id: EMPLOYER, name: 'Admin Routes Test Employer' });
  await db.insert(cohorts).values({ id: COHORT, employerId: EMPLOYER, name: 'Admin Routes Test' });
  await db.insert(cohortPhases).values({ cohortId: COHORT, phaseId: PHASE, sortOrder: 1 });
  await db.insert(interns).values({ id: INTERN, cohortId: COHORT, internCode: 'IMP-19-9908' });
  await db.insert(authUsers).values({ ...ADMIN, emailVerified: true });
  await db.insert(profiles).values({ userId: ADMIN.id, role: 'admin' });
  await db.insert(authAccounts).values({
    userId: ADMIN.id,
    accountId: ADMIN.id,
    providerId: 'credential',
    password: await bcrypt.hash(PASSWORD, 4),
  });
  cookie = cookieFrom(await visit('/login', { email: ADMIN.email, password: PASSWORD }));
});
beforeEach(async () => {
  await db.delete(assessmentSubmissions).where(eq(assessmentSubmissions.internId, INTERN));
  await db.delete(authUsers).where(inArray(authUsers.id, [ACTIVE.id, INVITED.id, NEWEST.id]));
});
afterAll(removeFixtures);

const open = async (path: string) => {
  const page = await visit(path, undefined, { cookie });
  expect(page.status).toBe(200);
  return page.html;
};
const addSubmission = (submittedBy: string | null) =>
  db.insert(assessmentSubmissions).values({
    id: SUBMISSION,
    internId: INTERN,
    type: 'competency',
    phase: PHASE,
    answers: {},
    submittedBy,
  });

it('the home page greets the person signed in, and the menu shows their email', async () => {
  const html = await open('/admin');
  expect(html).toContain('ROBIN');
  expect(html).toContain(ADMIN.email);
});

describe("an employer's page", () => {
  const path = `/admin/settings/employers/${EMPLOYER}`;
  const addAccounts = async (accounts: (typeof ACTIVE)[]) => {
    for (const [i, user] of accounts.entries()) {
      const createdAt = new Date(Date.UTC(2026, 0, 1 + i));
      await db.insert(authUsers).values({ ...user, createdAt });
      await db.insert(profiles).values({ userId: user.id, role: 'employer', employerId: EMPLOYER });
    }
  };

  it('shows the active account rather than a pending one, and nobody else', async () => {
    await addAccounts([INVITED, ACTIVE, NEWEST]);
    const html = await open(path);
    expect(html).toContain(ACTIVE.email);
    expect(html).not.toContain(INVITED.email);
    expect(html).not.toContain(NEWEST.email);
  });

  it('shows the latest invite when nobody has accepted, which is the one Resend replaces', async () => {
    await addAccounts([INVITED, NEWEST]);
    const html = await open(path);
    expect(html).toContain(NEWEST.email);
    expect(html).not.toContain(INVITED.email);
  });

  it('works with no account', async () => {
    expect(await open(path)).toContain('Admin Routes Test Employer');
  });
});

describe('a competency assessment', () => {
  const path = `/admin/assessments/competency/${SUBMISSION}`;
  const reviewer = (html: string) => /Reviewed By.*?<[^>]*value[^>]*>([^<]*)</s.exec(html)?.[1];

  it('names who reviewed it, or shows a dash', async () => {
    await addSubmission(ADMIN.id);
    expect(reviewer(await open(path))).toBe('robin.admin-routes');
    await db
      .update(assessmentSubmissions)
      .set({ submittedBy: null })
      .where(eq(assessmentSubmissions.id, SUBMISSION));
    expect(reviewer(await open(path))).toBe('—');
  });
});

describe('forms record the admin who submitted them', () => {
  const rubric = async () => ({
    phase: PHASE,
    answers: JSON.stringify(answerAll((await stitchedCompetencyQuestions(INTERN)).questions)),
  });
  const submitter = async (type: 'competency' | 'exit-employer-survey') => {
    const rows = await db
      .select({ by: assessmentSubmissions.submittedBy })
      .from(assessmentSubmissions)
      .where(and(eq(assessmentSubmissions.internId, INTERN), eq(assessmentSubmissions.type, type)));
    expect(rows).toHaveLength(1);
    return rows[0]!.by;
  };

  it('new competency assessment', async () => {
    const path = `/admin/assessments/competency/new?internId=${INTERN}`;
    expect((await visit(path, await rubric(), { cookie })).location).toContain('?saved=1');
    expect(await submitter('competency')).toBe(ADMIN.id);
  });

  it('edited competency assessment', async () => {
    await addSubmission(null);
    const path = `/admin/assessments/competency/edit/${SUBMISSION}`;
    expect((await visit(path, await rubric(), { cookie })).location).toContain('?saved=1');
    expect(await submitter('competency')).toBe(ADMIN.id);
  });

  it('exit survey', async () => {
    const { questions } = (await loadQuestionSet('exit-employer-survey'))!;
    const path = `/admin/assessments/exit-employer-survey?internId=${INTERN}`;
    const page = await visit(path, { answers: JSON.stringify(answerAll(questions)) }, { cookie });
    expect(page.location).toBe('/admin/assessments?submitted=exit-survey');
    expect(await submitter('exit-employer-survey')).toBe(ADMIN.id);
  });

  it('exit survey, sent at the same moment as another first one: the later one counts', async () => {
    const { questions } = (await loadQuestionSet('exit-employer-survey'))!;
    const path = `/admin/assessments/exit-employer-survey?internId=${INTERN}`;
    const answers = answerAll(questions, 'late');
    const page = await overlapping(
      (tx) =>
        tx
          .insert(assessmentSubmissions)
          .values({ internId: INTERN, type: 'exit-employer-survey', answers: { early: true } }),
      () => visit(path, { answers: JSON.stringify(answers) }, { cookie }),
    );
    expect(page.location).toBe('/admin/assessments?submitted=exit-survey');
    expect(await submitter('exit-employer-survey')).toBe(ADMIN.id); // and there is only one
    const [row] = await db
      .select()
      .from(assessmentSubmissions)
      .where(eq(assessmentSubmissions.internId, INTERN));
    expect(row!.answers).toEqual(answers);
  });
});
