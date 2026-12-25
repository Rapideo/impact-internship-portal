// `db:copy` moves real people's logins and answers, once. Here it runs between two databases of
// its own on the local server, created and dropped here: one made to look like Supabase's, with
// made-up data chosen to be hard to copy, and one like Neon's.
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { copyData, readOnly, type CopyRequest } from '../../scripts/copy-data';
import { ALL_TABLES, describeFailure, TABLES } from '../../scripts/copy-plan';

const NAMES = { source: 'impact_copy_source_test', target: 'impact_copy_target_test' };
const urlOf = (name: string) => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  return url;
};
const configOf = (name: string): pg.ClientConfig => {
  const { hostname, port, username, password } = urlOf(name);
  return { host: hostname, port: Number(port), user: username, password, database: name };
};

/** A login that row-level security applies to. */
const LIMITED = 'impact_copy_limited_test';

const server = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
let source: postgres.Sql;
let target: postgres.Sql;

const id = (kind: string, n: number) => `c0b1${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [EMPLOYER, ROLE, COHORT, PHASE] = ['0001', '0002', '0003', '0004'].map((k) => id(k, 1));
const FACTOR = id('0005', 1);
const intern = (n: number) => id('0006', n);
const user = (n: number) => id('0007', n);
const submission = (n: number) => id('0008', n);

const PASSWORD = 'Made-Up-Passw0rd';
// As Supabase stores it. bcryptjs writes the same algorithm as `$2b$`.
const HASH = bcrypt.hashSync(PASSWORD, 10).replace('$2b$', '$2a$');
const PRIVATE = 'private-note-4711';
const TIME = '2026-07-01 12:34:56.123457+00';
// More digits than a JavaScript number holds, unusual text, and keys in no useful order.
const JSON_TEXT =
  '{"z": 12345678901234567890.12345678901234567890, "a": [null, 1.10, 1e2, -0, true, ""], ' +
  `"é \\u2028\\n\\"q\\" \\\\ {NULL}": "NULL", "": {}, "🙂": "日本 ${PRIVATE}"}`;
const AWKWARD = `NULL, "quoted" \\ back\tslash\r\n{1,2} 'é' 🙂 ${PRIVATE} `;

async function createSource() {
  await source.unsafe(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      instance_id uuid, id uuid PRIMARY KEY, aud varchar(255), email varchar(255),
      encrypted_password varchar(255), email_confirmed_at timestamptz,
      raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
      banned_until timestamptz, deleted_at timestamptz,
      is_sso_user boolean NOT NULL DEFAULT false, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid)`);
  const [baseline] = readdirSync('db/migrations').filter((file) => file.endsWith('.sql'));
  const ours = /"auth"\."(accounts|sessions|users|verifications)" (\(|ADD|USING)|SCHEMA "auth"/;
  for (const statement of readFileSync(`db/migrations/${baseline}`, 'utf8').split(
    '--> statement-breakpoint',
  )) {
    if (!ours.test(statement) && !statement.includes('login_attempts')) {
      await source.unsafe(statement);
    }
  }
  // Added later there, so it comes last.
  await source.unsafe(`
    ALTER TABLE public.interns DROP COLUMN intern_code;
    ALTER TABLE public.interns ADD COLUMN intern_code text NOT NULL;
    CREATE UNIQUE INDEX interns_intern_code_unique ON public.interns (intern_code)`);
}

