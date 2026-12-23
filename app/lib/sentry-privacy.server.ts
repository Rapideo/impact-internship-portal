import * as Sentry from '@sentry/react-router';
import { safeError, safeMessage } from './safe-error';

/**
 * What Sentry may never receive: query strings (one-time links), request bodies (passwords and
 * assessment answers), cookies, headers, and values from database errors. Collection is off
 * wherever the SDK has a switch. Everything it sends is filtered as well, because it still puts
 * full addresses in spans and breadcrumbs.
 */

/** `path?query` or `path#fragment`, inside any text. */
const ADDRESS_TAIL = /(\/[^\s"'<>?#]*)[?#][^\s"'<>]*/g;

const DROPPED_KEYS =
  /^(query_string|cookies|(url|http)\.(query|fragment)|http\.client_ip|http\.(request|response)\.(header|body)(\..*)?)$/;

function filter(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(ADDRESS_TAIL, '$1');
  if (Array.isArray(value)) return value.map(filter);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name]) => !DROPPED_KEYS.test(name))
      .map(([name, item]) => [name, filter(item)]),
  );
}

function filterEvent<E extends Sentry.Event>(event: E): E {
  // `sdkProcessingMetadata` holds live objects and is never sent. `extra` is not used here;
  // the SDK puts whole thrown objects in it.
  const { sdkProcessingMetadata, extra: _extra, request, ...rest } = event;
  return {
    ...(filter(rest) as E),
    ...(request && { request: filter({ method: request.method, url: request.url }) }),
    sdkProcessingMetadata,
  };
}

/** Every error in a `cause` chain, with the ones an AggregateError holds. */
function flatten(err: unknown, depth = 0): Error[] {
  if (!(err instanceof Error) || depth > 5) return [];
  const errors = 'errors' in err && Array.isArray(err.errors) ? err.errors : [];
  return [err, ...[err.cause, ...errors].flatMap((e) => flatten(e, depth + 1))];
}

/** For an error that reached Sentry without `safeError`, such as an unhandled rejection. */
function hideSavedValues(event: Sentry.ErrorEvent, original: unknown): void {
  if (safeError(original) === original) return;
  const errors = flatten(original);
  for (const exception of event.exception?.values ?? []) {
    const match = errors.find((err) => err.message === exception.value);
    exception.value = match ? safeMessage(match) : '[removed]';
  }
}

export const sentryPrivacy = {
  // Setting any of these turns the rest on, so each one is listed.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    stackFrameVariables: false,
  },
  integrations: (defaults) => [
    // Console would attach everything logged, and the arguments, to the next error.
    ...defaults.filter(({ name }) => !['Console', 'Http', 'OnUnhandledRejection'].includes(name)),
    // `httpBodies` does not stop this one from keeping what people submit.
    Sentry.httpIntegration({
      ignoreIncomingRequestBody: () => true,
      maxIncomingRequestBodySize: 'none',
    }),
    // By default it also prints the error, in full. It is still reported.
    Sentry.onUnhandledRejectionIntegration({ mode: 'none' }),
  ],
  beforeSend: (event, hint) => {
    hideSavedValues(event, hint.originalException);
    return filterEvent(event);
  },
  beforeSendTransaction: (event) => filterEvent(event),
} satisfies Parameters<typeof Sentry.init>[0];
