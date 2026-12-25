// Every employer form, posted as a browser would with a real session, against the real
// policies. Two employers: A signs in, and B's data must never change or be admitted to exist.
//
// Owns the users, employers and phase below, and everything belonging to those employers.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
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
  roles,
} from '../../db/schema';
import { db } from '~/lib/db.server';

vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
vi.stubEnv('APP_URL', 'http://localhost:5173');

import { loadQuestionSet, stitchedCompetencyQuestions } from '~/lib/question-engine.server';
import { answerAll } from './answers';
import { alertIn, cookieFrom, visit, type Page } from './app-handler';
import { overlapping } from './overlapping';

const PASSWORD = 'Made-Up-Passw0rd';
const id = (suffix: string) => `adadadad-0000-4000-8000-0000000000${suffix}`;
const PHASE = id('f1');
const ADMIN = { user: id('c1'), email: 'employer-routes-admin@example.com' };

const fixture = (letter: 'a' | 'b', internCode: string) => ({
  internCode,
  user: id(`${letter}0`),
  email: `employer-routes-${letter}@example.com`,
  employer: id(`${letter}1`),
  name: `Employer Routes Test ${letter.toUpperCase()}`,
  role: id(`${letter}2`),
  roleInUse: id(`${letter}3`),
  cohort: id(`${letter}4`),
  intern: id(`${letter}5`),
  competency: id(`${letter}6`),
  survey: id(`${letter}7`),
});
const A = fixture('a', 'IMP-19-9905');
const B = fixture('b', 'IMP-19-9906');
const BOTH = [A, B];
const EMPLOYERS = BOTH.map((e) => e.employer);
const INTERNS = BOTH.map((e) => e.intern);
const USERS = [ADMIN.user, A.user, B.user];
const NOBODYS = id('99');

const REFUSED =
  'Nothing was changed. This record may have been removed, or you may not have access to it.';
const FAILED =
  'Something went wrong, so this may not have been saved. Reload the page to check, then try again.';
const IN_USE =
  "This role can't be deleted because it's currently assigned to one or more cohorts or interns. " +
  'Reassign or remove them first, then try again.';

async function removeFixtures() {
  await db.delete(assessmentSubmissions).where(inArray(assessmentSubmissions.internId, INTERNS));
  await db.delete(interns).where(inArray(interns.id, INTERNS));
  await db.delete(cohorts).where(inArray(cohorts.employerId, EMPLOYERS));
  await db.delete(authUsers).where(inArray(authUsers.id, USERS));
  await db.delete(employers).where(inArray(employers.id, EMPLOYERS));
  await db.delete(phases).where(eq(phases.id, PHASE));
  await db.delete(loginAttempts);
}

let password: string;
async function addLogin(user: string, email: string, employerId: string | null) {
  await db.insert(authUsers).values({ id: user, email, emailVerified: true });
  await db
    .insert(profiles)
    .values({ userId: user, role: employerId ? 'employer' : 'admin', employerId });
  await db
    .insert(authAccounts)
    .values({ userId: user, accountId: user, providerId: 'credential', password });
}
const signInAs = async (email: string) =>
  cookieFrom(await visit('/login', { email, password: PASSWORD }));

let cookie: string;
beforeEach(async () => {
  await removeFixtures();
  password ??= await bcrypt.hash(PASSWORD, 4);
  await db.insert(phases).values({ id: PHASE, label: 'Employer Routes Test', sortOrder: 99 });
  for (const e of BOTH) {
    await db.insert(employers).values({ id: e.employer, name: e.name });
    await db.insert(roles).values([
      { id: e.role, employerId: e.employer, label: 'Unused' },
      { id: e.roleInUse, employerId: e.employer, label: 'In use' },
    ]);
    await db
      .insert(cohorts)
      .values({ id: e.cohort, employerId: e.employer, roleId: e.roleInUse, name: e.name });
    await db.insert(cohortPhases).values({ cohortId: e.cohort, phaseId: PHASE, sortOrder: 1 });
    await db.insert(interns).values({ id: e.intern, cohortId: e.cohort, internCode: e.internCode });
    await db.insert(assessmentSubmissions).values({
      id: e.competency,
      internId: e.intern,
      type: 'competency',
      phase: 'before',
      answers: {},
    });
    await addLogin(e.user, e.email, e.employer);
  }
  cookie = await signInAs(A.email);
});
afterEach(() => vi.restoreAllMocks());
afterAll(removeFixtures);

const post = (path: string, form: Record<string, string>, as = cookie) =>
  visit(path, form, { cookie: as });

/** The address the browser posts to once the app is running. The reply is the action's alone. */
const dataPath = (path: string) => path.replace(/(?=\?|$)/, '.data');

