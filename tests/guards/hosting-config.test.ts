// What the hosts are told to do. Vercel's documentation does not say which value wins when two
// header rules, or a rule and the app, set the same header (only that the app's Cache-Control
// beats a rule's). So no page may depend on it: see the one-time link pages below.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { vercelPreset } from '@vercel/react-router/vite';
import * as entry from '~/entry.server';
import routeConfig from '../../app/routes';

const ROOT = join(__dirname, '..', '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

interface HeaderRule {
  source: string;
  missing?: { type: string; key: string }[];
  headers: { key: string; value: string }[];
}
const vercel = () =>
  JSON.parse(read('vercel.json')) as { regions: string[]; headers: HeaderRule[] };

/** Every header the rules set on a request, in order. Our `source`s are plain regexes. */
function rulesFor(address: string): [string, string][] {
  const { pathname, searchParams } = new URL(address, 'https://example.com');
  return vercel()
    .headers.filter(
      ({ source, missing = [] }) =>
        new RegExp(`^${source}$`).test(pathname) &&
        missing.every(({ type, key }) => type === 'query' && !searchParams.has(key)),
    )
    .flatMap(({ headers }) => headers.map(({ key, value }): [string, string] => [key, value]));
}

const LINK_PAGES = ['/auth/reset', '/auth/accept'].flatMap((page) =>
  ['', '/', '.data', '?token=x', '.data?token=x&_routes=y'].map((end) => page + end),
);
const OTHER_PAGES = ['/', '/login', '/auth/forgot', '/admin.data', '/assets/x.js', '/logo.svg'];
const SECURITY = { 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' };

describe('vercel.json', () => {
  it('runs functions next to the database', () => {
    expect(vercel().regions).toEqual(['iad1']);
  });

  it.each(OTHER_PAGES)('sends the security headers on %s', (page) => {
    expect(Object.fromEntries(rulesFor(page))).toEqual({
      ...SECURITY,
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
  });

  // Also covers the bare 400 and 500 replies that never reach entry.server.
  it.each(LINK_PAGES)('keeps the one-time link private on %s', (page) => {
    expect(Object.fromEntries(rulesFor(page))).toEqual({
      ...SECURITY,
      'Referrer-Policy': 'strict-origin',
      'Cache-Control': 'no-store',
    });
  });

  it('leaves the policy to the app where a link page is reached by an odd spelling', () => {
    for (const page of ['/Auth/Reset?token=x', '/auth/%72eset?token=x']) {
      expect(Object.fromEntries(rulesFor(page))).toEqual(SECURITY);
    }
  });

  it('never sets a header twice', () => {
    for (const page of [...LINK_PAGES, ...OTHER_PAGES]) {
      const names = rulesFor(page).map(([name]) => name);
      expect(names, page).toEqual([...new Set(names)]);
    }
  });
});

describe('netlify.toml', () => {
  it('skips every build, so the last deploy stays live', () => {
    // Netlify: exit code 0 stops the build, 1 continues it.
    expect(read('netlify.toml')).toMatch(/^\[build\]$[^[]*^\s*ignore = "exit 0"$/m);
  });

  it('is all that is left of Netlify in the build', () => {
    for (const file of ['package.json', 'vite.config.ts', 'react-router.config.ts']) {
      expect(read(file), file).not.toMatch(/netlify/i);
    }
  });
});

describe('Node', () => {
  it('is the same major version on Vercel, which reads package.json, and in CI', () => {
    const { engines } = JSON.parse(read('package.json')) as { engines: { node: string } };
    const major = /^(\d+)\.x$/.exec(engines.node)?.[1];
    expect(Number(major)).toBeGreaterThanOrEqual(22);
    const inCi = [...read('.github/workflows/ci.yml').matchAll(/node-version: '(\d+)'/g)];
    expect(new Set(inCi.map((match) => match[1]))).toEqual(new Set([major]));
  });

  it('is what every function runs on', () => {
    // A route can ask Vercel for the edge runtime, where `pg` and the pool helpers do not work.
    const routes = readdirSync(join(ROOT, 'app/routes')).filter((file) => /\.tsx?$/.test(file));
    for (const file of ['root.tsx', ...routes.map((route) => `routes/${route}`)]) {
      expect(read(`app/${file}`), file).not.toMatch(/runtime: ['"]edge/);
    }
  });
});

describe('the time limit', () => {
  /** The settings Vercel's preset gives the function behind each page: it names it after them. */
  async function functionSettings() {
    const { serverBundles } = await vercelPreset().reactRouterConfig!({
      reactRouterUserConfig: {},
    });
    type Branch = Parameters<NonNullable<typeof serverBundles>>[0]['branch'];
    const found: Record<string, unknown> = {};
    async function visit(entries: RouteConfigEntry[], above: Branch) {
      for (const { file, path, index, children } of entries) {
        const route = { id: file, path, index, file: join(ROOT, 'app', file) };
        const branch = [...above, route];
        if (children) await visit(children, branch);
        else {
          const name = await serverBundles!({ branch });
          const settings = Buffer.from(name.replace(/^nodejs_/, ''), 'base64url').toString();
          found[file] = JSON.parse(settings);
        }
      }
    }
    const root = { id: 'root', path: '', file: join(ROOT, 'app/root.tsx') };
    await visit(await routeConfig, [root]);
    return found;
  }

  // A stuck request holds a database connection until it is stopped. Vercel's default is 300.
  it('is 30 seconds for every page, all in one function', { timeout: 30_000 }, async () => {
    const pages = await functionSettings();
    expect(Object.keys(pages).length).toBeGreaterThan(40);
    for (const [page, settings] of Object.entries(pages)) {
      expect(settings, page).toEqual({ maxDuration: 30, runtime: 'nodejs' });
    }
  });
});

describe('the build', () => {
  it('runs in CI, for the browser bundle check', () => {
    const [, job] = /\n {2}lint-and-typecheck:\n([\s\S]*?)\n\n {2}\S/.exec(
      read('.github/workflows/ci.yml').replaceAll('\r', ''),
    )!;
    expect(job).toMatch(/^\s+- run: npm run build$/m);
  });

  it.each([
    ['none', []],
    ['two', ['a', 'b']],
  ])('is found by `npm start`, which says so if there are %s', (_name, folders) => {
    const dir = mkdtempSync(join(tmpdir(), 'start-'));
    for (const folder of folders) {
      mkdirSync(join(dir, 'build/server', folder), { recursive: true });
      writeFileSync(join(dir, 'build/server', folder, 'index.js'), '');
    }
    const options = { cwd: dir, encoding: 'utf8' } as const;
    const { status, stderr } = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts/start.mjs')],
      options,
    );
    rmSync(dir, { recursive: true });
    expect(status).toBe(1);
    expect(stderr).toMatch(/npm run build/);
    expect(stderr).not.toMatch(/\n\s+at /);
  });
});

describe('search engines', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** The headers of a page and of a data request. HEAD needs no page to render. */
  async function sent() {
    const url = 'https://example.com/login';
    const headRequest = new Request(url, { method: 'HEAD' });
    const context = {} as never;
    const page = await entry.default(headRequest, 200, new Headers(), context, context);
    const dataRequest = new Request(`${url}.data`);
    const data = await entry.handleDataRequest(new Response(), { request: dataRequest } as never);
    return [page as Response, data as Response].map((response) =>
      response.headers.get('X-Robots-Tag'),
    );
  }

  it.each(['staging', 'preview', 'development'])('are kept out of %s', async (name) => {
    vi.stubEnv('VERCEL_TARGET_ENV', name);
    expect(await sent()).toEqual(['noindex', 'noindex']);
  });

  it.each(['production', '', undefined])('are let in when it is %s', async (name) => {
    vi.stubEnv('VERCEL_TARGET_ENV', name);
    expect(await sent()).toEqual([null, null]);
  });
});

it('ignores what a Vercel build writes', () => {
  expect(read('.gitignore')).toMatch(/^\.vercel\r?$/m);
});