async function fillSource() {
  await source`TRUNCATE auth.users, auth.sessions, public.employers, public.phases, public.participation_factors,
    public.program_info, public.identity_attempts, public.question_sets CASCADE`;
  await source`INSERT INTO public.employers VALUES
    (${EMPLOYER!}, 'Employer', ${AWKWARD}, 'contact@example.com', '', null, ${TIME}::text::timestamptz, 'infinity'),
    (${id('0001', 2)}, 'Empty', null, null, null, null, '2026-01-01 00:00:00-05', now())`;
  await source`INSERT INTO public.roles VALUES (${ROLE!}, ${EMPLOYER!}, 'Role', null, now(), now())`;
  await source`INSERT INTO public.cohorts VALUES
    (${COHORT!}, ${EMPLOYER!}, ${ROLE!}, 'Cohort', '2026-06-01', '', null, now(), now()),
    (${id('0003', 2)}, ${EMPLOYER!}, null, 'No role', null, 'not a date', 'x', now(), now())`;
  await source`INSERT INTO public.phases VALUES (${PHASE!}, 'Phase', -1, now())`;
  await source`INSERT INTO public.participation_factors (id, label, sort_order, created_at, code)
    VALUES (${FACTOR}, 'None', 1, now(), 'none')`;
  await source`INSERT INTO public.program_info VALUES
    (1, 'Program', null, 'program@example.com', null, 12, 7, now())`;
  await source`INSERT INTO public.cohort_phases VALUES (${COHORT!}, ${PHASE!}, 3)`;
  await source`INSERT INTO public.interns
    (id, cohort_id, role_id, start_date, end_date, created_at, updated_at, deleted_at, intern_code)
    VALUES
    (${intern(1)}, ${COHORT!}, ${ROLE!}, '2026-06-01', null, now(), now(), null, 'IMP-26-0001'),
    (${intern(2)}, ${COHORT!}, null, null, null, now(), now(), ${TIME}::text::timestamptz, 'IMP-26-0002')`;
  await source`INSERT INTO public.intern_entry_assessment VALUES
    (${intern(1)}, ${AWKWARD}, null, now()), (${intern(2)}, null, now(), now())`;
  await source`INSERT INTO public.intern_participation_factors VALUES (${intern(1)}, ${FACTOR})`;
  await source`INSERT INTO public.intern_employment_outcomes VALUES
    (${intern(1)}, true, ${PRIVATE}, false, null, now())`;
  await source`INSERT INTO public.question_sets VALUES
    ('core', 'competency-core', 'Core', null, null, null, false, now()),
    ('of-intern', 'competency-intern', 'Own', null, ${intern(2)}, 2, true, now())`;
  await source`INSERT INTO public.questions VALUES
    ('q1', 'core', 'likert', 'One?', null, true, 1, ${JSON_TEXT}::text::jsonb),
    ('q2', 'of-intern', 'textarea', 'Two?', '', false, 2, 'null')`;

  const accounts: [n: number, email: string, password: string | null, confirmed: boolean][] = [
    [1, 'Admin.Mixed@Example.com', HASH, true],
    [2, 'employer@example.com', HASH, true],
    [3, 'invited-empty@example.com', '', false],
    [4, 'invited-null@example.com', null, true],
    [5, 'unconfirmed@example.com', HASH, false],
    [6, 'banned@example.com', HASH, true],
    [7, 'ban-over@example.com', HASH, true],
  ];
  for (const [n, email, password, confirmed] of accounts) {
    await source`INSERT INTO auth.users
      (id, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
      VALUES (${user(n)}, ${email}, ${password}, ${confirmed ? TIME : null}::text::timestamptz,
              ${TIME}::text::timestamptz, ${TIME}::text::timestamptz, '{}')`;
    await source`INSERT INTO public.profiles VALUES
      (${user(n)}, ${n === 2 ? 'employer' : 'admin'}, ${n === 2 ? EMPLOYER! : null}, ${TIME}::text::timestamptz)`;
  }
  await source`UPDATE auth.users SET banned_until = '2126-01-01' WHERE id = ${user(6)}`;
  await source`UPDATE auth.users SET banned_until = now() - interval '1 minute' WHERE id = ${user(7)}`;
  await source`INSERT INTO auth.sessions VALUES (${user(1)}, ${user(1)})`;

  await source`INSERT INTO public.assessment_submissions VALUES
    (${submission(1)}, 'personal-goals', ${intern(1)}, null, null, ${JSON_TEXT}::text::jsonb, ${TIME}::text::timestamptz, null),
    (${submission(2)}, 'personal-goals', ${intern(1)}, null, null, '{}', now(), ${TIME}::text::timestamptz),
    (${submission(3)}, 'competency', ${intern(1)}, ${user(2)}, 'Mid', '[]', now(), null),
    (${submission(4)}, 'exit-employer-survey', ${intern(1)}, ${user(1)}, null, '"x"', now(), null),
    (${submission(5)}, 'exit-employer-survey', ${intern(1)}, ${user(6)}, null, '1', now(), now()),
    (${submission(6)}, 'exit-employer-survey', ${intern(2)}, ${user(6)}, null, '1', now(), null)`;
  await source`INSERT INTO public.identity_attempts VALUES (${id('0009', 1)}, '192.0.2.1', now())`;
}

