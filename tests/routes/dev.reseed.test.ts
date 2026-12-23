import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn, default: { spawn } }));

// The real check, with a made-up staging database that it knows.
vi.mock('../../db/environments', async (original) => {
  const real = await original<typeof import('../../db/environments')>();
  return {
    ...real,
    assertTarget: (url: string, allowed: string[]) => {
      const staging = url.includes('staging.example.invalid');
      if (!staging) return real.assertTarget(url, allowed as never);
      if (!allowed.includes('staging')) throw new Error('refused staging');
    },
  };
});

import { action } from '~/routes/dev.reseed';
import * as guard from '~/lib/admin-guard.server';

const PAGE = '/admin/settings/program-info';

/** The seed script, ending with `code`. */
function seedEnds(code: number) {
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    queueMicrotask(() => child.emit('close', code));
    return child;
  });
}

async function reseed() {
  const request = new Request('http://localhost:5173/dev/reseed', { method: 'POST' });
  const reply = await action({ request, params: {}, context: {} } as never).catch((e) => e);
  expect(reply).toBeInstanceOf(Response);
  return (reply as Response).headers.get('Location');
}

beforeEach(() => {
  spawn.mockReset();
  vi.spyOn(guard, 'requireAdmin').mockResolvedValue({
    auth: { userId: 'u1', email: 'admin@example.com', role: 'admin', employerId: null },
    headers: new Headers(),
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /dev/reseed', () => {
  it('starts the seed on a local database', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://u:p@127.0.0.1:5434/x');
    seedEnds(0);
    expect(await reseed()).toBe(`${PAGE}?reseed=done`);
    expect(spawn.mock.calls).toEqual([
      [process.execPath, ['--import', 'tsx', 'db/seed.ts'], expect.anything()],
    ]);
  });

  it('says so when the seed fails', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://u:p@127.0.0.1:5434/x');
    seedEnds(1);
    expect(await reseed()).toBe(`${PAGE}?reseed=failed`);
  });

  it.each(['db', 'staging'])('refuses any other database (%s), starting nothing', async (host) => {
    vi.stubEnv('DATABASE_URL', `postgresql://u:s3cret@${host}.example.invalid/x`);
    expect(await reseed()).toBe(`${PAGE}?reseed=refused`);
    expect(spawn).not.toHaveBeenCalled();
  });
});
