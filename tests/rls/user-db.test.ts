// `withUserDb` against the real policies: one employer must never be able to write
// another's data, and nothing may stay behind on a pooled connection.
//
// Owns two employers, each with a cohort, role and intern, and removes them afterwards.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../../db/schema';
import { db, type DB, type Tx } from '~/lib/db.server';
import { pgError } from '~/lib/pg-error';
import {
  NothingWrittenError,
  requireWritten,
  withUserDb,
  withUserDbOn,
  writeFailure,
} from '~/lib/user-db.server';

const { employers, roles, cohorts, interns, assessmentSubmissions } = schema;

const A = {
  userId: 'abababab-0000-4000-8000-00000000000a',
  employer: 'abababab-0000-4000-8000-0000000000a1',
  role: 'abababab-0000-4000-8000-0000000000a2',
  cohort: 'abababab-0000-4000-8000-0000000000a3',
  intern: 'abababab-0000-4000-8000-0000000000a4',
  internCode: 'IMP-19-9903',
  name: 'User DB Test Employer A',
};
const B = {
  userId: 'abababab-0000-4000-8000-00000000000b',
  employer: 'abababab-0000-4000-8000-0000000000b1',
  role: 'abababab-0000-4000-8000-0000000000b2',
  cohort: 'abababab-0000-4000-8000-0000000000b3',
  intern: 'abababab-0000-4000-8000-0000000000b4',
  internCode: 'IMP-19-9904',
  name: 'User DB Test Employer B',
};
const BOTH = [A, B];

const authFor = (who: typeof A) => ({
  userId: who.userId,
  role: 'employer' as const,
  employerId: who.employer,
});
const asA = <T>(fn: (tx: Tx) => Promise<T>) => withUserDb(authFor(A), fn);

async function removeFixtures() {
  const internIds = BOTH.map((e) => e.intern);
  await db.delete(assessmentSubmissions).where(inArray(assessmentSubmissions.internId, internIds));
  await db.delete(interns).where(inArray(interns.id, internIds));
  // Cohorts and roles cascade.
  await db.delete(employers).where(
    inArray(
      employers.id,
      BOTH.map((e) => e.employer),
    ),
  );
}

// Rebuilt for every test, so one that breaks the boundary cannot affect the next.
beforeEach(async () => {
  await removeFixtures();
  for (const e of BOTH) {
    await db.insert(employers).values({ id: e.employer, name: e.name });
    // No cohort or intern uses the role: a foreign key must not be what stops a delete.
    await db.insert(roles).values({ id: e.role, employerId: e.employer, label: e.name });
    await db.insert(cohorts).values({ id: e.cohort, employerId: e.employer, name: e.name });
    await db.insert(interns).values({ id: e.intern, cohortId: e.cohort, internCode: e.internCode });
  }
});

afterAll(removeFixtures);

/** The SQLSTATE a call fails with, or 'no error'. */
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => 'no error',
    (e: unknown) => pgError(e)?.code ?? e,
  );

const submissionsFor = (internId: string) =>
  db.select().from(assessmentSubmissions).where(eq(assessmentSubmissions.internId, internId));