beforeAll(async () => {
  for (const name of Object.values(NAMES)) {
    await server.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await server.unsafe(`CREATE DATABASE ${name}`);
  }
  await server.unsafe(`DROP ROLE IF EXISTS ${LIMITED}`); // if an earlier run was stopped
  // Another time zone and date style, as nothing may depend on the server's.
  await server.unsafe(`ALTER DATABASE ${NAMES.source} SET TimeZone = 'Asia/Kolkata'`);
  await server.unsafe(`ALTER DATABASE ${NAMES.source} SET DateStyle = 'German'`);
  const connection = { TimeZone: 'UTC' }; // so that the two can be compared
  const open = (name: string) =>
    postgres(urlOf(name).href, { max: 1, onnotice: () => {}, connection });
  source = open(NAMES.source);
  target = open(NAMES.target);
  await createSource();
  await migrate(drizzle(target), { migrationsFolder: 'db/migrations' });
  await applyPolicies();
}, 60_000);

const policyFiles = readdirSync('db/policies').filter((file) => file.endsWith('.sql'));
async function applyPolicies() {
  for (const file of policyFiles.sort()) {
    await target.unsafe(readFileSync(`db/policies/${file}`, 'utf8'));
  }
}

afterAll(async () => {
  vi.unstubAllEnvs();
  await source?.end();
  await target?.end();
  for (const name of Object.values(NAMES)) {
    await server.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
  await server.end();
});

/** Everything in a database, to the last digit. */
async function contents(sql: postgres.Sql, tables: string[]) {
  const all: Record<string, string[]> = {};
  for (const name of tables) {
    const rows = await sql.unsafe(`SELECT to_jsonb(t)::text AS row FROM ${name} t`);
    all[name] = rows.map(({ row }) => row as string).sort();
  }
  return all;
}
const sourceTables = [
  'auth.users',
  'auth.sessions',
  'public.identity_attempts',
  ...TABLES.copied.map(({ name }) => name),
];
const everyTable = ALL_TABLES.map(({ name }) => name);
const sourceContents = () => contents(source, sourceTables);
const targetContents = () => contents(target, everyTable);
const emptyTarget = () => target.unsafe(`TRUNCATE ${everyTable.join()}`);

let output: string[];
let statements: { database: string; text: string }[];
let before: Awaited<ReturnType<typeof contents>>;

beforeEach(async () => {
  await fillSource();
  await emptyTarget();
  before = await sourceContents();
  output = [];
  statements = [];
  const { query } = pg.Client.prototype;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
    this: pg.Client,
    ...args: unknown[]
  ) {
    const [first] = args as [string | { text: string }];
    const text = typeof first === 'string' ? first : first.text;
    statements.push({ database: this.database!, text });
    return (query as (...args: unknown[]) => unknown).apply(this, args);
  } as never);
});

// Whatever a test did, these hold.
afterEach(async () => {
  vi.restoreAllMocks();
  expect(await sourceContents(), 'the source').toEqual(before);
  const onSource = statements.filter(({ database }) => database === NAMES.source);
  if (onSource.length) {
    expect(onSource[0]!.text).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  }
  const text = output.join('\n');
  expect(text).not.toMatch(/@|\$2|:\/\/|127\.0\.0\.1|IMP-|c0b1/);
  for (const secret of [PRIVATE, HASH, 'xample', 'impact_copy', configOf('x').password as string]) {
    expect(text).not.toContain(secret);
  }
});

