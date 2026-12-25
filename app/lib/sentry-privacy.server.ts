import * as Sentry from '@sentry/react-router';
import { safeError, savedValuesIn } from './safe-error';

/**
 * What Sentry may never receive: query strings (one-time links), request bodies (passwords and
 * assessment answers), cookies, headers, and values from database errors. Collection is off
 * wherever the SDK has a switch. Everything it sends is filtered as well, because it still puts
 * full addresses in spans and breadcrumbs.
 */

type InitOptions = Parameters<typeof Sentry.init>[0];
type Integration = Omit<ReturnType<typeof Sentry.httpIntegration>, 'name'> & { name: string };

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

/** For an error that reached Sentry without `safeError`. */
function hideSavedValues(event: Sentry.ErrorEvent, original: unknown): void {
  const clean = savedValuesIn(original);
  if (!clean) return;
  for (const exception of event.exception?.values ?? []) {
    exception.value = clean(exception.value);
  }
}

/** Runs a filter. If it fails, what it was given is never sent, nor is the reason. */
const orElse =
  <A extends unknown[], R>(filterIt: (...args: A) => R, fallback: (...args: A) => R) =>
  (...args: A): R => {
    try {
      return filterIt(...args);
    } catch {
      return fallback(...args);
    }
  };

const UNREPORTED = 'An error could not be made safe to report. See the server log.';

/**
 * If anything in the SDK's own handling of an event fails, it reports that failure without
 * calling `beforeSend`, with whatever the request had gathered. This reduces such a report to
 * fixed text. `beforeSendEvent` is the last step before every event is sent.
 */
const internalReports: Integration = {
  name: 'PrivateInternalReports',
  setup(client) {
    client.on('beforeSendEvent', (event, hint) => {
      if (!(hint?.data as { __sentry__?: boolean } | undefined)?.__sentry__) return;
      for (const key of Object.keys(event) as (keyof Sentry.Event)[]) {
        if (!['event_id', 'timestamp', 'platform', 'environment'].includes(key)) delete event[key];
      }
      event.level = 'error';
      event.message = UNREPORTED;
    });
  },
};

/** Prints an error. One can break even that, by how it says it should be shown. */
function print(...args: unknown[]): void {
  try {
    console.error(...args);
  } catch {
    try {
      console.error('An error could not be printed.');
    } catch {
      // The console itself is broken. Reporting and stopping matter more.
    }
  }
}

/**
 * In place of the SDK's two integrations for errors nobody caught, which print them in full and
 * fail on one they cannot read. As there, an uncaught exception ends the process once it is
 * reported, unless something else is listening for it, and an unhandled rejection does not.
 */
const uncaughtErrors: Integration = {
  name: 'SafeUncaughtErrors',
  setup() {
    const report = (err: unknown, type: string, level: 'fatal' | 'error') => {
      Sentry.captureException(safeError(err), {
        captureContext: { level },
        mechanism: { handled: false, type },
      });
    };

    let stopping = false;
    // Marked as the SDK marks its own, so that a second `Sentry.init` in the process does not
    // take this for someone else's listener, and the other way round.
    const onException = Object.assign(
      (err: unknown) => {
        report(err, 'auto.node.onuncaughtexception', 'fatal');
        const others = process
          .listeners('uncaughtException')
          .filter(
            (l) =>
              !(l as { _errorHandler?: boolean })._errorHandler &&
              l.name !== 'domainUncaughtExceptionClear',
          );
        if (others.length) return;
        print(safeError(err));
        if (stopping) return;
        stopping = true;
        const stop = () => process.exit(1);
        void Sentry.close(2000).then(stop, stop);
      },
      { _errorHandler: true },
    );
    process.on('uncaughtException', onException);

    process.on('unhandledRejection', (reason) => {
      if (safeError(reason).name === 'AbortError') return; // the SDK leaves these out too
      print('Unhandled rejection:', safeError(reason));
      report(reason, 'auto.node.onunhandledrejection', 'error');
    });
  },
};

const REPLACED = ['Console', 'Http', 'OnUncaughtException', 'OnUnhandledRejection'];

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
    ...defaults.filter(({ name }) => !REPLACED.includes(name)),
    // `httpBodies` does not stop this one from keeping what people submit.
    Sentry.httpIntegration({
      ignoreIncomingRequestBody: () => true,
      maxIncomingRequestBodySize: 'none',
    }),
    internalReports,
    uncaughtErrors,
  ],
  // On the way in too, so that nothing private is waiting in the SDK for the next error.
  beforeBreadcrumb: orElse(
    (breadcrumb: Sentry.Breadcrumb) => filter(breadcrumb) as Sentry.Breadcrumb | null,
    () => null,
  ),
  beforeSend: orElse(
    (event: Sentry.ErrorEvent, hint: Sentry.EventHint): Sentry.ErrorEvent | null => {
      hideSavedValues(event, hint.originalException);
      return filterEvent(event);
    },
    ({ event_id }) => ({ type: undefined, event_id, level: 'error', message: UNREPORTED }),
  ),
  beforeSendTransaction: orElse(
    (event: Parameters<NonNullable<InitOptions['beforeSendTransaction']>>[0]) =>
      filterEvent(event) as typeof event | null,
    () => null,
  ),
} satisfies InitOptions;