const rubric = async (text?: string) => ({
  phase: PHASE,
  answers: JSON.stringify(answerAll((await stitchedCompetencyQuestions(A.intern)).questions, text)),
});
const survey = async (text?: string) => ({
  answers: JSON.stringify(
    answerAll((await loadQuestionSet('exit-employer-survey'))!.questions, text),
  ),
});

/** Each write, aimed at one employer's records. `text` ends up in a stored text column. */
const WRITES: {
  name: string;
  path: (e: typeof A) => string;
  form: (text?: string) => Promise<Record<string, string>>;
}[] = [
  {
    name: 'new competency assessment',
    path: (e) => `/employer/competency/new?internId=${e.intern}`,
    form: rubric,
  },
  {
    name: 'edited competency assessment',
    path: (e) => `/employer/competency/edit?id=${e.competency}`,
    form: rubric,
  },
  {
    name: 'exit survey',
    path: (e) => `/employer/exit-survey?internId=${e.intern}`,
    form: survey,
  },
  {
    name: 'profile',
    path: () => '/employer/profile',
    form: async (notes = 'new notes') => ({ contactName: 'Made Up', notes }),
  },
  {
    name: 'new role',
    path: () => '/employer/roles/new',
    form: async (label = 'New role') => ({ label, description: '' }),
  },
  {
    name: 'edited role',
    path: (e) => `/employer/roles/${e.role}`,
    form: async (label = 'Renamed') => ({ label, description: '' }),
  },
  {
    name: 'deleted role',
    path: (e) => `/employer/roles/${e.role}`,
    form: async () => ({ intent: 'delete' }),
  },
];
const write = (name: string) => WRITES.find((w) => w.name === name)!;

/** Everything the forms can change, for both employers. */
const snapshot = async () => ({
  employers: await db
    .select()
    .from(employers)
    .where(inArray(employers.id, EMPLOYERS))
    .orderBy(employers.id),
  roles: await db
    .select()
    .from(roles)
    .where(inArray(roles.employerId, EMPLOYERS))
    .orderBy(roles.id),
  submissions: await db
    .select()
    .from(assessmentSubmissions)
    .where(inArray(assessmentSubmissions.internId, INTERNS))
    .orderBy(assessmentSubmissions.id),
});
/** The part of a snapshot that is B's. */
const ofB = (s: Awaited<ReturnType<typeof snapshot>>) => ({
  employers: s.employers.filter((e) => e.id === B.employer),
  roles: s.roles.filter((r) => r.employerId === B.employer),
  submissions: s.submissions.filter((x) => x.internId === B.intern),
});

