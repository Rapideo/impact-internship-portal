// The app's pages behind React Router's real request handler: actual URLs, loaders,
// actions, rendered HTML and response headers, without building the app. The build plugin
// would load .env.local, so the parts it generates are put together here instead.
import { createElement } from 'react';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { createRequestHandler, Outlet, type ServerBuild } from 'react-router';
import * as entryServer from '../../app/entry.server';
import routeConfig from '../../app/routes';

const modules = import.meta.glob('../../app/routes/*.{ts,tsx}', { eager: true });

type Route = { id: string; path?: string; index?: boolean; parentId?: string };
/** Every route by id, which is its file under app/. */
export const routes: Record<string, Route & { module: Record<string, unknown> }> = {
  root: { id: 'root', path: '', module: { default: () => createElement(Outlet) } },
};
function addRoutes(entries: RouteConfigEntry[], parentId: string) {
  for (const { file, path, index, children } of entries) {
    const module = modules[`../../app/${file}`] as Record<string, unknown>;
    routes[file] = { id: file, path, index, parentId, module };
    addRoutes(children ?? [], file);
  }
}
addRoutes(await routeConfig, 'root');

const manifestRoutes = Object.fromEntries(
  Object.values(routes).map(({ module, ...route }) => {
    const { loader, action } = module;
    return [route.id, { ...route, module: '', hasLoader: !!loader, hasAction: !!action }];
  }),
);

const handleRequest = createRequestHandler(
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

let nextIp = 1;
export interface VisitOptions {
  cookie?: string;
  ip?: string;
  method?: string;
  /** What a form POST claims to come from. Defaults to this site, as a browser sends. */
  origin?: string;
}
/** Each request comes from its own address unless one is given. */
export async function visit(
  path: string,
  form?: Record<string, string>,
  options: VisitOptions = {},
) {
  const response = await handleRequest(
    new Request(`http://localhost:5173${path}`, {
      method: options.method ?? (form ? 'POST' : 'GET'),
      headers: {
        'x-vercel-forwarded-for': options.ip ?? `192.0.2.${nextIp++}`,
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(form ? { origin: options.origin ?? 'http://localhost:5173' } : {}),
      },
      ...(form ? { body: new URLSearchParams(form) } : {}),
    }),
  );
  return {
    status: response.status,
    headers: response.headers,
    location: response.headers.get('Location'),
    cookies: response.headers.getSetCookie(),
    html: await response.text(),
  };
}
export type Page = Awaited<ReturnType<typeof visit>>;

export const alertIn = (page: Page) => /role="alert"[^>]*>([^<]*)</.exec(page.html)?.[1];

/** What the browser would send next. A later cookie of the same name replaces an earlier one. */
export const cookieFrom = (page: Page) =>
  [...new Map(page.cookies.map((c) => c.split(';')[0]!.split('=') as [string, string]))]
    .map((pair) => pair.join('='))
    .join('; ');
