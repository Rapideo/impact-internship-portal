// What `db:copy` may copy, from where to where, without any database. The command itself is
// loaded with the database driver replaced, so it cannot connect.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../../db/schema';

const { Client } = vi.hoisted(() => ({
  Client: vi.fn(function () {
    throw new Error('connected');
  }),
}));
vi.mock('pg', () => ({ default: { Client } }));
// Made-up endpoints, as the real lists may be empty.
vi.mock('../../db/environments', async (original) => {
  const real = await original<typeof import('../../db/environments')>();
  const endpoints = { staging: ['ep-made-up-staging-1'], production: ['ep-made-up-prod-2'] };
  return {
    ...real,
    assertTarget: (url: string | undefined, allowed: string[]) => {
      if (!url) throw new Error('DATABASE_URL is not set.');
      const target = real.databaseTarget(url, endpoints);
      if (!allowed.includes(target)) throw new Error(`DATABASE_URL is ${target}`);
    },
  };
});

import {
  ALL_TABLES,
  checksum,
  connectionTo,
  convertAccounts,
  CopyError,
  databaseUrls,
  describeFailure,
  differingTables,
  identifySource,
  parseOptions,
  TABLES,
  unknownTables,
  WRITTEN_TABLES,
  type CatalogRow,
  type SourceAccount,
} from '../../scripts/copy-plan';

const DEV = 'zdrxxcbhiovoaubkcqfj';
const PROD = 'ptnhzdkspzquwcxdoqbt';
const direct = (ref: string) => `postgresql://postgres:s3cret@db.${ref}.supabase.co:5432/postgres`;
const pooler = (ref: string) =>
  `postgresql://postgres.${ref}:s3cret@aws-1-us-east-2.pooler.supabase.com:5432/postgres`;
const reader = (ref: string) => pooler(ref).replace('postgres.', 'copyreader.');
const STAGING = 'postgresql://u:s3cret@ep-made-up-staging-1.us-east-1.aws.neon.tech/app';
const PRODUCTION = 'postgresql://u:s3cret@ep-made-up-prod-2-pooler.us-east-1.aws.neon.tech/app';
const LOCAL = 'postgresql://u:s3cret@127.0.0.1:5434/x';

const messageOf = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    return (err as Error).message;
  }
  return 'accepted';
};

describe('the source', () => {
  it.each([
    [direct(DEV), 'staging'],
    [pooler(DEV), 'staging'],
    [reader(DEV), 'staging'],
    [direct(PROD), 'production'],
    [pooler(PROD).replace('postgresql', 'postgres'), 'production'],
    [direct(DEV).replace('s3cret', 'a%40b:c'), 'staging'],
  ])('recognises %s', (url, expected) => expect(identifySource(url)).toBe(expected));

  const other = 'abcdefghijklmnopqrst';
  it.each([
    ['another project', direct(other)],
    ['another project, pooled', pooler(other)],
    ['the transaction pooler', pooler(DEV).replace('5432', '6543')],
    ['the transaction pooler, direct host', direct(DEV).replace('5432', '6543')],
    ['no port, which the environment could set', direct(DEV).replace(':5432', '')],
    ['a longer port', pooler(DEV).replace('5432', '54321')],
    ['a host in a parameter', `${direct(DEV)}?host=db.example.com`],
    ['certificate checks off in a parameter', `${direct(DEV)}?sslmode=no-verify`],
    ['a fragment', `${direct(DEV)}#x`],
    ['another database', direct(DEV).replace(/postgres$/, 'other')],
    ['no database', direct(DEV).replace(/\/postgres$/, '')],
    ['two projects in one URL', direct(PROD).replace('postgres:', `postgres.${DEV}:`)],
    ['no project in a pooler user', pooler(DEV).replace(`.${DEV}`, '')],
    ['a ref in the wrong place', pooler(DEV).replace('postgres.', 'other.')],
    ['the temporary login on impact-prod', reader(PROD)],
    ['the temporary login on another project', reader(other)],
    ['the temporary login, transaction pooler', reader(DEV).replace('5432', '6543')],
    ['the temporary login on another host', reader(DEV).replace('supabase.com', 'example.com')],
    ['the temporary login, direct host', direct(DEV).replace('postgres:', `copyreader.${DEV}:`)],
    ['a ref with more after it', direct(DEV).replace('.supabase', 'x.supabase')],
    ['a lookalike host', direct(DEV).replace('supabase.co', 'supabase.co.example.com')],
    ['a lookalike pooler', pooler(DEV).replace('pooler.supabase.com', 'pooler-supabase.com')],
    ['the ref in the password', `postgresql://postgres:${DEV}@db.example.com:5432/postgres`],
    ['a second @', direct(DEV).replace('@', '@db.example.com,x@')],
    ['two hosts', direct(DEV).replace(':5432/', ':5432,db.example.com:5432/')],
    ['capitals', direct(DEV).replace('supabase', 'SUPABASE')],
    ['a line break', `${direct(DEV)}\n`],
    ['the API address', `https://${DEV}.supabase.co`],
    ['Neon', STAGING],
    ['a local database', LOCAL],
    ['nothing', ''],
  ])('refuses %s', (_name, url) => expect(identifySource(url)).toBeNull());
});

