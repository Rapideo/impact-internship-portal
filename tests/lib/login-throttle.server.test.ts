import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  LOGIN_DB_TIMEOUT_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MINUTES,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from '~/lib/login-throttle.server';

/** A database whose every call settles as `work` does. */
const brokenDb = (work: () => Promise<never>) =>
  ({
    select: () => ({ from: () => ({ where: () => ({ groupBy: work }) }) }),
    insert: () => ({ values: () => ({ execute: work }) }),
    delete: () => ({ where: work }),
  }) as never;

const failing = brokenDb(async () => {
  throw new Error('Failed query: params: someone@example.com');
});
const hanging = brokenDb(() => new Promise<never>(() => {}));

let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => error.mockRestore());

it('pins the limits', () => {
  expect([LOGIN_MAX_FAILURES, LOGIN_WINDOW_MINUTES, LOGIN_DB_TIMEOUT_MS]).toEqual([10, 15, 4_000]);
});

describe('login limiter without a working database', () => {
  it('fails open, and logs without the error text, which can hold an address', async () => {
    expect(await reserveLoginAttempt(['email:someone@example.com'], { db: failing })).toMatchObject(
      {
        limited: false,
      },
    );
    await expect(releaseLoginAttempt('a,b', { db: failing })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain('someone@example.com');
  });

  it('fails open when the database hangs past the timeout', async () => {
    const opts = { db: hanging, timeoutMs: 50 };
    const reserved = await reserveLoginAttempt(['ip:192.0.2.1'], opts);
    expect(reserved.limited).toBe(false);
    await expect(releaseLoginAttempt(reserved.id, opts)).resolves.toBeUndefined();
  });
});
