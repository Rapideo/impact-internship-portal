// Two people saving at the same moment, in an order the test decides.
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';
import { db, type Tx } from '~/lib/db.server';

/**
 * Runs `first` in a transaction, starts `second`, and commits only once `second` waits for it.
 * So `second` began before the first was saved, and ends after it.
 */
export async function overlapping<T>(
  first: (tx: Tx) => Promise<unknown>,
  second: () => Promise<T>,
): Promise<T> {
  let reply!: Promise<T>;
  await db.transaction(async (tx) => {
    await first(tx);
    const { rows } = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
    reply = second();
    reply.catch(() => {}); // awaited below, unless the wait fails first
    await vi.waitFor(
      async () => {
        const waiting = await db.execute(
          sql`SELECT 1 FROM pg_stat_activity WHERE ${rows[0]!.pid} = ANY (pg_blocking_pids(pid))`,
        );
        if (!waiting.rows.length) throw new Error('The second one is not waiting for the first.');
      },
      { timeout: 5000 },
    );
  });
  return reply;
}
