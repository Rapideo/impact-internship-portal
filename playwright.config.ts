import { defineConfig, devices } from '@playwright/test';
import { APP_URL, server, serverEnv } from './tests/e2e/server';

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
    command: `node ${server.args.join(' ')}`,
    url: server.url,
    reuseExistingServer: false,
    timeout: 240_000, // the first start on a new checkout is slow
    env: serverEnv,
  },
});