describe('the pair', () => {
  const urls = (environment: 'staging' | 'production', source?: string, target?: string) =>
    messageOf(() =>
      databaseUrls(environment, { SOURCE_DATABASE_URL: source, DATABASE_URL: target }),
    );

  it('is impact-dev to staging, or impact-prod to production', () => {
    expect(urls('staging', direct(DEV), STAGING)).toBe('accepted');
    expect(urls('staging', pooler(DEV), STAGING)).toBe('accepted');
    expect(urls('production', direct(PROD), PRODUCTION)).toBe('accepted');
  });

  it('is nothing else', () => {
    const sources = [
      direct(DEV),
      direct(PROD),
      pooler(DEV),
      pooler(PROD),
      reader(DEV),
      reader(PROD),
      STAGING,
      LOCAL,
      '',
    ];
    const targets = [STAGING, PRODUCTION, LOCAL, direct(DEV), direct(PROD), ''];
    const accepted = (['staging', 'production'] as const).flatMap((environment) =>
      sources.flatMap((source) =>
        targets
          .filter((target) => urls(environment, source, target) === 'accepted')
          .map((target) => [environment, source, target]),
      ),
    );
    expect(accepted).toEqual([
      ['staging', direct(DEV), STAGING],
      ['staging', pooler(DEV), STAGING],
      ['staging', reader(DEV), STAGING],
      ['production', direct(PROD), PRODUCTION],
      ['production', pooler(PROD), PRODUCTION],
    ]);
  });

  it('says what is wrong without showing any URL', () => {
    expect(urls('staging', undefined, STAGING)).toBe('SOURCE_DATABASE_URL is not set.');
    expect(urls('staging', direct(DEV))).toBe('DATABASE_URL is not set.');
    expect(urls('staging', direct(PROD), STAGING)).toContain('is impact-prod, and only impact-dev');
    expect(urls('staging', `${direct(DEV)}?x`, STAGING)).not.toMatch(/s3cret|supabase\.co|zdrx/);
  });
});

describe('connections', () => {
  // `pg` reads these for whatever a connection leaves out, and some cannot be given to it.
  it.each(['PGOPTIONS', 'PGREPLICATION', 'PGHOST', 'PGPORT', 'PGSSLMODE', 'PgOptions'])(
    'are refused while %s is set, by name only',
    (name) => {
      const env = { SOURCE_DATABASE_URL: direct(DEV), DATABASE_URL: STAGING };
      const message = messageOf(() => databaseUrls('staging', { ...env, [name]: 'made-up' }));
      expect(message).toContain(name);
      expect(message).not.toContain('made-up');
      const others = { [name]: '', PG_BIN: 'made-up' }; // PG_BIN is for db:local:start
      expect(messageOf(() => databaseUrls('staging', { ...env, ...others }))).toBe('accepted');
    },
  );

  it('check the certificate, whatever the URL says, and name every part', () => {
    const { ssl, ...parts } = connectionTo('X', `${STAGING}?sslmode=disable`, 'made-up CA');
    expect(ssl).toEqual({ rejectUnauthorized: true, ca: 'made-up CA' });
    expect(parts).toEqual({
      host: 'ep-made-up-staging-1.us-east-1.aws.neon.tech',
      port: 5432,
      user: 'u',
      password: 's3cret',
      database: 'app',
    });
    expect(connectionTo('X', direct(DEV).replace('s3cret', 'a%40b')).password).toBe('a@b');
  });

  it.each([
    'postgresql://h/x',
    'postgresql://u@h/x',
    'postgresql://u:p@h',
    'postgresql://u:%zz@h/x',
  ])('refuse an incomplete URL: %s', (url) =>
    expect(() => connectionTo('X', url)).toThrow(CopyError),
  );
});