describe('withUserDb: employer writes', () => {
  it("inserts a competency submission for A's own intern", async () => {
    const written = await asA(async (tx) =>
      requireWritten(
        await tx
          .insert(assessmentSubmissions)
          .values({ internId: A.intern, type: 'competency', phase: 'Phase 1', answers: {} })
          .returning(),
      ),
    );
    expect(await submissionsFor(A.intern)).toEqual([written]);
  });

  it("rejects a submission for B's intern with 42501", async () => {
    const insert = asA((tx) =>
      tx
        .insert(assessmentSubmissions)
        .values({ internId: B.intern, type: 'competency', phase: 'Phase 1', answers: {} }),
    );
    expect(await codeOf(insert)).toBe('42501');
    expect(await submissionsFor(B.intern)).toEqual([]);
  });

  it('rejects a self-assessment type with 42501', async () => {
    const insert = asA((tx) =>
      tx
        .insert(assessmentSubmissions)
        .values({ internId: A.intern, type: 'personal-goals', answers: {} }),
    );
    expect(await codeOf(insert)).toBe('42501');
    expect(await submissionsFor(A.intern)).toEqual([]);
  });

  it("updating B's employer row throws NothingWrittenError", async () => {
    const setNotes = (id: string) =>
      asA(async (tx) =>
        requireWritten(
          await tx
            .update(employers)
            .set({ notes: 'written by A' })
            .where(eq(employers.id, id))
            .returning(),
        ),
      );
    // The same statement works on A's own row, so only the policy stops it on B's.
    expect(await setNotes(A.employer)).toMatchObject({ id: A.employer, notes: 'written by A' });
    await expect(setNotes(B.employer)).rejects.toBeInstanceOf(NothingWrittenError);

    const [b] = await db.select().from(employers).where(eq(employers.id, B.employer));
    expect(b?.notes).toBeNull();
  });

  it("cannot move A's role to B, or delete B's role", async () => {
    const move = asA((tx) =>
      tx.update(roles).set({ employerId: B.employer }).where(eq(roles.id, A.role)),
    );
    expect(await codeOf(move)).toBe('42501');

    const remove = asA(async (tx) =>
      requireWritten(await tx.delete(roles).where(eq(roles.id, B.role)).returning()),
    );
    await expect(remove).rejects.toBeInstanceOf(NothingWrittenError);

    const left = await db
      .select({ id: roles.id, employerId: roles.employerId })
      .from(roles)
      .where(inArray(roles.id, [A.role, B.role]))
      .orderBy(roles.id);
    expect(left).toEqual([
      { id: A.role, employerId: A.employer },
      { id: B.role, employerId: B.employer },
    ]);
  });
});

describe('withUserDb: an employer login with no employer', () => {
  it('sees no employer data and cannot write any', async () => {
    const asNobody = <T>(fn: (tx: Tx) => Promise<T>) =>
      withUserDb({ userId: A.userId, role: 'employer', employerId: null }, fn);
    // One statement at a time, so nothing overlaps on the connection.
    const seen = await asNobody(async (tx) => [
      ...(await tx.select({ id: employers.id }).from(employers)),
      ...(await tx.select({ id: roles.id }).from(roles)),
      ...(await tx.select({ id: cohorts.id }).from(cohorts)),
      ...(await tx.select({ id: interns.id }).from(interns)),
      ...(await tx.select({ id: assessmentSubmissions.id }).from(assessmentSubmissions)),
    ]);
    expect(seen).toEqual([]);

    const insert = asNobody((tx) =>
      tx.insert(roles).values({ employerId: A.employer, label: 'written by nobody' }),
    );
    expect(await codeOf(insert)).toBe('42501');
    const update = asNobody(async (tx) =>
      requireWritten(await tx.update(employers).set({ notes: 'written by nobody' }).returning()),
    );
    await expect(update).rejects.toBeInstanceOf(NothingWrittenError);
  });
});

describe('withUserDb: an error caught inside fn', () => {
  it('rejects, because Postgres has already discarded the writes', async () => {
    const call = asA(async (tx) => {
      requireWritten(
        await tx
          .update(employers)
          .set({ notes: 'looks saved' })
          .where(eq(employers.id, A.employer))
          .returning(),
      );
      await tx.execute(sql`SELECT 1 / 0`).catch(() => {});
      return 'saved';
    });
    expect(await codeOf(call)).toBe('25P02');
    const [a] = await db.select().from(employers).where(eq(employers.id, A.employer));
    expect(a?.notes).toBeNull();
  });
});

