// The app's error handling against REAL Postgres errors, raised through the app's
// own Drizzle clients. drizzle-orm wraps them in `DrizzleQueryError`, so hand-built
// error objects cannot prove any of this.
//
// Owns its employer, cohort, role and interns, and removes them afterwards.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';
import postgres from 'postgres';
import { eq } from 'drizzle-orm';
import * as schema from '../../db/schema';
import {
  insertAnonymousSubmission,
  AssessmentAlreadySubmittedError,
} from '~/lib/assessment-submissions.server';
import { createInternWithCode } from '~/lib/intern-code.server';
import { db } from '~/lib/db.server';
import { pgError } from '~/lib/pg-error';
import { safeError } from '~/lib/safe-error';
import { action as roleAction } from '../../app/routes/admin.settings.roles.$roleId._index';

// Only the session check is replaced; the action's database work is real.
vi.mock('~/lib/admin-guard.server', () => ({
  requireAdmin: async () => ({ headers: new Headers() }),
}));

const EMPLOYER = 'eeeeeeee-0000-4000-8000-000000000001';
const COHORT = 'eeeeeeee-0000-4000-8000-000000000002';
const ROLE = 'eeeeeeee-0000-4000-8000-000000000003';
const INTERN = 'eeeeeeee-0000-4000-8000-000000000004';
// No seed or other database test uses year 19, so these codes collide with nothing.
const START_DATE = '2019-01-12';
const TAKEN_CODE = 'IMP-19-9901';
const FREE_NUMBER = 9902;

let sql: ReturnType<typeof postgres>;

async function removeFixtures() {
  const ids = sql`SELECT id FROM public.interns WHERE cohort_id = ${COHORT}`;
  await sql`DELETE FROM public.assessment_submissions WHERE intern_id IN (${ids})`;
  await sql`DELETE FROM public.intern_entry_assessment WHERE intern_id IN (${ids})`;
  await sql`DELETE FROM public.interns WHERE cohort_id = ${COHORT}`;
  await sql`DELETE FROM public.cohorts WHERE id = ${COHORT}`;
  await sql`DELETE FROM public.roles WHERE id = ${ROLE}`;
  await sql`DELETE FROM public.employers WHERE id = ${EMPLOYER}`;
}

beforeAll(async () => {
  sql = postgres(process.env.DATABASE_URL!, { max: 2 });
  await removeFixtures(); // left over from an interrupted run
  await db.insert(schema.employers).values({ id: EMPLOYER, name: 'PG Error Test Employer' });
  await db.insert(schema.roles).values({ id: ROLE, employerId: EMPLOYER, label: 'PG Error Role' });
  await db.insert(schema.cohorts).values({
    id: COHORT,
    employerId: EMPLOYER,
    roleId: ROLE,
    name: 'PG Error Test Cohort',
    startDate: '2026-01-12',
    endDate: '2026-06-12',
  });
  await db
    .insert(schema.interns)
    .values({ id: INTERN, cohortId: COHORT, roleId: ROLE, internCode: TAKEN_CODE });
});

beforeEach(async () => {
  await sql`DELETE FROM public.assessment_submissions WHERE intern_id = ${INTERN}`;
});

afterAll(async () => {
  await removeFixtures();
  await sql.end();
});

const submit = () =>
  insertAnonymousSubmission({ internId: INTERN, type: 'personal-goals', answers: {} });

async function storedSubmissions(): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM public.assessment_submissions WHERE intern_id = ${INTERN}`;
  return row!.n;
}

describe('real Postgres errors reach the app handlers', () => {
  it('a second one-shot submission throws AssessmentAlreadySubmittedError', async () => {
    await submit();
    await expect(submit()).rejects.toBeInstanceOf(AssessmentAlreadySubmittedError);
  });

  it.each([
    ['a duplicate', TAKEN_CODE, COHORT, '23505', 'interns_intern_code_unique'],
    ['a missing cohort', 'IMP-19-9903', INTERN, '23503', 'interns_cohort_id'],
    ['a malformed value', 'IMP-19-9903', 'not-a-uuid', '22P02', 'insert into "interns"'],
  ])('%s is logged without what was being saved', async (_name, internCode, cohortId, ...kept) => {
    const err: unknown = await db
      .insert(schema.interns)
      .values({ cohortId, roleId: ROLE, internCode })
      .catch((e: unknown) => e);
    const log = (value: unknown) => inspect(value, { depth: 10, showHidden: true });
    for (const value of [internCode, cohortId]) {
      expect(log(err)).toContain(value);
      expect(log(safeError(err))).not.toContain(value);
    }
    for (const text of [...kept, 'pg-errors.test.ts']) expect(log(safeError(err))).toContain(text);
  });

  it('two simultaneous one-shot submissions store exactly one row', async () => {
    // A SHARE lock lets both duplicate pre-checks read but holds both inserts, so
    // the unique index, not the pre-check, is what refuses the second one.
    let pending!: Promise<PromiseSettledResult<string>[]>;
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE public.assessment_submissions IN SHARE MODE`;
      pending = Promise.allSettled([submit(), submit()]);
      await vi.waitFor(
        async () => {
          const [row] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE NOT granted AND relation = 'public.assessment_submissions'::regclass`;
          expect(row!.n).toBe(2);
        },
        { timeout: 5000 },
      );
    });

    const results = await pending;
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(AssessmentAlreadySubmittedError);
    expect(await storedSubmissions()).toBe(1);
  });

  it('an Intern ID collision is redrawn, not thrown', async () => {
    const draws = [9901, FREE_NUMBER];
    const created = await createInternWithCode(
      {
        cohortId: COHORT,
        roleId: null,
        startDate: START_DATE,
        endDate: null,
        entryNotes: null,
        participationFactorIds: [],
      },
      { draw: () => draws.shift()! },
    );
    expect(created.internCode).toBe('IMP-19-9902');
    expect(draws).toEqual([]);
  });

  it('deleting a role in use is read by pgError and refused by the admin route with its message', async () => {
    const err = await db
      .delete(schema.roles)
      .where(eq(schema.roles.id, ROLE))
      .then(
        () => null,
        (e: unknown) => e,
      );
    // ON DELETE RESTRICT is 23001 on Postgres 18 and 23503 before it.
    expect(['23001', '23503']).toContain(pgError(err)?.code);

    // And the admin route turns it into its own message rather than a 500.
    const body = new URLSearchParams({ _intent: 'delete' });
    const result = await roleAction({
      request: new Request(`http://localhost/admin/settings/roles/${ROLE}`, {
        method: 'POST',
        body,
      }),
      params: { roleId: ROLE },
      context: {},
    } as never);
    expect(result).toMatchObject({
      init: { status: 400 },
      data: { deleteError: expect.stringContaining("can't be deleted") },
    });
  });
});