describe("saving A's own data", () => {
  let before: Awaited<ReturnType<typeof snapshot>>;
  beforeEach(async () => {
    before = await snapshot();
  });
  afterEach(async () => expect(ofB(await snapshot())).toEqual(ofB(before)));

  const submissionsOf = async (type: 'competency' | 'exit-employer-survey') =>
    (await snapshot()).submissions.filter((s) => s.internId === A.intern && s.type === type);
  const saved = (page: Page, location: string) =>
    expect([page.status, page.location]).toEqual([302, location]);

  it('adds a competency assessment in the name of the person signed in', async () => {
    const form = await rubric();
    const page = await post(write('new competency assessment').path(A), form);
    saved(page, `/employer/interns/${A.intern}?submitted=competency`);
    const added = (await submissionsOf('competency')).filter((s) => s.id !== A.competency);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ phase: PHASE, submittedBy: A.user });
    expect(added[0]!.answers).toEqual(JSON.parse(form.answers));
  });

  it('edits a competency assessment in place', async () => {
    const form = await rubric();
    const page = await post(write('edited competency assessment').path(A), form);
    saved(page, `/employer/interns/${A.intern}?submitted=competency`);
    const rows = await submissionsOf('competency');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: A.competency, phase: PHASE, submittedBy: A.user });
    expect(rows[0]!.answers).toEqual(JSON.parse(form.answers));
  });

  it('adds the exit survey once, then edits that one', async () => {
    const { path } = write('exit survey');
    for (const text of ['first', 'second']) {
      const form = await survey(text);
      saved(await post(path(A), form), `/employer/interns/${A.intern}?submitted=exit-survey`);
      const rows = await submissionsOf('exit-employer-survey');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ phase: null, submittedBy: A.user });
      expect(rows[0]!.answers).toEqual(JSON.parse(form.answers));
    }
  });

  it('two first exit surveys sent at once become one, and the later one counts', async () => {
    const { path } = write('exit survey');
    const [early, late] = [await survey('early'), await survey('late')];
    const row = { internId: A.intern, type: 'exit-employer-survey' as const };
    const reply = await overlapping(
      (tx) =>
        tx.insert(assessmentSubmissions).values({ ...row, answers: JSON.parse(early.answers) }),
      () => post(path(A), late),
    );
    saved(reply, `/employer/interns/${A.intern}?submitted=exit-survey`);
    const rows = await submissionsOf('exit-employer-survey');
    expect(rows).toMatchObject([{ submittedBy: A.user, answers: JSON.parse(late.answers) }]);
  });

  it('several exit surveys sent at once leave one, with no error page', async () => {
    const { path } = write('exit survey');
    const forms = await Promise.all(['one', 'two', 'three'].map(survey));
    for (const page of await Promise.all(forms.map((form) => post(path(A), form)))) {
      saved(page, `/employer/interns/${A.intern}?submitted=exit-survey`);
    }
    const rows = await submissionsOf('exit-employer-survey');
    expect(rows).toHaveLength(1);
    expect(forms.map((form) => JSON.parse(form.answers))).toContainEqual(rows[0]!.answers);
  });

  it('links each submission on the intern record to a page that opens', async () => {
    const { path } = write('exit survey');
    await post(path(A), await survey());
    const { html } = await visit(`/employer/interns/${A.intern}`, undefined, { cookie });
    const links = [...html.matchAll(/<tr>.*?href="([^"]+)".*?<\/tr>/gs)].map((m) => m[1]!);
    expect(links).toHaveLength(2); // the competency assessment and the survey
    for (const link of links) {
      expect((await visit(link, undefined, { cookie })).status, link).toBe(200);
    }
  });

  it('lists how many cohorts use each role', async () => {
    const { html } = await visit('/employer/roles', undefined, { cookie });
    const rows = [...html.matchAll(/<tr[^>]*>.*?<\/tr>/gs)].map(([row]) => row);
    expect(rows.find((row) => row.includes('In use'))).toContain('>01<');
    expect(rows.find((row) => row.includes('Unused'))).toContain('>00<');
  });

  it('saves the profile, but never its name or id', async () => {
    const page = await post('/employer/profile', {
      contactName: 'Made Up',
      contactEmail: 'contact@example.com',
      phone: '3175550100',
      notes: '',
      name: 'Renamed',
      id: B.employer,
      employerId: B.employer,
    });
    expect(page.status).toBe(200);
    expect(alertIn(page)).toBeUndefined();
    expect((await snapshot()).employers.find((e) => e.id === A.employer)).toMatchObject({
      name: A.name,
      contactName: 'Made Up',
      contactEmail: 'contact@example.com',
      phone: '3175550100',
      notes: null,
    });
  });

  it('adds a role to A, whatever employer the form names', async () => {
    const form = { label: 'New role', description: 'Made up', employerId: B.employer };
    saved(await post('/employer/roles/new', form), '/employer/roles?created=1');
    const added = (await snapshot()).roles.filter((r) => r.label === 'New role');
    expect(added).toMatchObject([{ employerId: A.employer, description: 'Made up' }]);
  });

  it('edits and deletes a role', async () => {
    const path = `/employer/roles/${A.role}`;
    const page = await post(path, { label: 'Renamed', description: 'Made up' });
    expect([page.status, alertIn(page)]).toEqual([200, undefined]);
    expect((await snapshot()).roles.find((r) => r.id === A.role)).toMatchObject({
      label: 'Renamed',
      description: 'Made up',
      employerId: A.employer,
    });
    saved(await post(path, { intent: 'delete' }), '/employer/roles?deleted=1');
    expect((await snapshot()).roles.find((r) => r.id === A.role)).toBeUndefined();
  });

  it('keeps a role that is in use, and says to reassign it', async () => {
    const page = await post(`/employer/roles/${A.roleInUse}.data`, { intent: 'delete' });
    expect(page.status).toBe(400);
    expect(page.html).toContain(IN_USE);
    expect(await snapshot()).toEqual(before);
  });
});

describe("aiming at B's data", () => {
  const targeted = WRITES.filter((w) => w.path(A) !== w.path(B));
  it.each(targeted)('$name: refused, exactly as if it did not exist', async ({ path, form }) => {
    const before = await snapshot();
    const missing = { ...B, intern: NOBODYS, competency: NOBODYS, role: NOBODYS };
    for (const at of [(url: string) => url, dataPath]) {
      const page = await post(at(path(B)), await form());
      const nothing = await post(at(path(missing)), await form());
      expect([403, 404]).toContain(page.status);
      expect(page.status).toBe(nothing.status);
      expect(page.html.replaceAll(B.role, NOBODYS)).toBe(nothing.html);
      expect(page.html).not.toContain('redirect');
    }
    expect(await snapshot()).toEqual(before);
  });
});