const copy = (over: Partial<CopyRequest> = {}) =>
  copyData({
    environment: 'staging',
    apply: true,
    replace: false,
    source: configOf(NAMES.source),
    target: configOf(NAMES.target),
    log: (line) => output.push(line),
    ...over,
  });

/** The message the command would print. */
async function refusal(over: Partial<CopyRequest> = {}): Promise<string> {
  try {
    await copy(over);
  } catch (err) {
    output.push(describeFailure(err));
    return output.at(-1)!;
  }
  return 'copied';
}
/** Fails, and leaves the target as it was. */
async function expectRefusal(expected: string | RegExp, over: Partial<CopyRequest> = {}) {
  const existing = await targetContents();
  expect(await refusal(over)).toMatch(expected);
  expect(await targetContents()).toEqual(existing);
}

/** Changes the target's structure for one test. */
async function withTarget(change: string, undo: string, run: () => Promise<void>) {
  await target.unsafe(change);
  try {
    await run();
  } finally {
    await target.unsafe(undo);
  }
}
/** Runs `body` for each row written to `table`. */
const withTrigger = (table: string, body: string, run: () => Promise<void>) =>
  withTarget(
    `CREATE FUNCTION public.meddle() RETURNS trigger LANGUAGE plpgsql
       AS $$ BEGIN ${body} RETURN NEW; END $$;
     CREATE TRIGGER meddle BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION public.meddle()`,
    'DROP FUNCTION public.meddle() CASCADE',
    run,
  );

