import { defineConfig, mergeConfig } from 'vite';
import appConfig from '../../vite.config';

/** The app's own configuration, for the server the browser tests start. */
export default mergeConfig(
  appConfig,
  defineConfig({
    envDir: false, // or it would read the cloud credentials `npm run dev` uses
    cacheDir: 'node_modules/.vite-e2e', // so that it can run beside `npm run dev`
    // Bundle only what React Router's plugin lists, at the start. Otherwise Vite bundles
    // again whenever a page brings in something new, and reloads the page a test is using.
    optimizeDeps: { noDiscovery: true },
  }),
);
