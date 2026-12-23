// Every script that opens a database must check where it points first, through
// `assertTarget`. Each one is really loaded here, with that check made to refuse and with
// env files, the database driver and the account code replaced, so nothing can connect.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { DatabaseTarget } from '../../db/environments';

// The first load of each script can be slow while other test files run.
vi.setConfig({ testTimeout: 30_000 });

const mocks = vi.hoisted(() => ({
  assertTarget: vi.fn(),
  connect: vi.fn(),
  createAccount: vi.fn(),
}));
vi.mock('dotenv', () => ({ config: vi.fn() }));
vi.mock('postgres', () => ({ default: mocks.connect }));
vi.mock('../../app/lib/users.server', () => ({ createAccountWithPassword: mocks.createAccount }));
vi.mock('../../db/environments', async (original) => ({
  ...(await original<object>()),
  assertTarget: mocks.assertTarget,
}));

const url = (name: string) => `postgresql://u:s3cret@${name}.example.invalid/x`;
const argv = process.argv;
let exit: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  mocks.connect.mockReset().mockImplementation(() => {
    throw new Error('connected');
  });
  mocks.createAccount.mockReset();
  mocks.assertTarget.mockReset().mockImplementation((_, __, name = 'DATABASE_URL') => {
    throw new Error(`refused ${name}`);
  });
  vi.stubEnv('DATABASE_URL', url('direct'));
  vi.stubEnv('DATABASE_POOL_URL', url('pooled'));
  vi.stubEnv('PROD_DATABASE_URL', undefined);
  exit = vi.fn();
  vi.spyOn(process, 'exit').mockImplementation(exit as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Load a script as its npm command would, and wait until it has thrown or exited. */
async function run(load: () => Promise<unknown>, args: string[] = []) {
  process.argv = ['node', 'script', ...args];
  await load().catch(() => exit(1));
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
}

const SEED: DatabaseTarget[] = ['local', 'staging'];
const KNOWN: DatabaseTarget[] = ['local', 'staging', 'production'];

describe('database scripts check their target before connecting', () => {
  it.each([
    ['db:seed', () => import('../../db/seed'), SEED],
    ['db:seed:demo', () => import('../../db/seed-demo'), SEED],
    ['db:seed-prod', () => import('../../db/seed-prod'), ['production']],
    ['db:apply-policies', () => import('../../db/apply-policies'), KNOWN],
  ])('%s', async (_, load, allowed) => {
    await run(load);
    const [checked, targets] = mocks.assertTarget.mock.calls[0]!;
    expect([checked, targets]).toEqual([url('direct'), allowed]);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('db:seed-prod checks PROD_DATABASE_URL when that is the one it will use', async () => {
    vi.stubEnv('PROD_DATABASE_URL', url('prod'));
    await run(() => import('../../db/seed-prod'));
    expect(mocks.assertTarget.mock.calls).toEqual([
      [url('prod'), ['production'], 'PROD_DATABASE_URL'],
    ]);
  });

  it('admin:create checks the pooled URL, which is the one the app code uses', async () => {
    const load = () => import('../../scripts/create-admin');
    await run(load, ['--email=a@example.com', '--password=Made-Up-Passw0rd']);
    expect(mocks.assertTarget.mock.calls).toEqual([[url('pooled'), KNOWN, 'DATABASE_POOL_URL']]);
    expect(mocks.createAccount).not.toHaveBeenCalled();
  });
});

describe('drizzle-kit', () => {
  const load = () => import('../../drizzle.config');

  it.each(['migrate', 'push', 'studio', 'anything-else'])('%s checks its target', async (cmd) => {
    process.argv = ['node', 'drizzle-kit', cmd];
    await expect(load()).rejects.toThrow('refused DATABASE_URL');
    expect(mocks.assertTarget).toHaveBeenCalledWith(url('direct'), KNOWN);
  });

  it('generate works with no database, and is given none', async () => {
    process.argv = ['node', 'drizzle-kit', 'generate'];
    vi.stubEnv('DATABASE_URL', undefined);
    const { default: config } = await load();
    expect(config).toMatchObject({ schema: './db/schema.ts', out: './db/migrations' });
    expect(config).not.toHaveProperty('dbCredentials');

    vi.resetModules();
    vi.stubEnv('DATABASE_URL', url('direct'));
    expect((await load()).default).not.toHaveProperty('dbCredentials');
    expect(mocks.assertTarget).not.toHaveBeenCalled();
  });
});

describe('the RLS suite’s guard', () => {
  const load = () => import('../rls/setup.rls');
  const LOCAL = 'postgresql://u:p@127.0.0.1:5434/x';
  const NAMES = ['DATABASE_URL', 'DATABASE_POOL_URL', 'DATABASE_SERVICE_URL'];
  beforeEach(() => NAMES.forEach((name) => vi.stubEnv(name, LOCAL)));

  it('accepts local databases', async () => {
    await expect(load()).resolves.toBeDefined();
  });

  it('refuses when DATABASE_URL is missing', async () => {
    vi.stubEnv('DATABASE_URL', undefined);
    await expect(load()).rejects.toThrow('DATABASE_URL is not set');
  });

  it.each(NAMES)('refuses a %s that is not local, or only looks it', async (name) => {
    for (const other of [url('remote'), `${LOCAL}?host=db.example.invalid`, 'not a url']) {
      vi.resetModules();
      vi.stubEnv(name, other);
      await expect(load()).rejects.toThrow(`${name} does not point at a local database`);
    }
  });
});
