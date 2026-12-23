// Runs the app's real Sentry setup and entry.server behind a real HTTP server, and searches
// everything that would have been sent. A stand-in transport collects it: nothing leaves.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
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
