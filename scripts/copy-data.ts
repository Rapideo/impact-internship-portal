/**
 * Copies one database into another, or into none at all. `copyData` trusts its caller about
 * which two they are: only scripts/copy-from-supabase.ts, which checks, may give it real ones.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import {
  ALL_TABLES,
  checksum,
  convertAccounts,
  CopyError,
  describeFailure,
  differingTables,
  refuseReplacingProduction,
  SOURCES,
  TABLES,
  unknownTables,
  WRITTEN_TABLES,
  type CatalogRow,
  type CopyOptions,
  type Row,
  type SourceAccount,
  type Table,
} from './copy-plan';

type Side = 'source' | 'target';
/** Runs one statement. `step` says what it was for if it fails. */
type Query = (step: string, sql: string, params?: unknown[]) => Promise<Row[]>;

const READ_ONLY = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
const READ_WRITE = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE';

// Both servers must print values alike. `row_security = off` makes a query fail, instead of
// leaving rows out, for a login that may not see them all. All LOCAL: a pooler can hand this
// connection to the live app afterwards.
const SETTINGS = `
  SET LOCAL TimeZone = 'UTC';
  SET LOCAL DateStyle = 'ISO, YMD';
  SET LOCAL client_encoding = 'UTF8';
  SET LOCAL search_path = pg_catalog;
  SET LOCAL row_security = off;
  SET LOCAL lock_timeout = '10s';`;

const CERTIFICATE_ERROR = /CERT|SELF_SIGNED|UNABLE_TO_/;

async function connect(side: Side, config: pg.ClientConfig): Promise<pg.Client> {
  const client = new pg.Client({
    ...config,
    connectionTimeoutMillis: 15_000,
    query_timeout: 300_000,
    keepAlive: true,
    types: { getTypeParser: () => (value: string) => value }, // everything stays text
  });
  // A lost connection also fails the query that is waiting. Unhandled, this ends the process.
  client.on('error', () => {});
  try {
    await client.connect();
    return client;
  } catch (err) {
    const reason = describeFailure(err);
    if (!CERTIFICATE_ERROR.test(reason)) {
      throw new CopyError(`Could not connect to the ${side}: ${reason}.`);
    }
    throw new CopyError(
      `The ${side}'s TLS certificate could not be verified (${reason}), so nothing was sent.` +
        (side === 'source'
          ? ' Download the CA certificate from the Supabase dashboard (Database settings, SSL' +
            ' configuration) and set SOURCE_CA_FILE to its path.'
          : ''),
    );
  }
}

/**
 * Runs `work` in one transaction on a connection of its own, and always closes that.
 * `ifUnconfirmed` says how things stand if the connection is lost while committing.
 */