describe('options', () => {
  it('write only with --apply', () => {
    expect(parseOptions(['--target', 'staging'])).toEqual({
      environment: 'staging',
      apply: false,
      replace: false,
    });
    expect(parseOptions(['--target=staging', '--apply', '--replace'])).toMatchObject({
      apply: true,
      replace: true,
    });
    expect(parseOptions(['--target=production', '--apply']).environment).toBe('production');
  });

  it('never replace production', () => {
    expect(messageOf(() => parseOptions(['--target=production', '--replace']))).toMatch(
      /^--replace .*staging/,
    );
  });

  it.each([[[]], [['--target', 'local']], [['--target']], [['--force']], [[direct(DEV)]]])(
    'refuse %j with the usage only',
    (args) => expect(messageOf(() => parseOptions(args))).toMatch(/^Usage: .*\[--replace\]$/),
  );
});

describe('repeated options', () => {
  it.each([
    [['--target=staging', '--target=production']],
    [['--target=staging', '--target', 'staging']],
    [['--target=staging', '--apply', '--apply']],
    [['--target=staging', '--replace', '--replace']],
  ])('are refused: %j', (args) =>
    expect(messageOf(() => parseOptions(args))).toMatch(/^Give each option once\. Usage: /),
  );
});

describe('the tables', () => {
  const inSchema = Object.values(schema).filter((value) => value instanceof PgTable);
  const nameOf = (table: PgTable) => {
    const { schema: schemaName = 'public', name } = getTableConfig(table);
    return `${schemaName}.${name}`;
  };

  it('are all copied, converted or deliberately left out, once each', () => {
    expect(inSchema.length).toBeGreaterThan(20);
    expect(ALL_TABLES.map(({ name }) => name).sort()).toEqual(inSchema.map(nameOf).sort());
  });

  it('are written parents first', () => {
    const order = WRITTEN_TABLES.map(({ name }) => name);
    for (const table of inSchema.filter((t) => order.includes(nameOf(t)))) {
      for (const key of getTableConfig(table).foreignKeys) {
        const parent = nameOf(key.reference().foreignTable as PgTable);
        expect(order.slice(0, order.indexOf(nameOf(table)))).toContain(parent);
      }
    }
  });

  const catalog: CatalogRow[] = TABLES.copied.flatMap(({ name, columns }) =>
    columns.map((c): CatalogRow => [name, c.name, c.type]),
  );
  it('must have exactly the known columns', () => {
    expect(differingTables(TABLES.copied, [...catalog].reverse())).toEqual([]);
    expect(differingTables(TABLES.copied, catalog.slice(1))).toEqual(['public.employers']);
    const extra: CatalogRow = ['public.roles', 'added_later', 'text'];
    expect(differingTables(TABLES.copied, [...catalog, extra])).toEqual(['public.roles']);
    const retyped = catalog.map((row): CatalogRow =>
      row[0] === 'public.interns' && row[1] === 'start_date' ? [row[0], row[1], 'date'] : row,
    );
    expect(differingTables(TABLES.copied, retyped)).toEqual(['public.interns']);
  });

  it('on the source must all be known', () => {
    expect(unknownTables([...catalog, ['public.identity_attempts', 'id', 'uuid']])).toEqual([]);
    expect(unknownTables([...catalog, ['auth.mfa_factors', 'id', 'uuid']])).toEqual([]);
    expect(unknownTables([['public.videos', 'id', 'uuid']])).toEqual(['public.videos']);
  });
});

describe('the checksum', () => {
  const rows = [
    ['a', null],
    ['b', '2026-01-02 03:04:05.123456+00'],
  ];
  it('ignores order and nothing else', () => {
    expect(checksum([...rows].reverse())).toBe(checksum(rows));
    for (const other of [
      [rows[0]!],
      [...rows, rows[0]!],
      [['a', ''], rows[1]!],
      [['a', 'null'], rows[1]!],
      [[null, 'a'], rows[1]!],
      [rows[0]!, ['b', '2026-01-02 03:04:05.123457+00']],
    ]) {
      expect(checksum(other), JSON.stringify(other)).not.toBe(checksum(rows));
    }
  });
});

