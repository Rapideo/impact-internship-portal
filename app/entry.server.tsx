// Sentry server instrumentation must load BEFORE any other module so it can
// patch Node's HTTP / fs / etc. for transaction tracing. `instrument.server`
// is a no-op when SENTRY_DSN is unset, so the import is safe in every
// environment (dev, CI, preview, production-without-Sentry).
import './instrument.server.mjs';
import './lib/dev-database.server'; // then this, before anything can open a database
import * as Sentry from '@sentry/react-router';

import { PassThrough } from 'node:stream';

import type {
  AppLoadContext,
  EntryContext,
  HandleDataRequestFunction,
  HandleErrorFunction,
} from 'react-router';
import { createReadableStreamFromReadable } from '@react-router/node';
import { isRouteErrorResponse, ServerRouter } from 'react-router';
import { isbot } from 'isbot';
import type { RenderToPipeableStreamOptions } from 'react-dom/server';
import { renderToPipeableStream } from 'react-dom/server';
import { protectLinkPage } from './lib/link-page.server';
import { safeError } from './lib/safe-error';

export const streamTimeout = 5_000;

/**
 * Called for every page and data response, errors included. A route's own headers would not do:
 * React Router passes on only cookies from an action, and drops the rest if a loader fails.
 */
function keepPrivate(request: Request, headers: Headers): void {
  protectLinkPage(request, headers);
  // The reply to a form can hold a one-time link for an admin to pass on.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Cache-Control', 'no-store');
  }
}

/** Keep every copy but production out of search results. Staging opens without a login. */
function hideFromSearch(headers: Headers): void {
  const environment = process.env.VERCEL_TARGET_ENV;
  if (environment && environment !== 'production') headers.set('X-Robots-Tag', 'noindex');
}

// Report loader/action/render errors to Sentry via React Router's handleError
// hook. Without this, Sentry.init() alone does NOT capture route-level errors
// (the 500s that matter). When SENTRY_DSN is unset, Sentry.init() never ran so
// captureException is inert — safe in dev/CI/preview. `logErrors` preserves the
// console output that the host's function logs rely on.
const reportError = Sentry.createSentryHandleError({ logErrors: true });
export const handleError: HandleErrorFunction = (error, args) => {
  void reportError(safeError(underlyingError(error)), args);
};

/** For a page that does not exist and the like, React Router wraps the error that says which. */
function underlyingError(error: unknown): unknown {
  try {
    return (isRouteErrorResponse(error) && 'error' in error && error.error) || error;
  } catch {
    return error;
  }
}

/** The requests the browser makes for data once the app is running. */
export const handleDataRequest: HandleDataRequestFunction = (response, { request }) => {
  keepPrivate(request, response.headers);
  hideFromSearch(response.headers);
  return response;
};

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: AppLoadContext,
  // If you have middleware enabled:
  // loadContext: RouterContextProvider
) {
  keepPrivate(request, responseHeaders);
  hideFromSearch(responseHeaders);

  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === 'HEAD') {
    return new Response(null, {
      status: responseStatusCode,
      headers: responseHeaders,
    });
  }

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    const userAgent = request.headers.get('user-agent');

    // Ensure requests from bots and SPA Mode renders wait for all content to load before responding
    // https://react.dev/reference/react-dom/server/renderToPipeableStream#waiting-for-all-content-to-load-for-crawlers-and-static-generation
    const readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode ? 'onAllReady' : 'onShellReady';

    // Abort the rendering stream after the `streamTimeout` so it has time to
    // flush down the rejected boundaries
    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => abort(),
      streamTimeout + 1000,
    );

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} />,
      {
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough({
            final(callback) {
              // Clear the timeout to prevent retaining the closure and memory leak
              clearTimeout(timeoutId);
              timeoutId = undefined;
              callback();
            },
          });
          const stream = createReadableStreamFromReadable(body);

          responseHeaders.set('Content-Type', 'text/html');

          pipe(body);

          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            }),
          );
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          // Log streaming rendering errors from inside the shell.  Don't log
          // errors encountered during initial shell rendering since they'll
          // reject and get logged in handleDocumentRequest.
          if (shellRendered) {
            console.error(safeError(error));
          }
        },
      },
    );
  });
}
