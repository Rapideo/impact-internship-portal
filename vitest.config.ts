import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/**/*.{test,spec}.{ts,tsx}'],
          exclude: ['tests/e2e/**', 'tests/rls/**', 'tests/components/**', 'node_modules/**'],
          setupFiles: ['./tests/setup.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['tests/components/**/*.{test,spec}.{ts,tsx}'],
          setupFiles: ['./tests/setup.ts', './tests/setup.dom.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'rls',
          environment: 'node',
          include: ['tests/rls/**/*.test.ts'],
          // Hard locality guard: must run before any RLS test file connects.
          // Throws unless DATABASE_URL resolves to a local host. See
          // tests/rls/setup.rls.ts for why this exists.
          setupFiles: ['./tests/rls/setup.rls.ts'],
          // These files share one database, so they run one at a time. Vitest ignores
          // `fileParallelism` in a project; `singleFork` is what a project can set. Vitest
          // also finishes every other project's files first.
          pool: 'forks',
          poolOptions: { forks: { singleFork: true } },
          testTimeout: 15_000, // real password hashing, on a database that may be busy
        },
      },
    ],
  },
});
