import { databaseTarget } from '../../db/environments';

// Loaded by `entry.server.tsx` before anything else of the app, so in development nothing runs
// on a database that is not local. An old `.env.local` still holds the testers' real data.
// `import.meta.env.DEV` is replaced when building, which leaves nothing of this in a build.
if (import.meta.env.DEV) {
  for (const name of ['DATABASE_URL', 'DATABASE_POOL_URL', 'DATABASE_SERVICE_URL']) {
    const url = process.env[name];
    if (url && databaseTarget(url) !== 'local') {
      throw new Error(
        `${name} does not point at a local database, and the development server only runs on one. ` +
          'Run `npm run db:local:start` and use the URLs in .env.test.local. See README.md.',
      );
    }
  }
}
