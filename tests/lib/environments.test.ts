import { describe, it, expect } from 'vitest';
import {
  assertTarget,
  databaseTarget,
  DEMO_SEED_TARGETS,
  KNOWN_TARGETS,
  SEED_TARGETS,
  type DatabaseTarget,
} from '../../db/environments';

// Made-up endpoints: the real lists are never needed to test the matching.
const ENDPOINTS = {
  staging: ['ep-made-up-staging-00000001'],
  production: ['ep-made-up-prod-00000002'],
};
const target = (url: string) => databaseTarget(url, ENDPOINTS);
const at = (host: string) => `postgresql://u:s3cret@${host}/app`;

describe('databaseTarget', () => {
  it.each([
    'postgresql://u:p@127.0.0.1:5434/impact_test',
    'postgresql://u:p@localhost/x',
    'postgres://u:p@localhost:5432/x',
    'postgresql://localhost',
    'postgresql://u:p@host.docker.internal:5432/x',
    'postgresql://u:a%40b,c@localhost/x?sslmode=disable&application_name=x',
  ])('%s is local', (url) => expect(target(url)).toBe('local'));

  it.each([
    ['ep-made-up-staging-00000001.us-east-1.aws.neon.tech', 'staging'],
    ['ep-made-up-staging-00000001-pooler.us-east-1.aws.neon.tech', 'staging'],
    ['ep-made-up-prod-00000002.c-2.us-east-1.aws.neon.tech', 'production'],
    ['ep-made-up-prod-00000002-pooler.c-2.us-east-1.aws.neon.tech:5432', 'production'],
  ])('%s is %s, pooled or direct', (host, expected) => {
    expect(target(`${at(host)}?sslmode=require&channel_binding=require`)).toBe(expected);
  });

  it.each([
    // Not ours, or only looks like ours.
    'ep-someone-else-00000003.us-east-1.aws.neon.tech',
    'ep-made-up-staging-00000001x.us-east-1.aws.neon.tech',
    'x-ep-made-up-staging-00000001.us-east-1.aws.neon.tech',
    'x.ep-made-up-staging-00000001.us-east-1.aws.neon.tech',
    'ep-made-up-staging-00000001-pooler-pooler.us-east-1.aws.neon.tech',
    'ep-made-up-staging-00000001.us-east-1.aws.neon.tech.example.com',
    'ep-made-up-staging-00000001.us-east-1.aws.evilneon.tech',
    'ep-made-up-staging-00000001.example.com',
    'ep-made-up-staging-00000001',
    'localhost.example.com',
    'notlocalhost',
    '127.0.0.1.example.com',
    '127.0.0.2',
    '0.0.0.0',
    // Everything the Supabase guard refused.
    'db.abc.supabase.co:5432',
    'aws-1-us-east-2.pooler.supabase.com:5432',
    'DB.ABC.SUPABASE.CO:5432',
    'db.abc.supabase.co.:5432',
    '127.0.0.1,db.abc.supabase.co',
    // Several hosts: a driver may use any of them.
    'localhost,127.0.0.1',
    'localhost:5432,db.example.com:5432',
    'localhost%2Cdb.example.com',
  ])('host %s is unknown', (host) => expect(target(at(host))).toBe('unknown'));

  it.each([
    // Parameters a driver would connect with instead of the host.
    'postgresql://u:s3cret@localhost/x?host=db.example.com',
    'postgresql://u:s3cret@localhost/x?h%6Fst=db.example.com',
    'postgresql://u:s3cret@localhost/x?sslmode=disable&host=/tmp',
    'postgresql://u:s3cret@localhost/x?hostaddr=192.0.2.1',
    'postgresql://u:s3cret@localhost/x?options=endpoint%3Dep-other',
    // Read as one host by `new URL` and as another by postgres-js.
    'postgresql://u:s3cret@db.example.com,b@localhost/x',
    'postgresql://u:s3cret@localhost#,db.example.com/x',
    'postgresql://u:s3cret@localhost\\@db.example.com/x',
    // Local, but postgres-js cannot connect to it.
    'postgresql://u:s3cret@[::1]:5432/x',
    // No host: the driver falls back to PGHOST.
    'postgresql:///x',
    'postgresql://',
    'https://localhost',
    'socket://localhost/x',
    '/var/run/postgresql x',
    'not a url with s3cret',
    '',
  ])('%s is unknown', (url) => expect(target(url)).toBe('unknown'));
});

describe('assertTarget', () => {
  const refusal = (url: string | undefined, allowed: DatabaseTarget[], name?: string) => {
    try {
      assertTarget(url, allowed, name);
    } catch (err) {
      return (err as Error).message;
    }
    return 'allowed';
  };
  const LOCAL = 'postgresql://u:s3cret@127.0.0.1:5434/x';

  it('allows a listed target and refuses any other', () => {
    expect(refusal(LOCAL, SEED_TARGETS)).toBe('allowed');
    expect(refusal(LOCAL, KNOWN_TARGETS)).toBe('allowed');
    expect(refusal(LOCAL, ['production'])).toMatch(/^DATABASE_URL .*local.*only.*production/s);
  });

  it('only the additive demo seed runs on staging, and neither seed on production', () => {
    expect(SEED_TARGETS).toEqual(['local']);
    expect(DEMO_SEED_TARGETS).toEqual(['local', 'staging']);
    expect(KNOWN_TARGETS).toEqual(['local', 'staging', 'production']);
  });

  it.each([undefined, ''])('a missing URL (%j) is refused by name', (url) => {
    expect(refusal(url, KNOWN_TARGETS, 'DATABASE_POOL_URL')).toBe('DATABASE_POOL_URL is not set.');
  });

  it.each([
    'postgresql://u:s3cret@db.abc.supabase.co:5432/postgres',
    'postgresql://u:s3cret@localhost/x?host=db.abc.example.com',
    'https://abc.supabase.co',
    'abc is not a url with s3cret',
  ])('refuses %s, even if unknown were listed, without printing any of it', (url) => {
    for (const allowed of [KNOWN_TARGETS, ['unknown'] as DatabaseTarget[]]) {
      const message = refusal(url, allowed);
      expect(message).toContain('DATABASE_URL');
      expect(message).not.toMatch(/s3cret|abc|supabase/);
    }
  });
});
