/**
 * Which database a URL points at, and the guard every database script calls before it
 * connects. Anything not positively recognised is `unknown`, and is always refused.
 */
export type DatabaseTarget = 'local' | 'staging' | 'production' | 'unknown';

/**
 * Neon endpoint ids (`ep-…`, without `-pooler`), which cover both the direct and the
 * pooled host. Ids only, never a URL: this repo is public.
 * Neon project `impact-portal-db`: staging is its branch `staging`, production its `main`.
 */
const NEON_ENDPOINTS = {
  staging: ['ep-shy-cell-bm1kkiyv'],
  production: ['ep-sparkling-sound-bmf3dya6'],
};

const LOCAL_HOSTS = ['localhost', '127.0.0.1', 'host.docker.internal'];

/** For scripts that may run anywhere we know, such as migrations. */
export const KNOWN_TARGETS: DatabaseTarget[] = ['local', 'staging', 'production'];
/** For the base seed, which wipes what is there first: staging holds what testers entered. */
export const SEED_TARGETS: DatabaseTarget[] = ['local'];
/** For the demo seed, which only adds. */
export const DEMO_SEED_TARGETS: DatabaseTarget[] = ['local', 'staging'];

// One plain host. `pg` and postgres-js each read unusual URLs in their own way (several
// hosts, `#`, a second `@`), so those do not match rather than being interpreted here.
const PLAIN_URL =
  /^postgres(?:ql)?:\/\/(?:[^\s\\/?#@]*@)?([a-zA-Z0-9.-]+)(?::\d+)?(?:\/[^\s\\?#]*)?(?:\?([^\s\\#]*))?$/;

// Others can change where a driver connects: `?host=` replaces the host.
const HARMLESS_PARAMS = ['sslmode', 'channel_binding', 'application_name', 'connect_timeout'];

const NEON_HOST = /^([a-z0-9-]+?)(?:-pooler)?(?:\.[a-z0-9-]+)+\.neon\.tech$/;

export function databaseTarget(url: string, endpoints = NEON_ENDPOINTS): DatabaseTarget {
  const [, host, query] = PLAIN_URL.exec(url) ?? [];
  if (!host) return 'unknown';
  const params = [...new URLSearchParams(query).keys()];
  if (!params.every((name) => HARMLESS_PARAMS.includes(name))) return 'unknown';

  if (LOCAL_HOSTS.includes(host)) return 'local';
  const endpoint = NEON_HOST.exec(host)?.[1];
  if (!endpoint) return 'unknown';
  if (endpoints.production.includes(endpoint)) return 'production';
  if (endpoints.staging.includes(endpoint)) return 'staging';
  return 'unknown';
}

/** Throws unless `url` is one of `allowed`. The message never includes the URL or its host. */
export function assertTarget(
  url: string | undefined,
  allowed: DatabaseTarget[],
  name = 'DATABASE_URL',
): asserts url is string {
  if (!url) throw new Error(`${name} is not set.`);
  const target = databaseTarget(url);
  if (target === 'unknown') {
    throw new Error(
      `${name} does not point at a database listed in db/environments.ts. Refusing to run.` +
        (allowed.includes('local')
          ? ' For a local database, run `npm run db:local:start` and use the URL in .env.test.local.'
          : ''),
    );
  }
  if (!allowed.includes(target)) {
    throw new Error(
      `${name} points at the ${target} database, and this only runs on: ${allowed.join(', ')}.`,
    );
  }
}
