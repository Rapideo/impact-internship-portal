// The browser tests sign in, delete rows and create accounts, so on a developer's machine
// they must be unable to reach the cloud databases in `.env.local`, or to send email.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Vite, Playwright and the app's configuration load inside the tests: slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const dotenv = vi.hoisted(() => ({ config: vi.fn() }));
vi.mock('dotenv', () => dotenv);

const ROOT = join(__dirname, '..', '..');
const LOCAL = 'postgresql://u:p@127.0.0.1:5434/x';
const NAMES = ['DATABASE_URL', 'DATABASE_POOL_URL', 'DATABASE_SERVICE_URL'];

const loadConfig = async () => (await import('../../playwright.config')).default;
const webServer = async () => {
  const { webServer } = await loadConfig();
  if (!webServer || Array.isArray(webServer)) throw new Error('expected one web server');
  return webServer;
};

beforeEach(() => {
  vi.resetModules();
  dotenv.config.mockReset();
  NAMES.forEach((name) => vi.stubEnv(name, LOCAL));
});
afterEach(() => vi.unstubAllEnvs());

const files = (dir: string) => readdirSync(join(ROOT, dir)).map((name) => `${dir}/${name}`);
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

describe('the shared env loader', () => {
  it('reads .env.test.local, then .env.test, and nothing else', async () => {
    await loadConfig();
    expect(dotenv.config.mock.calls.length).toBeGreaterThan(0);
    for (const call of dotenv.config.mock.calls) {
      expect(call).toEqual([{ path: ['.env.test.local', '.env.test'] }]);
    }
  });

  it('refuses when DATABASE_URL is missing', async () => {
    vi.stubEnv('DATABASE_URL', undefined);
    await expect(loadConfig()).rejects.toThrow('DATABASE_URL is not set');
  });

  it.each(NAMES)('refuses a %s that is not local, without printing it', async (name) => {
    for (const url of ['postgresql://u:s3cret@db.example.invalid/x', `${LOCAL}?host=s3cret`]) {
      vi.resetModules();
      vi.stubEnv(name, url);
      const error = await loadConfig().catch((err: Error) => err);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(`${name} does not point at a local database`);
      expect((error as Error).message).not.toMatch(/s3cret|invalid/);
    }
  });

  it('is the only way the browser tests and screenshot scripts read env files', () => {
    const users = [
      'playwright.config.ts',
      ...files('tests/e2e').filter((file) => !file.endsWith('/env.ts')),
      ...files('scripts').filter((file) => file.includes('visual-audit')),
    ];
    for (const file of users) {
      const code = read(file);
      expect(code, file).not.toMatch(/dotenv|\.env\.local/);
      if (/process\.env|postgres/.test(code)) {
        expect(code, file).toMatch(/from '\.\.?\/(tests\/e2e\/)?(support|env|server)'/);
      }
    }
  });
});

describe('the web server the browser tests start', () => {
  it('is always its own, on a port `npm run dev` does not use', async () => {
    const { reuseExistingServer, url, command } = await webServer();
    expect(reuseExistingServer).toBe(false);
    const { port } = new URL(url!);
    expect(port).not.toBe('5173');
    expect(command).toContain(`--port ${port} --strictPort`);
  });

  it('reads no env files', async () => {
    expect((await webServer()).command).toContain('--config tests/e2e/vite.config.ts');
    const { default: viteConfig } = await import('../e2e/vite.config');
    expect(viteConfig).toMatchObject({ envDir: false });
  });

  // Whatever the shell has set reaches the server too, unless it is replaced here.
  it('is given its own value for every variable the app reads', async () => {
    const env = (await webServer()).env!;
    const sources = readdirSync(join(ROOT, 'app'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(ts|tsx|mjs)$/.test(file))
      .map((file) => read(`app/${file}`));
    const names = sources.flatMap((source) => [
      ...[...source.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]!),
      ...[...source.matchAll(/name: '([A-Z_]+)', required:/g)].map((m) => m[1]!),
    ]);
    expect(names).toContain('DATABASE_POOL_URL');
    expect(names).toContain('SESSION_SECRET');
    expect(Object.keys(env)).toEqual(expect.arrayContaining([...new Set(names)]));
  });

  it('uses the checked database for everything, and cannot send email', async () => {
    vi.stubEnv('DATABASE_POOL_URL', `${LOCAL}-other`);
    vi.stubEnv('RESEND_API_KEY', 'from-the-shell');
    vi.stubEnv('RESEND_FROM', 'from-the-shell');
    const { env, url } = await webServer();
    expect(env).toMatchObject({
      DATABASE_URL: LOCAL,
      DATABASE_POOL_URL: LOCAL,
      DATABASE_SERVICE_URL: '',
      RESEND_API_KEY: '',
      RESEND_FROM: '',
      SENTRY_DSN: '',
      APP_URL: url,
    });
  });
});
