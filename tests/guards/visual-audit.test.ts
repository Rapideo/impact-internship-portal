// The screenshot scripts sign in to the app and save full pages into this public repo. They
// may only ever drive a server they started themselves, on the checked local database: one
// that is already running could be `npm run dev`, which uses a cloud database.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

vi.setConfig({ testTimeout: 30_000 }); // the tests start servers

// Imported per test: the module checks the database URL as it loads.
const withServer: typeof import('../e2e/server').withServer = async (...args) =>
  (await import('../e2e/server')).withServer(...args);

const LOCAL = 'postgresql://u:p@127.0.0.1:5434/x';
vi.mock('dotenv', () => ({ config: vi.fn() }));
for (const name of ['DATABASE_URL', 'DATABASE_POOL_URL']) vi.stubEnv(name, LOCAL);

const SCRIPTS = join(__dirname, '..', '..', 'scripts');
const scripts = readdirSync(SCRIPTS).filter((name) => name.startsWith('visual-audit-screenshots'));

describe('the screenshot scripts', () => {
  it('are all found', () => expect(scripts.length).toBeGreaterThan(0));

  it.each(scripts)('%s takes no server address from anywhere else', (name) => {
    const code = readFileSync(join(SCRIPTS, name), 'utf8');
    // The app's address comes from the shared module, and only while its server runs.
    expect(code).toMatch(/import \{ APP_URL, withServer \} from '\.\.\/tests\/e2e\/server';/);
    expect(code).toMatch(/^withServer\(main\)/m);
    expect(code.match(/\bmain\(/g)).toHaveLength(1); // its declaration
    expect(code).not.toMatch(/https?:|localhost|127\.0\.0\.1/);
    // Every setting it reads is a folder or a test account.
    const settings = [...code.matchAll(/process\.env\W+(\w+)/g)].map((match) => match[1]!);
    expect(settings.length).toBe(code.split('process.env').length - 1);
    for (const setting of settings) expect(setting).toMatch(/^(AUDIT_\w+_DIR|E2E_\w+)$/);
    // Every page it opens is built from that address, a file, or a `url` made from those.
    for (const [, address] of code.matchAll(/\.(?:goto|post|get)\(\s*([^,)]+)/g)) {
      expect(address).toMatch(/^(url$|`\$\{APP_URL\})/);
    }
  });
});

describe('withServer', () => {
  let other: Server | undefined;
  afterEach(() => other?.close());

  const freePort = async () => {
    const probe = createServer().listen(0, 'localhost');
    await new Promise((done) => probe.once('listening', done));
    const { port } = probe.address() as AddressInfo;
    await new Promise((done) => probe.close(done));
    return port;
  };
  /** A small stand-in that announces itself as the dev server does, and shows its variables. */
  const fake = (port: number, script?: string) => ({
    url: `http://localhost:${port}`,
    args: [
      '-e',
      script ??
        `require('http').createServer((q, r) => r.end(process.env.DATABASE_POOL_URL))
          .listen(${port}, 'localhost', () => console.log('Local: http://localhost:\\x1b[1m${port}\\x1b[22m/'))`,
    ],
  });
  const answers = (url: string) =>
    fetch(url).then(
      (response) => response.text(),
      () => null,
    );

  it('runs a server on the checked database, and stops it afterwards', async () => {
    const server = fake(await freePort());
    let during: string | null = null;
    await withServer(async () => void (during = await answers(server.url)), server);
    expect(during).toBe(LOCAL);
    expect(await answers(server.url)).toBeNull();
  });

  it('stops it after an error too', async () => {
    const server = fake(await freePort());
    const run = () => Promise.reject(new Error('no such page'));
    await expect(withServer(run, server)).rejects.toThrow('no such page');
    expect(await answers(server.url)).toBeNull();
  });

  it.each(['127.0.0.1', '::1'])('refuses when %s already has the port', async (host) => {
    const port = await freePort();
    other = createServer((_, response) => response.end('someone else')).listen(port, host);
    await new Promise((done) => other!.once('listening', done));
    const run = vi.fn();
    await expect(withServer(run, fake(port))).rejects.toThrow(`Port ${port} is already in use`);
    expect(run).not.toHaveBeenCalled();
  });

  it('reports a server that stops before it is ready', async () => {
    const run = vi.fn();
    const server = fake(await freePort(), 'process.exit(3)');
    await expect(withServer(run, server)).rejects.toThrow('stopped before it was ready');
    expect(run).not.toHaveBeenCalled();
  });
});