describe('writeFailure', () => {
  // Postgres uses 42501 for all three. Only the first is about the row.
  it.each([
    [
      'a row the policies refuse',
      false,
      (tx: Tx) => tx.insert(roles).values({ employerId: B.employer, label: 'made up' }),
    ],
    ['a missing grant', true, (tx: Tx) => tx.execute(sql`SELECT * FROM auth.users`)],
    [
      'a role switch that is not allowed',
      true,
      (tx: Tx) => tx.execute(sql`SET LOCAL SESSION AUTHORIZATION postgres`),
    ],
  ])('%s: same reply, logged: %s', async (_, isLogged, query) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const err = await asA(async (tx) => void (await query(tx))).catch((e: unknown) => e);
      expect(pgError(err)?.code).toBe('42501');
      expect(writeFailure('a made-up step', err)).toEqual({
        status: 403,
        message:
          'Nothing was changed. This record may have been removed, or you may not have access to it.',
      });
      expect(log.mock.calls).toEqual(isLogged ? [['[db] a made-up step failed (42501)']] : []);
    } finally {
      log.mockRestore();
    }
  });
});

/** Who the connection is acting as right now. */
async function identity(on: Pick<Tx, 'execute'>) {
  const { rows } = await on.execute<{ pid: number; user: string; claims: string }>(sql`
    SELECT pg_backend_pid() AS pid, current_user AS user,
           coalesce(current_setting('request.jwt.claims', true), '') AS claims`);
  return rows[0]!;
}

describe('withUserDb: one pooled connection', () => {
  // One connection, so every call and every check afterwards uses the same one.
  let pool: pg.Pool;
  let single: DB;

  beforeAll(() => {
    pool = new pg.Pool({
      connectionString: process.env.DATABASE_POOL_URL,
      max: 1,
      connectionTimeoutMillis: 5000,
    });
    single = drizzle(pool, { schema });
  });
  afterAll(() => pool.end());

  it('leaves no claims or role behind on the pooled connection', async () => {
    const before = await identity(single);
    const during = await withUserDbOn(single, authFor(A), identity);
    expect(during).toMatchObject({ pid: before.pid, user: 'authenticated' });
    expect(JSON.parse(during.claims)).toEqual({
      sub: A.userId,
      role: 'authenticated',
      user_role: 'employer',
      employer_id: A.employer,
    });

    expect(before.user).not.toBe('authenticated');
    expect(await identity(single)).toEqual({ pid: before.pid, user: before.user, claims: '' });
  });

  it('restores the connection after fn throws', async () => {
    const before = await identity(single);
    const failure = new Error('stop');
    const call = withUserDbOn(single, authFor(A), async (tx) => {
      requireWritten(
        await tx
          .update(employers)
          .set({ notes: 'must be rolled back' })
          .where(eq(employers.id, A.employer))
          .returning(),
      );
      throw failure;
    });
    await expect(call).rejects.toBe(failure);

    expect(await identity(single)).toEqual({ pid: before.pid, user: before.user, claims: '' });
    const [a] = await db.select().from(employers).where(eq(employers.id, A.employer));
    expect(a?.notes).toBeNull();
  });
});

describe('withUserDb: concurrent requests', () => {
  it('keeps 20 concurrent A and B calls separate', async () => {
    const callers = Array.from({ length: 20 }, (_, i) => BOTH[i % 2]!);
    const seen = await Promise.all(
      callers.map((who) =>
        withUserDb(authFor(who), async (tx) => {
          // Hold the connection a moment, so the calls really overlap on the pool.
          await tx.execute(sql`SELECT pg_sleep(0.02)`);
          const { rows } = await tx.execute<{ uid: string; employer: string }>(
            sql`SELECT auth.uid() AS uid, auth.jwt() ->> 'employer_id' AS employer`,
          );
          const visible = await tx.select({ id: employers.id }).from(employers);
          return { ...rows[0]!, visible: visible.map((e) => e.id) };
        }),
      ),
    );
    expect(seen).toEqual(
      callers.map((who) => ({ uid: who.userId, employer: who.employer, visible: [who.employer] })),
    );
  });
});
