import bcrypt from 'bcryptjs';

/**
 * Password hashing, one job at a time.
 *
 * bcryptjs runs on the main thread, giving way for a moment every 100 ms. Several jobs at
 * once each take their 100 ms in turn, so everything else in the process, including the
 * sign-in limiter's database calls, waits for all of them. Enough at once made the limiter
 * time out and let every attempt through.
 */
const BCRYPT_COST = 12;

export const MIN_PASSWORD_LENGTH = 12;
/** bcrypt silently ignores everything after this. */
const MAX_PASSWORD_BYTES = 72;

/** Why a new password cannot be used, worded for the person choosing it, or null. */
export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return (
      `Password is too long. Use at most ${MAX_PASSWORD_BYTES} characters, ` +
      'or fewer if it has accented letters or emoji.'
    );
  }
  return null;
}

/**
 * Jobs allowed at once: one running, the rest waiting. Measured at 0.5 to 0.85 s a job, so
 * the last of 6 starts within 2.5 to about 4 s. Past that, refuse rather than wait.
 */
export const MAX_PASSWORD_JOBS = 6;

/** Too many passwords are being processed. Nothing was hashed or checked; try again shortly. */
export class PasswordQueueFullError extends Error {
  constructor() {
    super('Too many passwords are being processed; try again shortly');
    this.name = 'PasswordQueueFullError';
  }
}

/** What to tell whoever ran into `PasswordQueueFullError`. */
export const BUSY_MESSAGE =
  "We're handling a lot of sign-ins right now. Wait a moment and try again.";

let jobs = 0;
let lastJob: Promise<unknown> = Promise.resolve();

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  if (jobs >= MAX_PASSWORD_JOBS) return Promise.reject(new PasswordQueueFullError());
  jobs++;
  const result = lastJob.then(job).finally(() => jobs--);
  lastJob = result.catch(() => {}); // a failed job must not stop the ones behind it
  return result;
}

/** Rejects with `PasswordQueueFullError` when too many passwords are already waiting. */
export const hashPassword = (plain: string): Promise<string> =>
  enqueue(() => bcrypt.hash(plain, BCRYPT_COST));

/**
 * For an unknown email, Better Auth hashes the password at BCRYPT_COST so the reply takes as
 * long as a real check. Passwords carried over from the previous login system cost less (10) to check, which
 * would give those accounts away, so make up the difference: 2^10 + 2^10 + 2^11 = 2^12.
 *
 * Rejects as `hashPassword` does.
 */
export const verifyPassword = ({ hash, password }: { hash: string; password: string }) =>
  enqueue(async () => {
    const matches = await bcrypt.compare(password, hash);
    for (let cost = bcrypt.getRounds(hash); cost < BCRYPT_COST; cost++) {
      await bcrypt.hash(password, cost);
    }
    return matches;
  });
