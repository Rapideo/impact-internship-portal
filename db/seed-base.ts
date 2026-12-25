import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { inArray, sql } from 'drizzle-orm';
import { pgError } from '../app/lib/pg-error';
import { assertTarget, SEED_TARGETS } from './environments';
import * as schema from './schema';
import { SEED_EMPLOYERS } from './seed-data/employers';
import { SEED_ROLES } from './seed-data/roles';
import { SEED_COHORTS } from './seed-data/cohorts';
import { SEED_PHASES } from './seed-data/phases';
import { SEED_PARTICIPATION_FACTORS } from './seed-data/participation-factors';
import { SEED_INTERNS } from './seed-data/interns';
import { SEED_QUESTION_SETS } from './seed-data/question-sets';
import { SEED_PROGRAM_INFO } from './seed-data/program-info';
import { planProfileRestore, type ProfileRow } from './profile-restore-plan';

const EMPLOYER1_ID = '11111111-1111-1111-1111-111111111101';

type Tx = Parameters<Parameters<NodePgDatabase<typeof schema>['transaction']>[0]>[0];

const LOCK_TIMEOUT = '55P03';

/** The accounts developers and the browser tests sign in with, once `admin:create` made them. */
const DEVELOPMENT_ACCOUNTS: Record<string, Omit<ProfileRow, 'userId'>> = {
  'admin@example.com': { role: 'admin', employerId: null },
  'employer1@example.com': { role: 'employer', employerId: EMPLOYER1_ID },
};

/**
 * Wipe every table except the login ones and fill them with the small base dataset.
 * Every existing account can still sign in afterwards, or nothing is changed.
 */
export async function seedDatabase(databaseUrl: string | undefined): Promise<void> {
  assertTarget(databaseUrl, SEED_TARGETS);
  // Not `postgres`: when the connection drops, its rollback ends the whole process.
  const client = new pg.Client({ connectionString: databaseUrl });
  client.on('error', () => {}); // the query that needed the connection reports it
  let failure: unknown;

  try {
    await client.connect();
    await drizzle(client, { schema }).transaction((tx) =>
      seed(tx).catch((err: unknown) => {
        failure = err;
        throw err;
      }),
    );
    console.log('Seed complete.');
  } catch (err) {
    // If the rollback fails too, its error would hide what went wrong first.
    const cause = failure ?? err;
    if (pgError(cause)?.code !== LOCK_TIMEOUT) throw cause;
    throw new Error(
      'Another connection has been using the accounts for 10 seconds, so nothing was seeded. ' +
        'Stop whatever else is using this database and try again.',
      { cause },
    );
  } finally {
    await client.end();
  }
}

