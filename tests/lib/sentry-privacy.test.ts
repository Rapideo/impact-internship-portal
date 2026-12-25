// Runs the app's real Sentry setup and entry.server behind a real HTTP server, and searches
// everything that would have been sent. A stand-in transport collects it: nothing leaves.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import type * as SentrySdk from '@sentry/react-router';
import { createRequestListener } from '@react-router/node';
import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import type { ServerBuild } from 'react-router';

const { sent } = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('@sentry/react-router', async (original) => {
  const sdk = await original<typeof SentrySdk>();
  const { createTransport } = await import('@sentry/core');
  return {
    ...sdk,
    init: (options: Parameters<typeof sdk.init>[0]) =>
      sdk.init({
        ...options,
        tracesSampleRate: 1,
        transport: (transportOptions: Parameters<typeof createTransport>[0]) =>
          createTransport(transportOptions, ({ body }) => {
            sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
            return Promise.resolve({ statusCode: 200 });
          }),
      }),
  };
});

// Built, not written out: reports include the source lines around each stack frame.
const secret = (name: string) => `sentinel-${name}`;
const SECRETS = {
  query: secret('query'),
  body: secret('body'),
  cookie: secret('cookie'),
  authorization: secret('authorization'),
  referer: secret('referer'),
  address: secret('address'),
  param: secret('param'),
  detail: secret('detail'),
  message: secret('message'),
  outgoing: secret('outgoing'),
  thrown: secret('thrown'),
};

function databaseError() {
  const cause = new pg.DatabaseError(`invalid input: "${SECRETS.message}"`, 1, 'error');
  Object.assign(cause, {
    code: '23505',
    constraint: 'made_up_unique',
    detail: `Key (email)=(${SECRETS.detail}) already exists.`,
  });
  return new DrizzleQueryError('update "t" set "x" = $1', [SECRETS.param], cause);
}

let Sentry: typeof SentrySdk;
let server: Server;
let origin: string;
/** The submitted form, if the SDK kept it. */
let keptBody: unknown = 'not asked';
let logged: { mock: { calls: unknown[][] } };

