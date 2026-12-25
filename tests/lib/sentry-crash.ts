// Not a test: sentry-privacy.test.ts runs this to see a process fail. It has the app's Sentry
// settings, and prints what would be sent.
import { inspect } from 'node:util';
import * as Sentry from '@sentry/react-router';
import { createTransport } from '@sentry/core';
import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import { sentryPrivacy } from '../../app/lib/sentry-privacy.server';

const kind = process.argv[2];
const start = () =>
  Sentry.init({
    ...sentryPrivacy,
    dsn: 'https://0123456789abcdef0123456789abcdef@sentry.example.invalid/1',
    transport: (options: Parameters<typeof createTransport>[0]) =>
      createTransport(options, async ({ body }) => {
        // Slow, so that leaving without waiting for it would show.
        await new Promise((resolve) => setTimeout(resolve, 300));
        console.log(typeof body === 'string' ? body : new TextDecoder().decode(body));
        return { statusCode: 200 };
      }),
  });
start();
if (kind === 'started twice') start();

const secret = (name: string) => `sentinel-${name}`; // see sentry-privacy.test.ts
const databaseError = () =>
  new DrizzleQueryError(
    'update "t" set "x" = $1',
    [secret('param')],
    Object.assign(new pg.DatabaseError(`invalid: "${secret('message')}"`, 1, 'error'), {
      code: '23505',
      detail: `Key (email)=(${secret('detail')}) already exists.`,
    }),
  );
const fail = (err: unknown) =>
  void setImmediate(() => {
    throw err;
  });

const unprintable = () =>
  Object.assign(new Error('x'), {
    [inspect.custom]() {
      throw new Error(secret('message'));
    },
  });

if (kind === 'rejection') void Promise.reject(databaseError());
else if (kind === 'unprintable rejection') void Promise.reject(unprintable());
else if (kind === 'unprintable') fail(unprintable());
else if (kind === 'broken console') {
  console.error = () => {
    throw new Error('closed');
  };
  fail(databaseError());
} else if (kind === 'unreadable') {
  fail(
    Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error(secret('message'));
      },
    }),
  );
} else {
  fail(databaseError());
  if (kind === 'two') fail(databaseError()); // while the first is being sent
}
setTimeout(() => {}, 1500); // stay up until it has all happened
