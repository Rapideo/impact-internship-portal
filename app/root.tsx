import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from 'react-router';
import type { Route } from './+types/root';
import './styles/tokens.css';
import './styles/global.css';
import adminCss from './styles/admin.css?url';
import authCss from './styles/auth.css?url';
import employerShellCss from './styles/employer-shell.css?url';
import reportsCss from './styles/reports.css?url';

/**
 * Read by Vercel's preset when it builds; every page inherits it. Seconds until Vercel stops a
 * stuck request, which holds a database connection until then. Keep it above the
 * `statement_timeout` of the database login (docs/deployment.md).
 */
export const config = { maxDuration: 30 };

export const links: Route.LinksFunction = () => [
  { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
  { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossOrigin: 'anonymous' },
  // Brand typefaces per spec §1.2 + SP7 Phase A decision 4 (Latin subset).
  // Single combined request is faster than per-family URLs; CSS2 auto-serves
  // unicode-range-subsetted faces so browsers only download glyphs they use.
  {
    rel: 'stylesheet',
    href: 'https://fonts.googleapis.com/css2?family=Archivo+Black&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600;700&subset=latin&display=swap',
  },
  { rel: 'stylesheet', href: adminCss },
  { rel: 'stylesheet', href: authCss },
  { rel: 'stylesheet', href: employerShellCss },
  { rel: 'stylesheet', href: reportsCss },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = 'Something went wrong';
  let details = 'An unexpected error occurred.';
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? 'Not found' : `Error ${error.status}`;
    details =
      error.status === 404 ? 'The page you requested does not exist.' : error.statusText || details;
  } else if (import.meta.env.DEV && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="error-page">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && <pre>{stack}</pre>}
    </main>
  );
}