vi.setConfig({ hookTimeout: 30_000 }); // loads the app
const { debug } = console;
beforeAll(async () => {
  console.debug = () => {}; // before Sentry starts, so that it could wrap this

  vi.stubEnv('SENTRY_DSN', 'https://0123456789abcdef0123456789abcdef@sentry.example.invalid/1');
  vi.stubEnv('SENTRY_FORCE', '1');
  const entryServer = await import('~/entry.server'); // starts Sentry, as in the app
  Sentry = await import('@sentry/react-router');

  const failing = {
    default: () => null,
    loader: () => 'ok',
    action: async ({ request }: { request: Request }) => {
      await request.formData();
      const { sdkProcessingMetadata } = Sentry.getIsolationScope().getScopeData();
      keptBody = sdkProcessingMetadata.normalizedRequest?.data;
      // Leaves a breadcrumb and a span, as sending an email does.
      await fetch(`${origin}/elsewhere?key=${SECRETS.outgoing}`);
      console.debug('a log line', SECRETS.param);
      throw databaseError();
    },
  };
  const route = { id: 'page', path: 'auth/reset' };
  const build = {
    entry: { module: entryServer },
    routes: { page: { ...route, module: failing } },
    assets: {
      entry: { imports: [], module: '' },
      routes: { page: { ...route, module: '', hasLoader: true, hasAction: true } },
      url: '',
      version: '',
    },
    publicPath: '/',
    assetsBuildDirectory: '',
    future: {},
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'initial', manifestPath: '' },
  } as unknown as ServerBuild;
  const app = createRequestListener({ build, mode: 'production' });
  server = createServer((req, res) =>
    req.url?.startsWith('/elsewhere') ? res.end('ok') : void app(req, res),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000); // loading the SDK is slow on a busy machine
afterAll(async () => {
  server?.close();
  await Sentry?.close();
  vi.unstubAllEnvs();
  console.debug = debug;
});
beforeEach(async () => {
  await Sentry.flush(1000); // whatever the test before left
  sent.length = 0;
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  return () => void vi.restoreAllMocks();
});

const everythingSent = async (...expected: string[]) => {
  await vi.waitFor(async () => {
    await Sentry.flush(1000);
    for (const type of expected) expect(sent.join('\n')).toContain(`{"type":"${type}"`);
  });
  return sent.join('\n');
};
const expectNoSecrets = (text: string) => {
  for (const [name, value] of Object.entries(SECRETS)) expect(text, name).not.toContain(value);
};

const submitForm = (path: string) =>
  fetch(`${origin}${path}?token=${SECRETS.query}`, {
    method: 'POST',
    headers: {
      cookie: `session=${SECRETS.cookie}; plain=${SECRETS.cookie}`,
      authorization: `Bearer ${SECRETS.authorization}`,
      referer: `${origin}/auth/reset?token=${SECRETS.referer}`,
      'x-forwarded-for': SECRETS.address,
    },
    body: new URLSearchParams({ password: SECRETS.body, answers: SECRETS.body }),
  });

/** Errors that break code reading them, with a secret in what that code would see. */
const HOSTILE: [string, () => Error][] = [
  ['an undefined message', () => Object.assign(databaseError(), { message: undefined })],
  ['an object message', () => Object.assign(new Error(), { message: { a: SECRETS.message } })],
  ...['message', 'cause', 'other'].map((name): [string, () => Error] => [
    `a throwing \`${name}\` getter`,
    () =>
      Object.defineProperty(new Error('x'), name, {
        enumerable: true,
        get() {
          throw new Error(`GET /auth/reset?token=${SECRETS.query} ${SECRETS.message}`);
        },
      }),
  ]),
];

describe('when an error cannot be filtered', () => {
  /** Breadcrumbs a request leaves: one by the usual route, one that skips `beforeBreadcrumb`. */
  const leaveBreadcrumbs = (scope: SentrySdk.Scope) => {
    const address = `/auth/reset?token=${SECRETS.query}`;
    const crumb = { message: `GET ${address}`, data: { 'http.query': address } };
    Sentry.addBreadcrumb(crumb);
    scope.addBreadcrumb(crumb);
    scope.setTransactionName(address);
  };

  // Not the one whose message throws: the SDK fails on it for good, and can no longer flush.
  // The app's own errors go through `safeError` first.
  const accepted = HOSTILE.filter(([name]) => !name.includes('`message`'));
  it.each(accepted)('sends nothing private for %s', async (_name, make) => {
    Sentry.withIsolationScope((scope) => {
      leaveBreadcrumbs(scope);
      try {
        Sentry.captureException(make());
      } catch {
        // The SDK itself may fail to read it. What matters is what it sent.
      }
      Sentry.captureException(new Error('marker'));
    });
    const text = await everythingSent('event');
    expect(text).toContain('marker');
    expectNoSecrets(text);
  });

  it('sends a fixed event if the filter itself fails', async () => {
    Sentry.withIsolationScope((scope) => {
      leaveBreadcrumbs(scope);
      scope.addEventProcessor((event) =>
        Object.defineProperty(event, 'tags', {
          enumerable: true,
          get() {
            throw new Error(SECRETS.message);
          },
        }),
      );
      Sentry.captureException(new Error('x'));
    });
    expectNoSecrets(await everythingSent('event'));
  });

  it('cleans breadcrumbs as they are left, and withholds what it cannot read', () => {
    const { beforeBreadcrumb, beforeSend, beforeSendTransaction } =
      Sentry.getClient()!.getOptions();
    const address = `/auth/reset?token=${SECRETS.query}`;
    const clean = beforeBreadcrumb!({ message: address, data: { 'http.query': address } });
    expect(clean).toEqual({ message: '/auth/reset', data: {} });
    const unreadable = Object.defineProperty({}, 'message', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    expect(beforeBreadcrumb!(unreadable)).toBeNull();
    expect(beforeSendTransaction!(unreadable as never, {})).toBeNull();
    expect(beforeSend!(unreadable as never, {})).toEqual({
      type: undefined,
      event_id: undefined,
      level: 'error',
      message: expect.stringContaining('could not be made safe'),
    });
  });

  it.each(HOSTILE)('still handles %s from a route', async (_name, make) => {
    const { handleError } = await import('~/entry.server');
    const request = new Request('https://example.com/x');
    expect(() => handleError(make(), { request } as never)).not.toThrow();
    await vi.waitFor(() => expect(logged.mock.calls).toHaveLength(1));
    expectNoSecrets(inspect(logged.mock.calls, { depth: 10 }));
    expectNoSecrets(await everythingSent('event'));
  });
});

describe('an error nobody caught', () => {
  /** Runs `tests/lib/sentry-crash.ts`, which prints what it would send. */
  const run = (kind: string) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'tests/lib/sentry-crash.ts', kind], {
      encoding: 'utf8',
      timeout: 60_000,
    });

  it.each([
    ['exception', '23505'],
    ['two', '23505'],
    ['started twice', '23505'],
    ['unreadable', '[unreadable error]'],
    ['unprintable', 'could not be printed'],
    ['broken console', ''],
  ])(
    'stops the process after reporting: %s',
    (kind, printed) => {
      const { status, stdout, stderr } = run(kind);
      expect(status, stderr).toBe(1);
      expectNoSecrets(stdout + stderr);
      expect(stdout).toContain('"level":"fatal"');
      expect(stderr).toContain(printed);
    },
    90_000,
  );

  it.each([
    ['rejection', 'Postgres error 23505', '23505'],
    ['unprintable rejection', 'auto.node.onunhandledrejection', 'could not be printed'],
  ])(
    'is logged and reported, and the process goes on: %s',
    (kind, reported, printed) => {
      const { status, stdout, stderr } = run(kind);
      expect(status, stderr).toBe(0);
      expectNoSecrets(stdout + stderr);
      expect(stdout).toContain(reported);
      expect(stderr).toContain(printed);
    },
    90_000,
  );
});

