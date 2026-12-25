// The one server the browser tests and the screenshot scripts use: their own, on the checked
// local database, with no env files and no email. Never one that is already running: that may
// be `npm run dev`, which uses a cloud database.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { stripVTControlCharacters } from 'node:util';
import { databaseUrl } from './env';

// Not 5173, so `npm run dev` can stay open.
const PORT = 5273;
export const APP_URL = `http://localhost:${PORT}`;

export const server = {
  url: APP_URL,
  args: [
    'node_modules/@react-router/dev/bin.js',
    ...['dev', '.', '--config', 'tests/e2e/vite.config.ts', '--port', `${PORT}`, '--strictPort'],
  ],
};

// Added to the shell's variables, so every one the app reads is set here, if only to nothing.
// tests/guards/browser-tests.test.ts checks that none is missing.
export const serverEnv = {
  NODE_ENV: 'development',
  DATABASE_URL: databaseUrl,
  DATABASE_POOL_URL: databaseUrl,
  DATABASE_SERVICE_URL: '',
  BETTER_AUTH_SECRET: 'browser-tests-only-not-a-secret-1',
  SESSION_SECRET: 'browser-tests-only-not-a-secret-2',
  APP_URL,
  RESEND_API_KEY: '', // no email: the app shows links to the admin instead
  RESEND_FROM: '',
  SENTRY_DSN: '',
  SENTRY_ENVIRONMENT: '',
  SENTRY_FORCE: '',
  VERCEL_TARGET_ENV: '',
};

const isTaken = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ port, host });
    socket.once('error', () => resolve(false));
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
  });

/** Start the server for a script, and stop it when `run` ends, fails or is interrupted. */
export async function withServer(run: () => Promise<void>, { url, args } = server) {
  const port = Number(new URL(url).port);
  for (const host of ['127.0.0.1', '::1']) {
    if (await isTaken(port, host)) {
      throw new Error(`Port ${port} is already in use. Stop what is running there first.`);
    }
  }

  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...serverEnv },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const stopped = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const kill = () => void child.kill();
  const interrupt = () => process.exit(1); // which runs `kill`
  process.once('exit', kill).once('SIGINT', interrupt).once('SIGTERM', interrupt);
  try {
    // Wait for this server to say it is ready. An answer on the port could be another's.
    await new Promise<void>((resolve, reject) => {
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
        if (stripVTControlCharacters(output).includes(url)) resolve();
      });
      child.once('error', reject);
      void stopped.then(() => reject(new Error('The server stopped before it was ready.')));
    });
    await run();
  } finally {
    kill();
    await stopped;
    process.off('exit', kill).off('SIGINT', interrupt).off('SIGTERM', interrupt);
  }
}
