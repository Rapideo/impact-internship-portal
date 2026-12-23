// In development the app runs on a local database or not at all: an old `.env.local` still holds
// the database with the testers' real data. A production build has nothing of this check in it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { build } from 'vite';

vi.setConfig({ testTimeout: 30_000 }); // loads the app's entry, or builds it

const LOCAL = 'postgresql://u:s3cret@127.0.0.1:5434/x';
const REMOTE = 'postgresql://u:s3cret@db.example.invalid/x';
const NAMES = ['DATABASE_URL', 'DATABASE_POOL_URL', 'DATABASE_SERVICE_URL'];

beforeEach(() => {
  vi.resetModules();
  for (const name of NAMES) vi.stubEnv(name, LOCAL);
});
afterEach(() => vi.unstubAllEnvs());

/** The module every request goes through, which the server loads before any page. */
const start = () => import('~/entry.server');

describe('in development', () => {
  it('the app starts on a local database', async () => {
    await expect(start()).resolves.toBeDefined();
  });

  it.each([undefined, ''])('a URL that is not set (%j) is no reason to refuse', async (nothing) => {
    vi.stubEnv('DATABASE_URL', nothing);
    vi.stubEnv('DATABASE_SERVICE_URL', nothing);
    await expect(start()).resolves.toBeDefined();
  });

  it.each(NAMES)('the app refuses to start if %s is not local', async (name) => {
    for (const url of [REMOTE, `${LOCAL}?host=db.example.invalid`, 'not a url with s3cret']) {
      vi.resetModules();
      vi.stubEnv(name, url);
      const failure = (await start().catch((err: unknown) => err)) as Error;
      expect(failure).toBeInstanceOf(Error);
      expect(failure.message).toContain(`${name} does not point at a local database`);
      expect(failure.message).toContain('npm run db:local:start');
      expect(failure.stack).not.toMatch(/s3cret|example\.invalid/);
    }
  });
});

describe('in a production build', () => {
  it('the app starts on any database', async () => {
    vi.stubEnv('DEV', false);
    for (const name of NAMES) vi.stubEnv(name, REMOTE);
    await expect(start()).resolves.toBeDefined();
  });

  it('nothing of the check is left', async () => {
    vi.stubEnv('NODE_ENV', 'production'); // Vitest sets `test`, which Vite would build with
    const result = await build({
      configFile: false,
      envDir: false,
      logLevel: 'silent',
      build: { write: false, ssr: 'app/entry.server.tsx' },
    });
    const files = (Array.isArray(result) ? result : [result]).flatMap((r) =>
      'output' in r ? r.output : [],
    );
    const code = files.map((file) => (file.type === 'chunk' ? file.code : '')).join('\n');
    expect(code).toContain('X-Robots-Tag'); // so this is the entry
    expect(code).not.toMatch(/local database|neon\.tech|host\.docker\.internal/);
  });
});