describe('db:copy', { timeout: 30_000 }, () => {
  it('copies every value of every table', async () => {
    await copy();
    const copied = await targetContents();
    for (const { name } of TABLES.copied) {
      expect(before[name]!.length, name).toBeGreaterThan(0);
      expect(copied[name], name).toEqual(before[name]);
    }
    for (const { name } of TABLES.notCopied) expect(copied[name], name).toEqual([]);

    // Against what was typed above, not only against the source.
    const [row] = await target`SELECT answers::text = ${JSON_TEXT}::text::jsonb::text AS same,
      answers::text LIKE '%12345678901234567890.12345678901234567890%' AS digits,
      extract(microseconds FROM submitted_at)::int AS us
      FROM public.assessment_submissions WHERE id = ${submission(1)}`;
    expect(row).toEqual({ same: true, digits: true, us: 56_123_457 });
    const [entry] = await target`SELECT notes FROM public.intern_entry_assessment
                                 WHERE intern_id = ${intern(1)}`;
    expect(entry!.notes).toBe(AWKWARD);
    expect(output.join('\n')).toMatch(/public\.assessment_submissions +6 +pass/);
  });

  it('gives each account the same access', async () => {
    await copy();
    const accounts = await target`
      SELECT u.email, u.email_verified AS verified, u.deactivated_at IS NOT NULL AS deactivated,
             a.password, a.provider_id AS provider, a.account_id = u.id::text AS own,
             u.created_at = ${TIME}::text::timestamptz AS created
      FROM auth.users u LEFT JOIN auth.accounts a ON a.user_id = u.id ORDER BY u.id`;
    const active = { verified: true, deactivated: false, password: HASH, provider: 'credential' };
    const invited = { verified: false, deactivated: false, password: null, provider: null };
    const created = true;
    expect([...accounts]).toEqual([
      { email: 'admin.mixed@example.com', ...active, own: true, created },
      { email: 'employer@example.com', ...active, own: true, created },
      { email: 'invited-empty@example.com', ...invited, own: null, created },
      { email: 'invited-null@example.com', ...invited, own: null, created },
      { email: 'unconfirmed@example.com', ...invited, own: null, created },
      { email: 'banned@example.com', ...active, deactivated: true, own: true, created },
      { email: 'ban-over@example.com', ...active, own: true, created },
    ]);
    expect(output.join('\n')).toContain('Accounts: 3 active, 3 invited, 1 deactivated.');
    expect(output.join('\n')).toMatch(/password but an unconfirmed email.*: 1\./);
  });

  it('copies an account that has no dates, and says so', async () => {
    await source`UPDATE auth.users SET created_at = null, updated_at = null WHERE id = ${user(3)}`;
    try {
      await copy();
    } finally {
      await source`UPDATE auth.users SET created_at = ${TIME}::text::timestamptz,
        updated_at = ${TIME}::text::timestamptz WHERE id = ${user(3)}`;
    }
    const [row] = await target`SELECT created_at > now() - interval '5 minutes' AS created,
      updated_at = created_at AS same FROM auth.users WHERE id = ${user(3)}`;
    expect(row).toEqual({ created: true, same: true });
    expect(output.join('\n')).toContain('Accounts with a date missing, filled in by the copy: 1.');
  });

  it('lets people sign in to the app with the password they had', async () => {
    await copy();
    vi.stubEnv('DATABASE_POOL_URL', urlOf(NAMES.target).href);
    vi.stubEnv('BETTER_AUTH_SECRET', 'made-up-for-tests-0123456789-abcdefghijkl');
    vi.stubEnv('APP_URL', 'http://localhost:5173');
    const { db } = await import('~/lib/db.server');
    const { signIn } = await import('~/lib/auth.server');
    const { listAccounts } = await import('~/lib/users.server');
    const attempt = (email: string, password = PASSWORD) =>
      signIn(new Request('http://localhost:5173/login'), new Headers(), { email, password });
    try {
      expect(await attempt('Admin.Mixed@Example.com')).toMatchObject({
        ok: true,
        auth: { userId: user(1), role: 'admin' },
      });
      expect(await attempt('employer@example.com')).toMatchObject({
        ok: true,
        auth: { userId: user(2), role: 'employer', employerId: EMPLOYER },
      });
      const invalid = { ok: false, reason: 'invalid' };
      expect(await attempt('employer@example.com', 'Wrong-Passw0rd')).toEqual(invalid);
      expect(await attempt('banned@example.com')).toEqual(invalid);
      expect(await attempt('unconfirmed@example.com')).toEqual(invalid);
      expect(await attempt('invited-empty@example.com', '')).toEqual(invalid);

      const statuses = Object.fromEntries((await listAccounts()).map((a) => [a.email, a.status]));
      expect(statuses).toEqual({
        'admin.mixed@example.com': 'active',
        'employer@example.com': 'active',
        'invited-empty@example.com': 'invited',
        'invited-null@example.com': 'invited',
        'unconfirmed@example.com': 'invited',
        'banned@example.com': 'deactivated',
        'ban-over@example.com': 'active',
      });
    } finally {
      await db.$client.end();
    }
  });

  it('writes nothing without --apply, and says what it would do', async () => {
    await copy({ apply: false });
    expect(Object.values(await targetContents()).flat()).toEqual([]);
    expect(output.join('\n')).toMatch(/public\.interns +2 +0\n/);
    expect(output.at(-1)).toMatch(/^Checks passed\. Nothing was written: add --apply/);

    await target`INSERT INTO public.phases (label, sort_order) VALUES ('Old', 1)`;
    const existing = await targetContents();
    await copy({ apply: false, replace: true });
    expect(await targetContents()).toEqual(existing);
    expect(output.at(-1)).toMatch(/^Checks passed\. Nothing was written or deleted/);

    const onTarget = statements.filter(({ database }) => database === NAMES.target);
    expect(onTarget[0]!.text).toContain('READ ONLY');
  });

  it.each([true, false])(
    'stops first if an intern has two live exit surveys (apply: %s)',
    async (apply) => {
      await source`UPDATE public.assessment_submissions SET deleted_at = null
                   WHERE id = ${submission(5)}`;
      before = await sourceContents();
      await expectRefusal(
        'Interns with more than one live exit survey: 1. The new database allows one each. ' +
          'Nothing was written.',
        { apply },
      );
      expect(statements.some(({ database }) => database === NAMES.target)).toBe(false);
    },
  );

  it('leaves the target empty if it fails midway', async () => {
    await withTrigger(
      'public.assessment_submissions',
      `RAISE EXCEPTION 'refused %', NEW.answers USING ERRCODE = '23514', DETAIL = '${PRIVATE}';`,
      () => expectRefusal(/^Writing public\.assessment_submissions failed: Postgres error 23514/),
    );
    expect(statements.some(({ text }) => text.startsWith('INSERT INTO auth.users'))).toBe(true);
  });

  it('leaves the target empty if the connection drops midway', async () => {
    await withTrigger(
      'public.assessment_submissions',
      'PERFORM pg_terminate_backend(pg_backend_pid());',
      () => expectRefusal(/^Writing public\.assessment_submissions failed/),
    );
  });

  it('does not claim success if the connection drops while committing', async () => {
    await withLostCommit(() =>
      expectRefusal(/did not confirm the end.*all of the copy or none.*without --apply/),
    );
    expect(output.join('\n')).not.toContain('Copied');

    // Both would be "not empty", so a dry run could not tell them apart.
    await target`INSERT INTO public.phases (label, sort_order) VALUES ('Old', 1)`;
    await withLostCommit(() =>
      expectRefusal(/did not confirm the end.*before it, or the copy.*same command again/, {
        replace: true,
      }),
    );
    expect(output.at(-1)).not.toContain('without --apply');
  });
  const withLostCommit = (run: () => Promise<void>) =>
    withTarget(
      `CREATE FUNCTION public.hang_up() RETURNS trigger LANGUAGE plpgsql
         AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NULL; END $$;
       CREATE CONSTRAINT TRIGGER hang_up AFTER INSERT ON public.phases
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hang_up()`,
      'DROP FUNCTION public.hang_up() CASCADE',
      run,
    );

  it('says nothing was written if the source is lost at the end', async () => {
    const send = vi.mocked(pg.Client.prototype.query).getMockImplementation() as (
      ...args: unknown[]
    ) => unknown;
    vi.mocked(pg.Client.prototype.query).mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      if (args[0] !== 'COMMIT') return send.apply(this, args);
      return Promise.reject(Object.assign(new Error('x'), { code: 'ECONNRESET' }));
    } as never);
    await expectRefusal(
      /^The source did not confirm the end .*ECONNRESET.* Nothing was written\.$/,
    );
  });

  // Each changes one value of one row, which only the comparison with the source can notice.
  it.each([
    ['a microsecond', 'public.employers', "NEW.created_at := NEW.created_at + '1 us'::interval;"],
    [
      'a digit in JSON',
      'public.questions',
      "NEW.config := replace(NEW.config::text, '890,', '891,')::jsonb;",
    ],
    ['a space at the end', 'public.intern_entry_assessment', 'NEW.notes := rtrim(NEW.notes);'],
    ['a null', 'public.cohorts', "NEW.description := coalesce(NEW.description, '');"],
    ['a password', 'auth.accounts', "NEW.password := NEW.password || '.';"],
    ['a status', 'auth.users', 'NEW.email_verified := true;'],
  ])('undoes the copy if it changed %s', async (_name, table, body) => {
    await withTrigger(table, body, () =>
      expectRefusal(`The copy did not match the source, so it was undone: ${table} (contents).`),
    );
  });

  it('undoes the copy if a row is missing', async () => {
    await withTrigger(
      'public.interns',
      `IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;`,
      () =>
        // Nothing may point at the row that is left out.
        withoutChildrenOfSecondIntern(() => expectRefusal('public.interns (row count)')),
    );
  });
  async function withoutChildrenOfSecondIntern(run: () => Promise<void>) {
    await source`DELETE FROM public.assessment_submissions WHERE intern_id = ${intern(2)}`;
    await source`DELETE FROM public.intern_entry_assessment WHERE intern_id = ${intern(2)}`;
    await source`DELETE FROM public.question_sets WHERE intern_id = ${intern(2)}`;
    before = await sourceContents();
    await run();
  }

  it.each([
    ['public.phases', "INSERT INTO public.phases (label, sort_order) VALUES ('Seeded', 1)"],
    ['auth.users', "INSERT INTO auth.users (email) VALUES ('someone@example.com')"],
    [
      'auth.verifications',
      "INSERT INTO auth.verifications (identifier, value, expires_at) VALUES ('x', 'y', now())",
    ],
  ])('refuses a target with rows in %s', async (table, insert) => {
    await target.unsafe(insert);
    await expectRefusal(`The target is not empty: ${table}.`);
    await expectRefusal(`The target is not empty: ${table}.`, { apply: false });
    await expectRefusal(`The target is not empty: ${table}.`, { environment: 'production' });
    expect(output.at(-1)).not.toContain('--replace');
  });

  it('replaces everything on staging, even what is not copied', async () => {
    await copy();
    await target`INSERT INTO auth.sessions (user_id, token, expires_at) VALUES (${user(1)}, 't', now())`;
    await target`INSERT INTO auth.verifications (identifier, value, expires_at) VALUES ('x', 'y', now())`;
    await target`INSERT INTO public.login_attempts (key) VALUES ('ip:192.0.2.1')`;
    await target`INSERT INTO public.identity_attempts (ip) VALUES ('192.0.2.1')`;
    await target`INSERT INTO public.phases (label, sort_order) VALUES ('Added since', 9)`;
    await target`UPDATE public.interns SET deleted_at = null`;
    await copy({ replace: true });
    const copied = await targetContents();
    for (const { name } of TABLES.copied) expect(copied[name], name).toEqual(before[name]);
    for (const { name } of TABLES.notCopied) expect(copied[name], name).toEqual([]);
  });

  it('brings back what was there if replacing fails', async () => {
    await target`INSERT INTO public.phases (label, sort_order) VALUES ('Kept', 1)`;
    await withTrigger('public.profiles', "RAISE EXCEPTION 'refused';", () =>
      expectRefusal(/^Writing public\.profiles failed/, { replace: true }),
    );
    expect(await target`SELECT label FROM public.phases`).toHaveLength(1);
  });

  it('never replaces production, and does not even connect', async () => {
    for (const apply of [true, false]) {
      await expectRefusal(/^--replace/, { environment: 'production', replace: true, apply });
    }
    expect(statements).toEqual([]);
  });

  it('refuses a target without our tables', async () => {
    await withTarget(
      'ALTER TABLE public.roles RENAME COLUMN description TO other',
      'ALTER TABLE public.roles RENAME COLUMN other TO description',
      () => expectRefusal(/does not have the tables .*\(public\.roles\).*db:migrate/),
    );
  });

  it.each([
    ['a policy', 'DROP POLICY employer_own_roles ON public.roles'],
    ['row security on a table', 'ALTER TABLE public.questions DISABLE ROW LEVEL SECURITY'],
  ])('refuses a target without %s', async (_name, change) => {
    await target.unsafe(change);
    try {
      await expectRefusal(/access rules.*db:apply-policies/);
    } finally {
      await applyPolicies();
    }
  });

  it('gives up if something else is using the target', async () => {
    const other = postgres(urlOf(NAMES.target).href, { max: 1 });
    try {
      await other.begin(async (tx) => {
        await tx`SELECT 1 FROM public.interns`;
        expect(await refusal()).toMatch(/^Locking the target .*55P03/);
      });
    } finally {
      await other.end();
    }
    expect(Object.values(await targetContents()).flat()).toEqual([]);
  });

  it.each([
    ['2 sharing an email', "UPDATE auth.users SET email = 'EMPLOYER@example.com' WHERE id = $1"],
    ['1 with no email', 'UPDATE auth.users SET email = null WHERE id = $1'],
    ['1 with no profile', 'DELETE FROM public.profiles WHERE user_id = $1'],
    ['1 deleted', 'UPDATE auth.users SET deleted_at = now() WHERE id = $1'],
    ['1 using single sign-on', 'UPDATE auth.users SET is_sso_user = true WHERE id = $1'],
    ['1 anonymous', 'UPDATE auth.users SET is_anonymous = true WHERE id = $1'],
  ])('refuses a source with an account it would lose: %s', async (expected, change) => {
    await source.unsafe(change, [user(1)]);
    before = await sourceContents();
    await expectRefusal(expected);
    await expectRefusal(expected, { apply: false });
  });

  it.each([
    ['a table', 'CREATE TABLE public.videos (id int)', 'DROP TABLE public.videos', 'public.videos'],
    [
      'a column',
      'ALTER TABLE public.roles ADD COLUMN added int',
      'ALTER TABLE public.roles DROP COLUMN added',
      'public.roles',
    ],
  ])('refuses a source with %s it does not know', async (_name, change, undo, table) => {
    await source.unsafe(change);
    try {
      await expectRefusal(new RegExp(`^The(se tables on the)? source.*${table}`));
    } finally {
      await source.unsafe(undo);
    }
  });

  it('refuses a source login that may not see every row', async () => {
    const password = 'made-up';
    await source.unsafe(`
      CREATE ROLE ${LIMITED} LOGIN PASSWORD '${password}';
      GRANT ${LIMITED} TO CURRENT_USER WITH INHERIT TRUE; -- to drop it again
      GRANT USAGE ON SCHEMA public, auth TO ${LIMITED};
      GRANT SELECT ON ALL TABLES IN SCHEMA public, auth TO ${LIMITED};
      ALTER TABLE public.interns ENABLE ROW LEVEL SECURITY`);
    try {
      const limited = { ...configOf(NAMES.source), user: LIMITED, password };
      await expectRefusal(/^Reading public\.interns failed/, { source: limited });
    } finally {
      await source.unsafe(`
        ALTER TABLE public.interns DISABLE ROW LEVEL SECURITY;
        DROP OWNED BY ${LIMITED}; DROP ROLE ${LIMITED}`);
    }
  });

  it('cannot write to the source', async () => {
    const attempts = [
      'DELETE FROM public.interns',
      'CREATE TABLE public.x (id int)',
      'SET TRANSACTION READ WRITE',
    ];
    for (const attempt of attempts) {
      const run = readOnly('source', configOf(NAMES.source), async (query) => {
        await query('Reading', 'SELECT 1');
        await query('Trying', attempt);
      });
      await expect(run, attempt).rejects.toThrow(/^Trying failed: Postgres error 25/);
    }
  });

  it('reads the source as it was at one moment', async () => {
    // Added once `interns` is about to be read, to two tables that are only read after it.
    const { query } = pg.Client.prototype;
    let added = false;
    vi.mocked(query).mockImplementation(
      ((original) =>
        async function (this: pg.Client, ...args: unknown[]) {
          const [{ text = '' }] = args as [{ text?: string }];
          if (!added && / FROM public\.interns$/.test(text)) {
            added = true;
            await source`INSERT INTO public.questions VALUES
              ('late', 'core', 'textarea', 'Late', null, false, 9, '{}')`;
            await source`INSERT INTO public.assessment_submissions VALUES
              (${submission(9)}, 'competency', ${intern(1)}, null, 'Late', '{}', now(), null)`;
          }
          return original.apply(this, args);
        })(vi.mocked(query).getMockImplementation() as (...args: unknown[]) => unknown) as never,
    );
    await copy();
    expect(added).toBe(true);
    const copied = await targetContents();
    for (const { name } of TABLES.copied) expect(copied[name], name).toEqual(before[name]);

    // They really were there to be read, and really come after `interns`.
    const now = await sourceContents();
    const order = TABLES.copied.map(({ name }) => name);
    for (const name of ['public.questions', 'public.assessment_submissions']) {
      expect(now[name]).toHaveLength(before[name]!.length + 1);
      expect(order.indexOf(name)).toBeGreaterThan(order.indexOf('public.interns'));
    }
    before = now;
  });

  it('closes its connections, whether it copied or failed', async () => {
    const end = vi.spyOn(pg.Client.prototype, 'end');
    await copy();
    await refusal(); // no longer empty
    expect(end).toHaveBeenCalledTimes(4);
    await vi.waitFor(async () => {
      const open = await server`SELECT 1 FROM pg_stat_activity
        WHERE datname IN ${server(Object.values(NAMES))} AND application_name <> 'postgres.js'`;
      expect(open).toHaveLength(0);
    });
  });
});
