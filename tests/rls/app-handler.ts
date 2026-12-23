// The app's public pages behind React Router's real request handler: actual URLs, loaders,
// actions, rendered HTML and response headers, without building the app. The build plugin
// would load .env.local, so the parts it generates are put together here instead.
import { createElement } from 'react';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { createRequestHandler, Outlet, type ServerBuild } from 'react-router';
import * as entryServer from '../../app/entry.server';
import routeConfig from '../../app/routes';

const modules = import.meta.glob(
  ['../../app/routes/_public*.{ts,tsx}', '../../app/routes/sign-out.ts', '../../app/routes/$.tsx'],
  { eager: true },
);

type Route = { id: string; path?: string; index?: boolean; parentId?: string };
const routes: Record<string, Route & { module: unknown }> = {
  root: { id: 'root', path: '', module: { default: () => createElement(Outlet) } },
};
function addRoutes(entries: RouteConfigEntry[], parentId: string) {
  for (const { file, path, index, children } of entries) {
    // Signed-in pages keep their place in the route table but are not loaded.
    routes[file] = { id: file, path, index, parentId, module: modules[`../../app/${file}`] ?? {} };
    addRoutes(children ?? [], file);
  }
}
addRoutes(await routeConfig, 'root');

const manifestRoutes = Object.fromEntries(
  Object.values(routes).map(({ module, ...route }) => {
    const { loader, action } = module as Record<string, unknown>;
    return [route.id, { ...route, module: '', hasLoader: !!loader, hasAction: !!action }];
  }),
);

export const handleRequest = createRequestHandler(
  {
    entry: { module: entryServer },
    routes,
    assets: { entry: { imports: [], module: '' }, routes: manifestRoutes, url: '', version: '' },
    publicPath: '/',
    assetsBuildDirectory: '',
    future: {},
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'initial', manifestPath: '' },
  } as unknown as ServerBuild,
  'test',
);