/** Runs `change` after the page's own checks and just before its write. */
function justBeforeWriting(change: () => Promise<unknown>) {
  const transaction = db.transaction.bind(db);
  return vi.spyOn(db, 'transaction').mockImplementationOnce((async (
    ...args: Parameters<typeof transaction>
  ) => {
    await change();
    return transaction(...args);
  }) as never);
}
const moveInternToB = () =>
  db.update(interns).set({ cohortId: B.cohort }).where(eq(interns.id, A.intern));
const removeRole = () => db.delete(roles).where(eq(roles.id, A.role));

describe('a write the database refuses', () => {
  it.each([
    ['new competency assessment', 'the intern moved to B', moveInternToB],
    ['edited competency assessment', 'the intern moved to B', moveInternToB],
    [
      'edited competency assessment',
      'the assessment was deleted',
      () =>
        db
          .update(assessmentSubmissions)
          .set({ deletedAt: new Date() })
          .where(eq(assessmentSubmissions.id, A.competency)),
    ],
    ['exit survey', 'the intern moved to B', moveInternToB],
    ['profile', 'the employer was removed', removeFixtures],
    ['edited role', 'the role was deleted', removeRole],
    ['deleted role', 'the role was already deleted', removeRole],
  ])('%s: shows the form error when %s', async (name, _, change) => {
    const { path, form } = write(name);
    const fields = await form();
    let before: unknown;
    const spy = justBeforeWriting(async () => {
      await change();
      before = await snapshot();
    });
    const page = await post(dataPath(path(A)), fields);
    expect(spy).toHaveBeenCalled();
    expect(page.status).toBe(403);
    expect(page.html).toContain(REFUSED);
    expect(page.html).not.toContain('redirect');
    expect(await snapshot()).toEqual(before);
  });

  it('exit survey: does not edit an existing survey once the intern has moved to B', async () => {
    await db.insert(assessmentSubmissions).values({
      id: A.survey,
      internId: A.intern,
      type: 'exit-employer-survey',
      answers: {},
    });
    const before = await snapshot();
    justBeforeWriting(moveInternToB);
    const { path } = write('exit survey');
    const page = await post(dataPath(path(A)), await survey());
    expect(page.status).toBe(403);
    expect(page.html).toContain(REFUSED);
    expect(await snapshot()).toEqual(before);
  });
});

describe('a write that fails unexpectedly', () => {
  // Postgres cannot store this character, so the write itself fails.
  const UNSTORABLE = 'private words\0';
  it.each(WRITES.filter((w) => w.name !== 'deleted role'))(
    '$name: a plain message, and nothing private in the log',
    async ({ name, path, form }) => {
      const before = await snapshot();
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const page = await post(path(A), await form(UNSTORABLE));
      expect([page.status, page.location]).toEqual([500, null]);
      // The role page shows its errors in a pop-up, once scripts run.
      if (name !== 'edited role') expect(alertIn(page)).toBe(FAILED);
      const reply = await post(dataPath(path(A)), await form(UNSTORABLE));
      expect(reply.status).toBe(500);
      expect(reply.html).toContain(FAILED);
      expect(await snapshot()).toEqual(before);

      const logged = log.mock.calls.flat().map(String).join('\n');
      expect(logged).toMatch(/22021|22P05/);
      expect(logged).not.toContain('private words');
      expect(logged).not.toContain(A.email);
    },
  );
});

describe('who may post', () => {
  it.each(WRITES)('$name: not a visitor, an admin or a deactivated employer', async (w) => {
    await addLogin(ADMIN.user, ADMIN.email, null);
    const admin = await signInAs(ADMIN.email);
    const before = await snapshot();
    for (const as of ['', admin]) {
      const page = await post(w.path(A), await w.form(), as);
      expect([page.status, page.location]).toEqual([302, '/login']);
    }
    await db.update(authUsers).set({ deactivatedAt: new Date() }).where(eq(authUsers.id, A.user));
    const page = await post(w.path(A), await w.form());
    expect([page.status, page.location]).toEqual([302, '/login']);
    expect(await snapshot()).toEqual(before);
  });
});

describe('the employer shell', () => {
  const locationFor = async (as: string) =>
    (await visit('/employer/roles/new', undefined, { cookie: as })).location;

  it('shows the employer and email of the person signed in', async () => {
    const page = await visit('/employer', undefined, { cookie });
    expect(page.status).toBe(200);
    expect(page.html).toContain(A.name);
    expect(page.html).toContain(A.email);
  });

  it('sends everyone else away', async () => {
    await addLogin(ADMIN.user, ADMIN.email, null);
    expect(await locationFor('')).toBe('/login');
    expect(await locationFor(await signInAs(ADMIN.email))).toBe('/admin');
  });
});
