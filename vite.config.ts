import { reactRouter } from '@react-router/dev/vite';
import { defineConfig, type Plugin } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';

// The packages the browser may run, and what they depend on. Everything else in node_modules
// is for the server.
const BROWSER_PACKAGES =
  /^(react|react-dom|scheduler|react-router|@react-router|cookie|set-cookie-parser)$/;

/** Stops the build if server code would reach the browser. */
export const noServerCode = (): Plugin => ({
  name: 'no-server-code',
  generateBundle(_options, bundle) {
    if (this.environment.name !== 'client') return;
    const found = Object.values(bundle)
      .flatMap((file) => (file.type === 'chunk' ? Object.entries(file.modules) : []))
      .filter(([, { renderedLength }]) => renderedLength > 0)
      .map(([id]) => id.replaceAll('\\', '/').split('?')[0]!)
      .filter((id) => {
        const [, name] = /.*\/node_modules\/(@?[^/]+)/.exec(id) ?? [];
        return name ? !BROWSER_PACKAGES.test(name) : /\.server\.|\/db\//.test(id);
      });
    if (found.length) this.error(`Server code in the browser bundle:\n${found.join('\n')}`);
  },
});

export default defineConfig({
  plugins: [reactRouter(), tsconfigPaths(), noServerCode()],
});