describe('accounts', () => {
  const HASH = `$2a$10$${'a'.repeat(53)}`;
  const NOW = '2026-12-23 10:00:00.123456+00';
  const account = (over: Partial<SourceAccount> = {}): SourceAccount => ({
    id: '00000000-0000-4000-8000-000000000001',
    email: 'One@Example.com',
    password: HASH,
    confirmed: true,
    banned: false,
    deleted: false,
    sso: false,
    anonymous: false,
    hasProfile: true,
    createdAt: '2026-05-01 00:00:00.000001+00',
    updatedAt: '2026-05-02 00:00:00.000002+00',
    ...over,
  });
  const convert = (...accounts: SourceAccount[]) => {
    const { rows, ...counts } = convertAccounts(accounts, NOW);
    const user = rows['auth.users'][0]!;
    return { user, credentials: rows['auth.accounts'], counts };
  };

  it('keep their id, times and password, with the email in lower case', () => {
    const { user, credentials, counts } = convert(account());
    const { id, createdAt, updatedAt } = account();
    expect(user).toEqual([id, 'one@example.com', '', 'true', null, null, createdAt, updatedAt]);
    expect(credentials).toHaveLength(1);
    expect(credentials[0]!.slice(1, 4)).toEqual([id, id, 'credential']);
    expect(credentials[0]).toContain(HASH);
    expect(counts).toEqual({
      active: 1,
      invited: 0,
      deactivated: 0,
      unconfirmed: 0,
      undated: 0,
      unusableEmails: 0,
    });
  });

  it('are counted if their password is left behind because the email is unconfirmed', () => {
    const others = [
      account({ id: '2', email: 'two@example.com', confirmed: false }),
      account({ id: '3', email: 'three@example.com', confirmed: false, banned: true }),
      account({ id: '4', email: 'four@example.com', confirmed: false, password: '' }),
    ];
    expect(convert(account(), ...others).counts.unconfirmed).toBe(2);
  });

  it.each([
    ['no password', { password: null }],
    ['an empty password', { password: '' }],
    ['an unconfirmed email', { confirmed: false }],
  ])('are invited, with nothing to sign in with, if there is %s', (_name, over) => {
    const { user, credentials, counts } = convert(account(over));
    expect(user[3]).toBe('false');
    expect(credentials).toEqual([]);
    expect(counts.invited).toBe(1);
  });

  it.each([
    ['both times', { createdAt: null, updatedAt: null }, NOW, NOW],
    ['a creation time', { createdAt: null }, account().updatedAt, account().updatedAt],
    ['an update time', { updatedAt: null }, account().createdAt, account().createdAt],
  ])('get a time, and are counted, if they lack %s', (_name, over, created, updated) => {
    const { user, credentials, counts } = convert(account(over));
    expect(user.slice(6)).toEqual([created, updated]);
    expect(credentials[0]!.slice(-2)).toEqual([created, updated]);
    expect(counts).toMatchObject({ active: 1, undated: 1 });
  });

  it('are deactivated while banned, and keep their password', () => {
    const { user, credentials, counts } = convert(account({ banned: true }));
    expect(user[5]).toBe(NOW);
    expect(credentials).toHaveLength(1);
    expect(counts).toMatchObject({ active: 0, deactivated: 1 });
  });

  it.each([
    ['2 sharing an email', account({ email: 'ONE@example.com' })],
    ['1 with no email', account({ email: null })],
    ['1 with no email', account({ email: '' })],
    ['1 with no profile', account({ email: 'two@example.com', hasProfile: false })],
    ['1 deleted', account({ email: 'two@example.com', deleted: true })],
    ['1 using single sign-on', account({ email: 'two@example.com', sso: true })],
    ['1 anonymous', account({ email: 'two@example.com', anonymous: true })],
    ['1 with a password that is not bcrypt', account({ email: 'two@example.com', password: 'x' })],
  ])('stop the copy, with a count only: %s', (expected, second) => {
    const message = messageOf(() => convertAccounts([account(), second], NOW));
    expect(message).toContain(expected);
    expect(message).not.toMatch(/example|\$2a/i);
  });
});

