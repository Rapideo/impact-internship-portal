import { defineConfig, devices } from '@playwright/test';
import { databaseUrl } from './tests/e2e/env';

// Not 5173, so `npm run dev` can stay open. That server is never used: it may be on a
// cloud database.
const PORT = 5273;
const APP_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  globalTeardown: './tests/e2e/teardown.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A test that only passes the second time has a problem worth seeing.
  retries: 0,
  // More would overload the single dev server.
  workers: process.env.CI ? 1 : 2,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: APP_URL,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npx react-router dev . --config tests/e2e/vite.config.ts --port ${PORT} --strictPort`,
    url: APP_URL,
    reuseExistingServer: false,
    timeout: 240_000, // the first start on a new checkout is slow
    // Added to the shell's variables, so every one the app reads is set here, if only to
    // nothing. tests/guards/browser-tests.test.ts checks that none is missing.
    env: {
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
    },
  },
});
