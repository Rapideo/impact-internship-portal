// The build itself refuses server code in the browser bundle (`noServerCode` in vite.config.ts), so
// this only proves that the check notices it.
import { describe, it, expect, vi } from 'vitest';
import { build } from 'vite';
import { noServerCode } from '../../vite.config';

vi.setConfig({ testTimeout: 30_000 }); // every test runs a build

/** A small browser build with one page that imports `imported`. */
const bundle = (imported: string, code = `import * as x from '${imported}'; console.log(x);`) =>
  build({
    configFile: false,
    envDir: false,
    logLevel: 'silent',
    build: { write: false, rollupOptions: { input: 'virtual:page' } },
    plugins: [
      {
        name: 'page',
        resolveId: (id) => (id === 'virtual:page' ? id : undefined),
        load: (id) => (id === 'virtual:page' ? code : undefined),
      },
      noServerCode(),
    ],
  });

describe('the browser bundle', () => {
  it.each(['@vercel/functions', 'bcryptjs', 'drizzle-orm'])('may not contain %s', async (name) => {
    await expect(bundle(name)).rejects.toThrow(/Server code in the browser bundle.*node_modules/s);
  });

  it('may import what the build then removes', async () => {
    await bundle('drizzle-orm', "import { eq } from 'drizzle-orm'; console.log('page');");
  });

  it('may contain React Router', async () => {
    await bundle(
      'react-router',
      "import { matchPath } from 'react-router'; console.log(matchPath);",
    );
  });
});