async function inTransaction<T>(
  side: Side,
  config: pg.ClientConfig,
  begin: string,
  ifUnconfirmed: string,
  work: (query: Query) => Promise<T>,
): Promise<T> {
  const client = await connect(side, config);
  const query: Query = async (step, text, values) => {
    try {
      return (await client.query<Row>({ text, values, rowMode: 'array' })).rows;
    } catch (err) {
      throw new CopyError(`${step} failed: ${describeFailure(err)}.`);
    }
  };
  try {
    await query(`Starting on the ${side}`, begin);
    await query(`Preparing the ${side}`, SETTINGS);
    const result = await work(query);
    let ended;
    try {
      ended = (await client.query('COMMIT')).command;
    } catch (err) {
      throw new CopyError(
        `The ${side} did not confirm the end of the transaction (${describeFailure(err)}). ` +
          ifUnconfirmed,
      );
    }
    if (ended !== 'COMMIT') throw new CopyError(`The ${side} refused to commit.`);
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {}); // closing the connection does it too
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

/** For the source, always, and for the target when nothing is to be written. */
export async function readOnly<T>(
  side: Side,
  config: pg.ClientConfig,
  work: (query: Query) => Promise<T>,
): Promise<T> {
  return inTransaction(side, config, READ_ONLY, 'Nothing was written.', async (query) => {
    const step = `Making the ${side} read-only`;
    await query(step, 'SET LOCAL default_transaction_read_only = on');
    const [state] = await query(
      step,
      `SELECT current_setting('transaction_read_only'), current_setting('transaction_isolation')`,
    );
    if (state?.join() !== 'on,repeatable read') throw new CopyError(`${step} failed.`);
    return work(query);
  });
}

const catalog = async (query: Query, side: Side) =>
  (await query(
    `Reading the ${side}'s structure`,
    `SELECT n.nspname || '.' || c.relname, a.attname::text, format_type(a.atttypid, a.atttypmod)
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname IN ('public', 'auth') AND c.relkind IN ('r', 'p')
       AND a.attnum > 0 AND NOT a.attisdropped`,
  )) as CatalogRow[];

const readRows = (query: Query, { name, columns }: Table) =>
  query(`Reading ${name}`, `SELECT ${columns.map((c) => `${c.name}::text`).join()} FROM ${name}`);

const countRows = async (query: Query, name: string) =>
  Number((await query(`Counting ${name}`, `SELECT count(*) FROM ${name}`))[0]![0]);

/* ---------------------------------------------------------------- source */

async function readAccounts(query: Query): Promise<SourceAccount[]> {
  const rows = await query(
    'Reading the accounts',
    `SELECT u.id::text, u.email::text, u.encrypted_password::text, u.created_at::text,
            u.updated_at::text, (u.email_confirmed_at IS NOT NULL)::text,
            coalesce(u.banned_until > now(), false)::text, (u.deleted_at IS NOT NULL)::text,
            u.is_sso_user::text, u.is_anonymous::text, (p.user_id IS NOT NULL)::text
     FROM auth.users u LEFT JOIN public.profiles p ON p.user_id = u.id`,
  );
  return rows.map(
    ([
      id = '',
      email = null,
      password = null,
      createdAt = null,
      updatedAt = null,
      confirmed,
      banned,
      deleted,
      sso,
      anonymous,
      hasProfile,
    ]) => ({
      id: id!,
      email,
      password,
      createdAt,
      updatedAt,
      confirmed: confirmed === 'true',
      banned: banned === 'true',
      deleted: deleted === 'true',
      sso: sso === 'true',
      anonymous: anonymous === 'true',
      hasProfile: hasProfile === 'true',
    }),
  );
}

/** Everything to write, by table, all as it was at one moment. */
async function readSource(query: Query) {
  const found = await catalog(query, 'source');
  const unknown = unknownTables(found);
  if (unknown.length) {
    throw new CopyError(
      `The source has tables that scripts/copy-plan.ts does not mention: ${unknown.join(', ')}.`,
    );
  }
  const differing = differingTables(TABLES.copied, found);
  if (differing.length) {
    throw new CopyError(
      `These tables on the source do not have the columns in db/schema.ts: ${differing.join(', ')}.`,
    );
  }

  const [[now] = []] = await query('Reading the time', 'SELECT now()::text');
  const accounts = convertAccounts(await readAccounts(query), now!);
  const rows: Record<string, Row[]> = { ...accounts.rows };
  for (const table of TABLES.copied) rows[table.name] = await readRows(query, table);

  const [[repeated] = []] = await query(
    'Counting exit surveys',
    `SELECT count(*) FROM (
       SELECT FROM public.assessment_submissions
       WHERE type = 'exit-employer-survey' AND deleted_at IS NULL
       GROUP BY intern_id HAVING count(*) > 1) AS repeated`,
  );
  if (repeated !== '0') {
    throw new CopyError(
      `Interns with more than one live exit survey: ${repeated}. The new database allows one each. ` +
        'Nothing was written.',
    );
  }
  return { accounts, rows };
}

/* ---------------------------------------------------------------- target */

/** `policy on table`, for each one in db/policies. */
function expectedPolicies(): string[] {
  const folder = join(process.cwd(), 'db', 'policies');
  return readdirSync(folder)
    .filter((file) => file.endsWith('.sql'))
    .flatMap((file) => [
      ...readFileSync(join(folder, file), 'utf8').matchAll(
        /^CREATE POLICY (\w+) ON (public\.\w+)/gm,
      ),
    ])
    .map(([, policy, table]) => `${policy} on ${table}`);
}

async function checkTargetSchema(query: Query): Promise<void> {
  const differing = differingTables(ALL_TABLES, await catalog(query, 'target'));
  if (differing.length) {
    throw new CopyError(
      `The target does not have the tables in db/schema.ts (${differing.join(', ')}). ` +
        'Run db:migrate and db:apply-policies on it first.',
    );
  }
  const policies = await query(
    'Reading the policies',
    `SELECT policyname || ' on ' || schemaname || '.' || tablename FROM pg_policies`,
  );
  const present = new Set(policies.map(([policy]) => policy));
  const open = await query(
    'Reading the policies',
    `SELECT relname FROM pg_class
     WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relrowsecurity`,
  );
  if (open.length || !expectedPolicies().every((policy) => present.has(policy))) {
    throw new CopyError(
      'The target does not have the access rules in db/policies. Run db:apply-policies first.',
    );
  }
}

async function insertRows(query: Query, { name, columns }: Table, rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const aliases = columns.map((_, i) => `c${i}`);
  await query(
    `Writing ${name}`,
    `INSERT INTO ${name} (${columns.map((c) => c.name).join()})
     SELECT ${columns.map((c, i) => `c${i}::${c.type}`).join()}
     FROM unnest(${columns.map((_, i) => `$${i + 1}::text[]`).join()}) AS source (${aliases.join()})`,
    columns.map((_, i) => rows.map((row) => row[i])),
  );
}

/** Reads back what was written. A trigger, a default or a conversion could have changed it. */
async function checkCopy(query: Query, rows: Record<string, Row[]>): Promise<void> {
  const failed: string[] = [];
  for (const table of WRITTEN_TABLES) {
    const expected = rows[table.name]!;
    const written = await readRows(query, table);
    if (written.length !== expected.length) failed.push(`${table.name} (row count)`);
    else if (checksum(written) !== checksum(expected)) failed.push(`${table.name} (contents)`);
  }
  if (failed.length) {
    throw new CopyError(
      `The copy did not match the source, so it was undone: ${failed.join(', ')}.`,
    );
  }
}

/* ---------------------------------------------------------------- both */

export interface CopyRequest extends CopyOptions {
  source: pg.ClientConfig;
  target: pg.ClientConfig;
  /** Given table names, counts and pass or fail, and nothing else. */
  log: (line: string) => void;
}

export async function copyData(request: CopyRequest): Promise<void> {
  const { environment, apply, replace, log } = request;
  refuseReplacingProduction(environment, replace);

  const { accounts, rows } = await readOnly('source', request.source, readSource);

  const line = (name: string, ...cells: unknown[]) =>
    log(`  ${name.padEnd(38)}${cells.map((cell) => String(cell).padStart(8)).join('')}`);

  const work = async (query: Query) => {
    await checkTargetSchema(query);
    const everything = ALL_TABLES.map(({ name }) => name).join(', ');
    if (apply) {
      // Until the end, so that nothing can be added between the checks and the copy.
      await query(
        'Locking the target (is something else using it?)',
        `LOCK TABLE ${everything} IN ACCESS EXCLUSIVE MODE`,
      );
    }
    const before: Record<string, number> = {};
    for (const { name } of ALL_TABLES) before[name] = await countRows(query, name);

    log(`${SOURCES[environment].name} (Supabase) to ${environment} (Neon)`);
    line('Table', 'source', 'target');
    for (const { name } of WRITTEN_TABLES) line(name, rows[name]!.length, before[name]);
    for (const { name } of TABLES.notCopied) line(name, '-', before[name]);
    log(
      `Accounts: ${accounts.active} active, ${accounts.invited} invited, ` +
        `${accounts.deactivated} deactivated.`,
    );
    log(
      'Accounts with a password but an unconfirmed email, which need a new link: ' +
        `${accounts.unconfirmed}.`,
    );
    if (accounts.undated) {
      log(`Accounts with a date missing, filled in by the copy: ${accounts.undated}.`);
    }
    if (accounts.unusableEmails) {
      log(`Accounts whose address the sign-in page does not accept: ${accounts.unusableEmails}.`);
    }

    // Attempt counters are not anyone's data, and visiting the site is enough to add one.
    const counters = ['public.identity_attempts', 'public.login_attempts'];
    const filled = ALL_TABLES.filter(({ name }) => before[name] && !counters.includes(name));
    if (filled.length && !replace) {
      throw new CopyError(
        `The target is not empty: ${filled.map(({ name }) => name).join(', ')}.` +
          (environment === 'staging' ? ' --replace deletes what is there first.' : ''),
      );
    }
    if (!apply) return;

    if (replace) await query('Emptying the target', `TRUNCATE TABLE ${everything}`);
    for (const table of WRITTEN_TABLES) await insertRows(query, table, rows[table.name]!);
    await checkCopy(query, rows);
  };

  if (!apply) {
    await readOnly('target', request.target, work);
    log(`Checks passed. Nothing was written${replace ? ' or deleted' : ''}: add --apply to copy.`);
    return;
  }
  const ifUnconfirmed = replace
    ? 'The target holds either what was there before it, or the copy. Row counts may not tell ' +
      'which, so run the same command again.'
    : 'The target holds all of the copy or none of it. Run again without --apply to see which.';
  await inTransaction('target', request.target, READ_WRITE, ifUnconfirmed, work);
  log('Copied. Row counts and checksums:');
  for (const { name } of WRITTEN_TABLES) line(name, rows[name]!.length, 'pass');
}
