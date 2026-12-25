// Sentry server instrumentation — loads BEFORE any other app code via
// react-router's server entry hook. Initialization is conditional on
// SENTRY_DSN being set; missing DSN is a silent no-op so dev, CI and
// preview deploys without a Sentry project don't crash at boot. To
// activate in any environment, set SENTRY_DSN there and redeploy.
import * as Sentry from '@sentry/react-router';
import { sentryPrivacy } from './lib/sentry-privacy.server';

const dsn = process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    ...sentryPrivacy,
    dsn,
    // Conservative default: 10% of transactions traced. Bump after launch
    // once we see baseline traffic. SP6 Phase E follow-up.
    tracesSampleRate: 0.1,
    environment:
      process.env.SENTRY_ENVIRONMENT || process.env.VERCEL_TARGET_ENV || process.env.NODE_ENV,
    // Don't capture local dev unless explicitly opted in. Set by the build: NODE_ENV was
    // unset at runtime on our last host.
    enabled: import.meta.env.PROD || process.env.SENTRY_FORCE === '1',
  });
}
