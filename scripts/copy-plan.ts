/**
 * What `npm run db:copy` copies, between which databases, and how. Everything here is pure:
 * scripts/copy-data.ts talks to the databases, scripts/copy-from-supabase.ts is the command.
 */
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type { ClientConfig } from 'pg';
import * as z from 'zod';
import { pgError } from '../app/lib/pg-error';
import { safeError } from '../app/lib/safe-error';
import { assertTarget } from '../db/environments';
import * as schema from '../db/schema';

/** A failure whose message is ours, so it holds no data and can be printed. */
export class CopyError extends Error {}

/** `pg`'s own messages that are worth showing. All fixed text. */
const DRIVER_MESSAGES = [
  'timeout expired',
  'Query read timeout',
  'Connection terminated',
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'The server does not support SSL connections',
];

/** What may be printed about any failure. Drivers put hosts, logins and values in theirs. */
export function describeFailure(err: unknown): string {
  if (err instanceof CopyError) return err.message;
  if (pgError(err)) return safeError(err).message;
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  if (DRIVER_MESSAGES.includes(message as string)) return message as string;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : 'unexpected error';
}

/* ---------------------------------------------------------------- the command's options */

export type Environment = 'staging' | 'production';
export interface CopyOptions {
  environment: Environment;
  /** Without it, everything is read and checked and nothing is written. */
  apply: boolean;
  /** Empty the target first. */
  replace: boolean;
}

const USAGE = 'Usage: npm run db:copy -- --target staging|production [--apply] [--replace]';

export function parseOptions(args: string[]): CopyOptions {
  let values, tokens;
  try {
    ({ values, tokens } = parseArgs({
      args,
      tokens: true,
      options: {
        target: { type: 'string' },
        apply: { type: 'boolean', default: false },
        replace: { type: 'boolean', default: false },
      },
    }));
  } catch {
    throw new CopyError(USAGE); // the original quotes the arguments, which may be a URL
  }
  const given = tokens.map((token) => (token.kind === 'option' ? token.name : ''));
  // Otherwise the last one would win, without a word.
  if (new Set(given).size < given.length) throw new CopyError(`Give each option once. ${USAGE}`);
  const { target, apply, replace } = values;
  if (target !== 'staging' && target !== 'production') throw new CopyError(USAGE);
  refuseReplacingProduction(target, replace);
  return { environment: target, apply, replace };
}

export function refuseReplacingProduction(environment: Environment, replace: boolean): void {
  if (replace && environment !== 'staging') {
    throw new CopyError('--replace deletes what is there, so it only works with --target staging.');
  }
}

/* ---------------------------------------------------------------- which databases */

/** The only source for each target, by Supabase project ref. */
export const SOURCES: Record<Environment, { name: string; ref: string }> = {
  staging: { name: 'impact-dev', ref: 'zdrxxcbhiovoaubkcqfj' },
  production: { name: 'impact-prod', ref: 'ptnhzdkspzquwcxdoqbt' },
};

