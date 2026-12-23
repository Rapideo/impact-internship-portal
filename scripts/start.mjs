// `npm start`: serves the last build. Vercel's preset puts the server in a folder named after its
// settings, so look for it.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SERVER = join('build', 'server');
const builds = existsSync(SERVER)
  ? readdirSync(SERVER)
      .map((folder) => join(SERVER, folder, 'index.js'))
      .filter((file) => existsSync(file))
  : [];

if (builds.length === 1) {
  process.argv[2] = builds[0];
  await import(new URL('../node_modules/@react-router/serve/bin.js', import.meta.url).href);
} else {
  const found = builds.length ? `Found ${builds.length} server builds` : 'Found no server build';
  console.error(`${found} in ${SERVER}. Delete the build folder, then run: npm run build`);
  process.exitCode = 1;
}