describe('what reaches Sentry', () => {
  it.each(['/auth/reset', '/auth/reset.data'])(
    'reports a failed form on %s with nothing from the request',
    async (path) => {
      expect((await submitForm(path)).status).toBe(500);
      const text = await everythingSent('event', 'transaction');
      expectNoSecrets(text);
      // Still enough to find the problem.
      expect(text).toContain(path);
      expect(text).toContain('23505');
      expect(text).toContain('made_up_unique');
      expect(text).toContain('sentry-privacy.test.ts');
    },
  );

  it('never keeps the submitted form, even before filtering', async () => {
    await submitForm('/auth/reset');
    expect(keptBody).toBeUndefined();
  });

  it('logs that failure without the saved values', async () => {
    await submitForm('/auth/reset');
    await vi.waitFor(() => expect(logged.mock.calls.length).toBeGreaterThan(0));
    const text = inspect(logged.mock.calls, { depth: 10 });
    expectNoSecrets(text);
    expect(text).toContain('23505');
    expect(text).toContain('made_up_unique');
  });

  it('removes saved values from an error that skipped our error handler', async () => {
    Sentry.captureException(new Error('wrapped', { cause: databaseError() }));
    Sentry.captureException(databaseError());
    const text = await everythingSent('event');
    expectNoSecrets(text);
    expect(text).toContain('Postgres error 23505 on made_up_unique');
  });

  it('does not send the contents of a thrown object', async () => {
    Sentry.captureException({ answers: SECRETS.thrown });
    expectNoSecrets(await everythingSent('event'));
  });

  it('does not send the reason a query span failed', async () => {
    Sentry.startSpan({ name: 'parent' }, () =>
      Sentry.startSpan({ name: 'pg.query:INSERT' }, (span) =>
        span.setStatus({ code: 2, message: `invalid input: "${SECRETS.message}"` }),
      ),
    );
    const text = await everythingSent('transaction');
    expectNoSecrets(text);
    expect(text).toContain('pg.query:INSERT');
  });

  it('removes query strings from breadcrumbs, text and names', async () => {
    const address = `/auth/accept?token=${SECRETS.query}`;
    Sentry.withScope((scope) => {
      scope.addBreadcrumb({
        category: 'http',
        message: `GET ${address}`,
        data: { url: `https://example.com${address}`, 'http.query': `?token=${SECRETS.query}` },
      });
      scope.setTransactionName(`GET ${address}`);
      Sentry.captureException(new Error(`No response for "https://example.com${address}"`));
    });
    const text = await everythingSent('event');
    expectNoSecrets(text);
    expect(text).toContain('No response for \\"https://example.com/auth/accept\\"');
  });
});