// The two forms Supabase gives, and nothing else: no parameters, and only port 5432 (6543 is
// the transaction pooler). The port is required because a driver may take it from PGPORT.
const SUPABASE_URL = /^postgres(?:ql)?:\/\/([a-z0-9.]+):[^\s\\/?#@]+@([a-z0-9.-]+):5432\/postgres$/;
const DIRECT_HOST = /^db\.([a-z]{20})\.supabase\.co$/;
const POOLER_HOST = /^aws-\d+-[a-z]+-[a-z]+-\d+\.pooler\.supabase\.com$/;
const POOLER_USER = /^postgres\.([a-z]{20})$/;
// A temporary read-only login, made by hand on impact-dev for the staging copy. Pooler only.
const DEV_COPY_USER = 'copyreader.zdrxxcbhiovoaubkcqfj';

/** Which environment's source this URL is, or null for anything not positively recognised. */
export function identifySource(url: string): Environment | null {
  const [, user = '', host = ''] = SUPABASE_URL.exec(url) ?? [];
  if (user === DEV_COPY_USER) return POOLER_HOST.test(host) ? 'staging' : null;
  const ref =
    user === 'postgres'
      ? DIRECT_HOST.exec(host)?.[1]
      : POOLER_HOST.test(host)
        ? POOLER_USER.exec(user)?.[1]
        : undefined;
  if (ref === SOURCES.staging.ref) return 'staging';
  if (ref === SOURCES.production.ref) return 'production';
  return null;
}

/**
 * `pg` fills in what a connection leaves out from these. `connectionTo` names most of it, but
 * `options` and `replication` cannot be given as empty.
 */
function refusePostgresVariables(env: Record<string, string | undefined>): void {
  const set = Object.keys(env).filter((name) => /^PG[A-Z]/i.test(name) && env[name]);
  if (set.length) {
    throw new CopyError(
      `These variables can change how a connection is made. Unset them first: ${set.join(', ')}.`,
    );
  }
}

/** The two URLs, once both are known to belong to `environment`. */
export function databaseUrls(
  environment: Environment,
  env: Record<string, string | undefined>,
): { source: string; target: string } {
  refusePostgresVariables(env);
  const { SOURCE_DATABASE_URL: source, DATABASE_URL: target } = env;
  if (!source) throw new CopyError('SOURCE_DATABASE_URL is not set.');
  const found = identifySource(source);
  if (!found) {
    throw new CopyError(
      'SOURCE_DATABASE_URL is not a URL of a known Supabase project. Use the direct or session ' +
        'pooler URL, with port 5432, the database "postgres", nothing after it, and any special ' +
        'characters in the password percent-encoded.',
    );
  }
  if (found !== environment) {
    throw new CopyError(
      `SOURCE_DATABASE_URL is ${SOURCES[found].name}, and only ${SOURCES[environment].name} ` +
        `may be copied to ${environment}.`,
    );
  }
  try {
    assertTarget(target, [environment]);
  } catch (err) {
    throw new CopyError((err as Error).message); // names neither the URL nor its host
  }
  return { source, target };
}

/**
 * How to connect to a remote database. In parts, because a URL can switch off certificate
 * checks (`sslmode`). Every part is required, as `pg` looks for a missing one elsewhere.
 */
export function connectionTo(name: string, url: string, ca?: string): ClientConfig {
  const { hostname: host, port, username, password, pathname } = new URL(url);
  let parts;
  try {
    parts = {
      host,
      port: Number(port || 5432),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: decodeURIComponent(pathname.slice(1)),
    };
  } catch {
    throw new CopyError(`${name} has a % that is not percent-encoding.`);
  }
  if (!parts.user || !parts.password || !parts.database) {
    throw new CopyError(`${name} must have a user, a password and a database name.`);
  }
  return { ...parts, ssl: { rejectUnauthorized: true, ca } };
}

/* ---------------------------------------------------------------- which tables */

/** Copied as they are. */
const COPIED: PgTable[] = [
  schema.employers,
  schema.roles,
  schema.cohorts,
  schema.phases,
  schema.participationFactors,
  schema.programInfo,
  schema.cohortPhases,
  schema.interns,
  schema.internEntryAssessment,
  schema.internParticipationFactors,
  schema.internEmploymentOutcomes,
  schema.questionSets,
  schema.questions,
  schema.profiles,
  schema.assessmentSubmissions,
];

/** Made from Supabase's `auth.users` by `convertAccounts`. */
const CONVERTED: PgTable[] = [schema.authUsers, schema.authAccounts];

/** Everyone signs in again, unused links are sent again, and attempt counters start over. */
const NOT_COPIED: PgTable[] = [
  schema.authSessions,
  schema.authVerifications,
  schema.identityAttempts,
  schema.loginAttempts,
];

export interface Table {
  /** With its schema, as in SQL. Nothing in ours needs quoting. */
  name: string;
  columns: { name: string; type: string }[];
}

function describeTable(table: PgTable): Table {
  const { schema: schemaName = 'public', name, columns } = getTableConfig(table);
  return {
    name: `${schemaName}.${name}`,
    columns: columns.map((column) => ({
      name: column.name,
      type:
        column.columnType === 'PgEnumColumn'
          ? `public.${column.getSQLType()}`
          : column.getSQLType(),
    })),
  };
}

export const TABLES = {
  copied: COPIED.map(describeTable),
  converted: CONVERTED.map(describeTable),
  notCopied: NOT_COPIED.map(describeTable),
};
export const ALL_TABLES = [...TABLES.converted, ...TABLES.copied, ...TABLES.notCopied];
/** Parents before children: accounts first, as `profiles` and submissions point at them. */
export const WRITTEN_TABLES = [...TABLES.converted, ...TABLES.copied];

/** A column as the database has it: table, column, type. */
export type CatalogRow = [table: string, column: string, type: string];

/** The `expected` tables that the database lacks, or whose columns or types differ. */
export function differingTables(expected: Table[], catalog: CatalogRow[]): string[] {
  const list = (columns: string[]) => columns.sort().join();
  return expected
    .filter(({ name, columns }) => {
      const found = catalog.filter(([table]) => table === name);
      return (
        list(found.map(([, column, type]) => `${column} ${type}`)) !==
        list(columns.map(({ name: column, type }) => `${column} ${type}`))
      );
    })
    .map(({ name }) => name);
}

/** Tables in the source's `public` schema that nobody decided whether to copy. */
export function unknownTables(catalog: CatalogRow[]): string[] {
  const known = new Set(ALL_TABLES.map(({ name }) => name));
  const found = new Set(catalog.map(([table]) => table));
  return [...found].filter((name) => name.startsWith('public.') && !known.has(name));
}

/* ---------------------------------------------------------------- rows */

/**
 * Every value as Postgres prints it, in the order of the table's columns. A JavaScript date
 * would lose microseconds, and a JavaScript number the end of a long one inside JSON.
 */
export type Row = (string | null)[];

/** The same for the same rows in any order; different if any value in any of them differs. */
export function checksum(rows: Row[]): string {
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  return hash(
    rows
      .map((row) => hash(JSON.stringify(row)))
      .sort()
      .join(),
  );
}

/** A row of Supabase's `auth.users`, reduced to what matters here. */
export interface SourceAccount {
  id: string;
  email: string | null;
  password: string | null;
  confirmed: boolean;
  /** `banned_until` is in the future. */
  banned: boolean;
  deleted: boolean;
  sso: boolean;
  anonymous: boolean;
  hasProfile: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

/** The only hashes the app can check (bcryptjs). */
const BCRYPT = /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/;
// As `normaliseEmail` in auth.server.ts does to what people type when they sign in.
const normalise = (email: string | null) => (email ?? '').trim().toLowerCase();

/**
 * The rows that give these people the same access through Better Auth. Throws, with counts
 * only, if anyone could not be carried over as they are.
 */
export function convertAccounts(accounts: SourceAccount[], now: string) {
  const emails = accounts.map(({ email }) => normalise(email)).filter(Boolean);
  const problems: [string, number][] = [
    ['with no email address', accounts.length - emails.length],
    ['sharing an email address with another, ignoring case', sharing(emails)],
    ['with no profile', count(accounts, (a) => !a.hasProfile)],
    ['deleted but still listed', count(accounts, (a) => a.deleted)],
    ['using single sign-on', count(accounts, (a) => a.sso)],
    ['anonymous', count(accounts, (a) => a.anonymous)],
    [
      'with a password that is not bcrypt',
      count(accounts, (a) => !!a.password && !BCRYPT.test(a.password)),
    ],
  ];
  const found = problems.filter(([, n]) => n > 0);
  if (found.length) {
    throw new CopyError(
      `The source has accounts that cannot be carried over: ${found.map(([what, n]) => `${n} ${what}`).join(', ')}.`,
    );
  }

  // Better Auth needs both times. An account made by hand in SQL can lack them.
  const created = (a: SourceAccount) => a.createdAt ?? a.updatedAt ?? now;
  const updated = (a: SourceAccount) => a.updatedAt ?? a.createdAt ?? now;
  const active = (a: SourceAccount) => !!a.password && a.confirmed;
  const users = accounts.map((a) => ({
    id: a.id,
    email: normalise(a.email),
    name: '',
    email_verified: String(active(a)),
    image: null,
    deactivated_at: a.banned ? now : null,
    created_at: created(a),
    updated_at: updated(a),
  }));
  // As Better Auth writes one when a password is set.
  const credentials = accounts.filter(active).map((a) => ({
    id: randomUUID(),
    user_id: a.id,
    account_id: a.id,
    provider_id: 'credential',
    access_token: null,
    refresh_token: null,
    id_token: null,
    access_token_expires_at: null,
    refresh_token_expires_at: null,
    scope: null,
    password: a.password,
    created_at: created(a),
    updated_at: updated(a),
  }));
  return {
    rows: {
      'auth.users': toRows(schema.authUsers, users),
      'auth.accounts': toRows(schema.authAccounts, credentials),
    },
    active: count(accounts, (a) => active(a) && !a.banned),
    invited: count(accounts, (a) => !active(a) && !a.banned),
    deactivated: count(accounts, (a) => a.banned),
    /** Their password is left behind, so they need a new link. */
    unconfirmed: count(accounts, (a) => !!a.password && !a.confirmed),
    /** With no creation or update time of their own. */
    undated: count(accounts, (a) => !a.createdAt || !a.updatedAt),
    /** Better Auth refuses to sign these in, whatever the password. */
    unusableEmails: count(emails, (email) => !z.email().safeParse(email).success),
  };
}

const count = <T>(items: T[], test: (item: T) => boolean) => items.filter(test).length;
const sharing = (emails: string[]) =>
  count(emails, (email) => emails.indexOf(email) !== emails.lastIndexOf(email));

/** In the order of the table's columns. Throws if one is missing, so none is left to a default. */
function toRows(table: PgTable, records: Record<string, string | null>[]): Row[] {
  const { name, columns } = describeTable(table);
  return records.map((record) =>
    columns.map((column) => {
      const value = record[column.name];
      if (value === undefined) throw new CopyError(`${name}.${column.name} has no value.`);
      return value;
    }),
  );
}