async function seed(db: Tx): Promise<void> {
  // Held until the end, so an account added meanwhile waits instead of being wiped.
  await db.execute(sql`SET LOCAL lock_timeout = '10s'`);
  await db.execute(sql`LOCK TABLE public.employers, public.profiles IN ACCESS EXCLUSIVE MODE`);
  const existingProfiles = await db
    .select({
      userId: schema.profiles.userId,
      role: schema.profiles.role,
      employerId: schema.profiles.employerId,
      // As text, because a Date would drop the microseconds.
      createdAt: sql<string>`${schema.profiles.createdAt}::text`,
    })
    .from(schema.profiles);
  // A profile cannot exist without its employer, so these survive too.
  const employersWithAccounts = await db
    .select()
    .from(schema.employers)
    .where(
      inArray(
        schema.employers.id,
        db.select({ id: schema.profiles.employerId }).from(schema.profiles),
      ),
    );

  console.log('Truncating existing data...');
  // Order matters: children first via CASCADE handles dependents, but explicit list
  // here is intentional so the failure mode (FK violation) is obvious if order drifts.
  await db.execute(sql`
    TRUNCATE TABLE
      public.assessment_submissions,
      public.questions,
      public.question_sets,
      public.intern_employment_outcomes,
      public.intern_participation_factors,
      public.intern_entry_assessment,
      public.interns,
      public.cohort_phases,
      public.cohorts,
      public.roles,
      public.employers,
      public.participation_factors,
      public.phases,
      public.program_info
    RESTART IDENTITY CASCADE;
  `);

  console.log('Seeding program_info...');
  await db.insert(schema.programInfo).values({
    id: 1,
    programName: SEED_PROGRAM_INFO.programName,
    organizationName: SEED_PROGRAM_INFO.organizationName,
    contactEmail: SEED_PROGRAM_INFO.contactEmail,
    phone: SEED_PROGRAM_INFO.phone,
    defaultCohortLengthWeeks: SEED_PROGRAM_INFO.defaultCohortLengthWeeks,
    fiscalYearStartMonth: SEED_PROGRAM_INFO.fiscalYearStartMonth,
  });

  console.log('Seeding phases...');
  const insertedPhases = await db
    .insert(schema.phases)
    .values(SEED_PHASES.map((p) => ({ label: p.label, sortOrder: p.sortOrder })))
    .returning();
  const phaseByLabel = new Map(insertedPhases.map((p) => [p.label, p]));

  console.log('Seeding participation factors...');
  const insertedParticipationFactors = await db
    .insert(schema.participationFactors)
    .values(
      SEED_PARTICIPATION_FACTORS.map((p) => ({
        label: p.label,
        description: p.description,
        code: p.code,
        sortOrder: p.sortOrder,
      })),
    )
    .returning();
  const participationFactorByLabel = new Map(insertedParticipationFactors.map((p) => [p.label, p]));

  console.log('Seeding employers...');
  await db.insert(schema.employers).values(
    SEED_EMPLOYERS.map((e) => ({
      id: e.id,
      name: e.name,
      contactName: e.contactName,
      contactEmail: e.contactEmail,
      phone: e.phone,
      notes: e.notes,
    })),
  );

  if (employersWithAccounts.length > 0) {
    await db.insert(schema.employers).values(employersWithAccounts).onConflictDoNothing();
  }

  console.log('Seeding roles...');
  await db.insert(schema.roles).values(
    SEED_ROLES.map((r) => ({
      id: r.id,
      employerId: r.employerId,
      label: r.label,
      description: r.description,
    })),
  );

  console.log('Seeding cohorts...');
  await db.insert(schema.cohorts).values(
    SEED_COHORTS.map((c) => ({
      id: c.id,
      employerId: c.employerId,
      roleId: c.roleId,
      name: c.name,
      startDate: c.startDate,
      endDate: c.endDate,
      description: c.description,
    })),
  );

  console.log('Linking cohort_phases...');
  const cohortPhaseRows: { cohortId: string; phaseId: string; sortOrder: number }[] = [];
  for (const c of SEED_COHORTS) {
    c.phaseLabels.forEach((label, idx) => {
      const phase = phaseByLabel.get(label);
      if (!phase) {
        throw new Error(`Unknown phase label "${label}" for cohort ${c.name}`);
      }
      cohortPhaseRows.push({
        cohortId: c.id,
        phaseId: phase.id,
        sortOrder: idx + 1,
      });
    });
  }
  await db.insert(schema.cohortPhases).values(cohortPhaseRows);

  console.log('Seeding interns + entry assessment + participation factors + outcomes...');
  await db.insert(schema.interns).values(
    SEED_INTERNS.map((i) => ({
      id: i.id,
      cohortId: i.cohortId,
      roleId: i.roleId,
      internCode: i.internCode,
      startDate: i.startDate,
      endDate: i.endDate,
    })),
  );

  await db.insert(schema.internEntryAssessment).values(
    SEED_INTERNS.map((i) => ({
      internId: i.id,
      notes: i.entryNotes,
      completedAt: new Date(),
    })),
  );

  const entryParticipationFactorRows: { internId: string; participationFactorId: string }[] = [];
  for (const i of SEED_INTERNS) {
    for (const label of i.entryParticipationFactorLabels) {
      const participationFactor = participationFactorByLabel.get(label);
      if (!participationFactor) {
        throw new Error(`Unknown participation factor label "${label}" for intern ${i.internCode}`);
      }
      entryParticipationFactorRows.push({
        internId: i.id,
        participationFactorId: participationFactor.id,
      });
    }
  }
  await db.insert(schema.internParticipationFactors).values(entryParticipationFactorRows);

  await db.insert(schema.internEmploymentOutcomes).values(
    SEED_INTERNS.map((i) => ({
      internId: i.id,
      employed90Day: i.employed90Day,
      employed90Notes: i.employed90Notes,
      employed180Day: i.employed180Day,
      employed180Notes: i.employed180Notes,
    })),
  );

  // Build slug → UUID map so question-set fixtures can bind to a cohort
  // via stable slug (e.g. 'northside-cna-2026') rather than hard-coding
  // the cohort UUID inside the question-set seed file.
  const slugToCohortUuid = new Map<string, string>();
  for (const c of SEED_COHORTS) {
    if (c.slug) slugToCohortUuid.set(c.slug, c.id);
  }

  console.log('Seeding question_sets + questions...');
  for (const qset of SEED_QUESTION_SETS) {
    let cohortId: string | null = qset.cohortId;
    const internId: string | null = qset.internId;
    if (qset.kind === 'competency-cohort') {
      if (!qset.cohortId) {
        console.warn(`Skipping ${qset.id}: competency-cohort set has no cohort slug`);
        continue;
      }
      cohortId = slugToCohortUuid.get(qset.cohortId) ?? null;
      if (!cohortId) {
        console.warn(`Skipping ${qset.id}: cohort slug '${qset.cohortId}' has no UUID mapping`);
        continue;
      }
    }
    if (qset.kind === 'competency-intern') {
      console.warn(
        `Skipping intern-tier seed ${qset.id}: dev seed does not author per-intern tiers`,
      );
      continue;
    }
    const effectiveSetId =
      qset.kind === 'competency-cohort' && cohortId ? `competency-cohort-${cohortId}` : qset.id;
    await db.insert(schema.questionSets).values({
      id: effectiveSetId,
      kind: qset.kind,
      name: qset.name,
      cohortId,
      internId,
      minRequired: qset.minRequired,
      allowMultiple: qset.allowMultiple,
    });
    if (qset.questions.length > 0) {
      await db.insert(schema.questions).values(
        qset.questions.map((q) => ({
          id: q.id,
          questionSetId: effectiveSetId,
          type: q.type,
          label: q.label,
          helperText: q.helperText,
          required: q.required,
          sortOrder: q.sortOrder,
          config: q.config,
        })),
      );
    }
  }

  const developmentUsers = await db
    .update(schema.authUsers)
    .set({ emailVerified: true }) // or it could not sign in
    .where(inArray(schema.authUsers.email, Object.keys(DEVELOPMENT_ACCOUNTS)))
    .returning({ userId: schema.authUsers.id, email: schema.authUsers.email });
  if (developmentUsers.length === 0) {
    console.log(
      `No development accounts yet. Run admin:create for ${Object.keys(DEVELOPMENT_ACCOUNTS).join(' and ')}, then seed again.`,
    );
  }
  const profiles = planProfileRestore(
    existingProfiles,
    developmentUsers.map(({ userId, email }) => ({ userId, ...DEVELOPMENT_ACCOUNTS[email]! })),
  );
  if (profiles.length > 0) {
    await db.insert(schema.profiles).values(
      profiles.map(({ createdAt, ...profile }) => ({
        ...profile,
        createdAt: createdAt ? sql`${createdAt}::timestamptz` : undefined,
      })),
    );
  }
  console.log(`Restored the profiles of ${profiles.length} account(s).`);
}