describe('failures', () => {
  it.each([
    [{ code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND db.${DEV}.supabase.co` }, 'ENOTFOUND'],
    [{ code: '23505', message: 'x@example.com', constraint: 'made_up' }, 'made_up'],
    [{ message: 'timeout expired' }, 'timeout expired'],
    [new Error('x@example.com'), 'unexpected error'],
    ['x@example.com', 'unexpected error'],
    [undefined, 'unexpected error'],
  ])('are described without what they quote: %j', (err, expected) => {
    expect(describeFailure(err)).toContain(expected);
    expect(describeFailure(err)).not.toMatch(/example|supabase/);
  });
});

describe('npm run db:copy', () => {
  const argv = process.argv;
  const printed: string[] = [];
  const exit = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    printed.length = 0;
    Client.mockClear();
    exit.mockReset();
    vi.spyOn(process, 'exit').mockImplementation(exit as never);
    for (const method of ['log', 'error', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void printed.push(args.join(' ')));
    }
    vi.stubEnv('SOURCE_CA_FILE', undefined);
  });
  afterEach(() => {
    process.argv = argv;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock('../../scripts/copy-data');
  });
  async function run(args: string[], source?: string, target?: string) {
    vi.stubEnv('SOURCE_DATABASE_URL', source);
    vi.stubEnv('DATABASE_URL', target);
    process.argv = ['node', 'script', ...args];
    await import('../../scripts/copy-from-supabase');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(exit.mock.calls).toEqual([[1]]);
    expect(printed.join('\n')).not.toMatch(/s3cret|postgres\w*:|supabase\.co|neon\.tech|zdrx|ptnh/);
    return printed.join('\n');
  }

  it.each([
    ['no options', [], direct(DEV), STAGING],
    ['a URL as an option', [direct(DEV)], direct(DEV), STAGING],
    ['no URLs', ['--target=staging'], undefined, undefined],
    ['production into staging', ['--target=staging', '--apply'], direct(PROD), STAGING],
    ['staging into production', ['--target=production', '--apply'], direct(DEV), PRODUCTION],
    ['the wrong target', ['--target=staging', '--apply'], direct(DEV), PRODUCTION],
    ['the databases swapped', ['--target=staging', '--apply'], STAGING, direct(DEV)],
    ['a local target', ['--target=staging', '--apply'], direct(DEV), LOCAL],
    ['replacing production', ['--target=production', '--replace'], direct(PROD), PRODUCTION],
  ])('refuses %s before connecting', async (_name, args, source, target) => {
    await run(args, source, target);
    expect(Client).not.toHaveBeenCalled();
  });

  it('refuses a certificate file it cannot read', async () => {
    vi.stubEnv('SOURCE_CA_FILE', 'no-such-file.crt');
    expect(await run(['--target=staging'], direct(DEV), STAGING)).toContain('SOURCE_CA_FILE');
    expect(Client).not.toHaveBeenCalled();
  });

  it('refuses while PGOPTIONS is set', async () => {
    vi.stubEnv('PGOPTIONS', '-c made_up=1');
    expect(await run(['--target=staging'], direct(DEV), STAGING)).toContain('PGOPTIONS');
    expect(Client).not.toHaveBeenCalled();
  });

  it.each([
    ['staging', direct(DEV), `db.${DEV}.supabase.co`, STAGING],
    ['production', direct(PROD), `db.${PROD}.supabase.co`, PRODUCTION],
  ])('copies from Supabase to Neon for %s, not back', async (environment, source, host, target) => {
    const copyData = vi.fn().mockResolvedValue(undefined);
    vi.doMock('../../scripts/copy-data', () => ({ copyData }));
    vi.stubEnv('SOURCE_DATABASE_URL', source);
    vi.stubEnv('DATABASE_URL', target);
    process.argv = ['node', 'script', `--target=${environment}`];
    await import('../../scripts/copy-from-supabase');
    await vi.waitFor(() => expect(exit.mock.calls).toEqual([[0]]));
    const ssl = { rejectUnauthorized: true, ca: undefined };
    expect(copyData.mock.calls).toEqual([
      [
        expect.objectContaining({
          environment,
          source: expect.objectContaining({ host, ssl }),
          target: expect.objectContaining({ host: new URL(target).hostname, ssl }),
        }),
      ],
    ]);
  });

  it('goes on to connect, checking certificates, for the right pair', async () => {
    await run(['--target=staging'], direct(DEV), STAGING);
    expect(Client).toHaveBeenCalledTimes(1);
    expect(Client).toHaveBeenCalledWith(
      expect.objectContaining({ ssl: { rejectUnauthorized: true, ca: undefined } }),
    );
  });
});
