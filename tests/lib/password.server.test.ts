import { it, expect, vi, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';
import {
  hashPassword,
  MAX_PASSWORD_JOBS,
  passwordProblem,
  PasswordQueueFullError,
  verifyPassword,
} from '~/lib/password.server';

afterEach(() => vi.restoreAllMocks());

const HASH = `$2b$12$${'x'.repeat(53)}`; // right shape only: bcrypt is mocked
const settle = () => new Promise((resolve) => setImmediate(resolve));

it('runs one job at a time, hashes and checks alike, and refuses when full', async () => {
  let running = 0;
  let most = 0;
  const finish: (() => void)[] = [];
  const work = async () => {
    most = Math.max(most, ++running);
    await new Promise<void>((resolve) => finish.push(resolve));
    running--;
    return true;
  };
  const hash = vi.spyOn(bcrypt, 'hash').mockImplementation(work as never);
  const compare = vi.spyOn(bcrypt, 'compare').mockImplementation(work as never);

  const accepted = Array.from({ length: MAX_PASSWORD_JOBS }, (_, i) =>
    i % 2 ? hashPassword('a') : verifyPassword({ hash: HASH, password: 'a' }),
  );
  await expect(hashPassword('a')).rejects.toBeInstanceOf(PasswordQueueFullError);
  await expect(verifyPassword({ hash: HASH, password: 'a' })).rejects.toBeInstanceOf(
    PasswordQueueFullError,
  );

  for (let i = 0; i < MAX_PASSWORD_JOBS; i++) {
    await settle();
    expect(finish).toHaveLength(i + 1); // the next starts only when the last has finished
    finish[i]!();
  }
  await Promise.all(accepted);
  expect(most).toBe(1);
  expect(hash.mock.calls.length + compare.mock.calls.length).toBe(MAX_PASSWORD_JOBS);
});

it('a failed job neither blocks the queue nor keeps its place', async () => {
  vi.spyOn(bcrypt, 'hash').mockRejectedValue(new Error('broken') as never);
  const failed = Array.from({ length: MAX_PASSWORD_JOBS }, () => hashPassword('a'));
  for (const job of failed) await expect(job).rejects.toThrow('broken');
  vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed' as never);
  expect(await hashPassword('a')).toBe('hashed');
});

it('allows new passwords from 12 characters to 72 bytes', () => {
  expect(passwordProblem('x'.repeat(11))).toMatch(/at least 12 characters/);
  expect(passwordProblem('x'.repeat(12))).toBeNull();
  expect(passwordProblem('x'.repeat(72))).toBeNull();
  expect(passwordProblem('x'.repeat(73))).toMatch(/too long/);
  expect(passwordProblem('é'.repeat(36))).toBeNull();
  expect(passwordProblem('é'.repeat(37))).toMatch(/too long/); // 37 characters, 74 bytes
});
