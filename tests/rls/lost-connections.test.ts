// A database connection can end at any moment: Neon restarts its compute, or a suspended function
// wakes up with a dead socket. That may fail the request that was using it, and nothing else.
//
// Really ends the backends of this file's own connections. Writes to no table.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { db, type Tx } from '~/lib/db.server';
import { dbService } from '~/lib/db.service.server';
import { pgError } from '~/lib/pg-error';
import { withUserDb } from '~/lib/user-db.server';

const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const connected = admin.connect();
const terminate = (pid: number) => admin.query('SELECT pg_terminate_backend($1, 5000)', [pid]);

/** Ends a backend without letting this process notice: it does nothing else until that is done. */
function terminateUnnoticed(pid: number) {
  const script = `
    const { Client } = require('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    client.connect()
      .then(() => client.query('SELECT pg_terminate_backend($1, 5000)', [${pid}]))
      .then(() => client.end());`;
  const { status } = spawnSync(process.execPath, ['-e', script], { env: process.env });
  if (status !== 0) throw new Error('could not end the backend');
}

const uncaught = vi.fn();
let log: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await connected;
  uncaught.mockReset();
  process.on('uncaughtException', uncaught);
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.off('uncaughtException', uncaught);
  vi.restoreAllMocks();
});
afterAll(() => admin.end());

const pidOf = async (tx: Pick<Tx, 'execute'>) =>
  (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows[0]!.pid;
/** Lets every event from the lost connection arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe.each([
  ['db', db],
  ['dbService', dbService],
])('%s', (_, database) => {
  const pool = database.$client;
  const MORE_THAN_THE_POOL_HOLDS = pool.options.max + 2;

  async function expectHealthy() {
    await settle();
    expect(uncaught.mock.calls).toEqual([]);
    expect(pool.totalCount - pool.idleCount).toBe(0); // nothing still taken
    // Every slot can be used, all at once.
    const all = Array.from({ length: pool.options.max }, () =>
      database.transaction((tx) => tx.execute(sql`SELECT pg_sleep(0.05)`)),
    );
    await Promise.all(all);
    expect((await database.execute(sql`SELECT 1 AS one`)).rows).toEqual([{ one: 1 }]);
  }

  it('survives losing the connection while a transaction waits between queries', async () => {
    for (let i = 0; i < MORE_THAN_THE_POOL_HOLDS; i++) {
      const own = new Error(`from the caller ${i}`);
      const call = database.transaction(async (tx) => {
        await terminate(await pidOf(tx));
        await settle();
        throw own;
      });
      await expect(call).rejects.toBe(own); // not the failure to roll back
    }
    await expectHealthy();
    expect(log).toHaveBeenCalled();
  });

  it('survives losing it during a query, and says that is what happened', async () => {
    for (let i = 0; i < MORE_THAN_THE_POOL_HOLDS; i++) {
      const error = await database
        .transaction(async (tx) => {
          const pid = await pidOf(tx);
          const query = tx.execute(sql`SELECT pg_sleep(10)`);
          await Promise.all([query, terminate(pid)]);
        })
        .catch((err: unknown) => err);
      expect(pgError(error)?.code).toBe('57P01'); // admin_shutdown
    }
    await expectHealthy();
  });

  it('survives losing it at commit', async () => {
    const error = await database
      .transaction(async (tx) => {
        terminateUnnoticed(await pidOf(tx));
      })
      .catch((err: unknown) => err);
    expect((error as Error).message).toContain('commit'); // not rollback
    await expectHealthy();
  });

  it('survives losing it at begin', { timeout: 60_000 }, async () => {
    await database.execute(sql`SELECT 1`);
    const kill = (client: pg.PoolClient) =>
      terminateUnnoticed((client as unknown as { processID: number }).processID);
    pool.on('acquire', kill);
    const fn = vi.fn();
    try {
      for (let i = 0; i < MORE_THAN_THE_POOL_HOLDS; i++) {
        const error = await database.transaction(fn).catch((err: unknown) => err);
        expect((error as Error).message).toContain('begin');
      }
    } finally {
      pool.off('acquire', kill);
    }
    expect(fn).not.toHaveBeenCalled();
    await expectHealthy();
  });

  // The connection still answers, but may be in the middle of somebody's transaction.
  it.each(['begin', 'rollback'])(
    'never uses a connection again on which %s failed',
    async (step) => {
      const spoiled: (number | undefined)[] = [];
      const spoil = (client: pg.PoolClient) => {
        const query = client.query.bind(client) as (...args: unknown[]) => unknown;
        vi.spyOn(client, 'query').mockImplementation(((...args: [{ text: string }]) => {
          if (args[0].text !== step) return query(...args);
          spoiled.push((client as unknown as { processID: number }).processID);
          return Promise.reject(new Error(`${step} failed`));
        }) as never);
      };
      pool.on('acquire', spoil);
      const own = new Error('from the caller');
      const error = await database
        .transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE authenticated`);
          throw own;
        })
        .catch((err: unknown) => err);
      pool.off('acquire', spoil);
      expect(spoiled).toHaveLength(1);
      if (step === 'rollback') expect(error).toBe(own);
      else expect((error as Error).message).toContain('begin');

      expect(await pidOf(database)).not.toBe(spoiled[0]);
      const { rows } = await database.execute<{ user: string }>(sql`SELECT current_user AS user`);
      expect(rows[0]!.user).not.toBe('authenticated');
      await expectHealthy();
    },
  );

  it('keeps a healthy connection after the caller fails', async () => {
    const pid = await pidOf(database);
    const call = database.transaction(async (tx) => {
      expect(await pidOf(tx)).toBe(pid);
      throw new Error('made up');
    });
    await expect(call).rejects.toThrow('made up');
    expect(await pidOf(database)).toBe(pid);
  });

  it('leaves no listeners behind on a connection used again', async () => {
    const counts: number[] = [];
    const count = (_err: unknown, client: pg.PoolClient) =>
      counts.push(client.listenerCount('error'));
    pool.on('release', count);
    for (let i = 0; i < 3; i++) await database.transaction((tx) => tx.execute(sql`SELECT 1`));
    pool.off('release', count);
    expect(new Set(counts).size).toBe(1);
  });

  it('still nests transactions and passes on the isolation level', async () => {
    const seen = await database.transaction(
      async (tx) => {
        await tx.execute(sql`SELECT set_config('test.kept', 'outer', true)`);
        const inner = tx.transaction(async (nested) => {
          await nested.execute(sql`SELECT set_config('test.kept', 'inner', true)`);
          throw new Error('undo the inner one');
        });
        await expect(inner).rejects.toThrow('undo the inner one');
        const { rows } = await tx.execute(
          sql`SELECT current_setting('test.kept') AS kept,
                     current_setting('transaction_isolation') AS level`,
        );
        return rows[0];
      },
      { isolationLevel: 'serializable' },
    );
    expect(seen).toEqual({ kept: 'outer', level: 'serializable' });
  });

  it('notices a connection that died in silence', () => {
    // A probe after 10 seconds without traffic. The system's own default is two hours.
    const { keepAlive, keepAliveInitialDelayMillis } = pool.options;
    expect([keepAlive, keepAliveInitialDelayMillis]).toEqual([true, 10_000]);
  });
});

it('withUserDb survives it too, and the next user starts clean', async () => {
  const auth = { userId: 'acacacac-0000-4000-8000-000000000001', role: 'admin', employerId: null };
  const asUser = <T>(fn: (tx: Tx) => Promise<T>) => withUserDb({ ...auth, role: 'admin' }, fn);
  const own = new Error('from the caller');
  const call = asUser(async (tx) => {
    await terminate(await pidOf(tx));
    await settle();
    throw own;
  });
  await expect(call).rejects.toBe(own);
  await settle();
  expect(uncaught.mock.calls).toEqual([]);
  const { rows } = await db.execute<{ user: string }>(sql`SELECT current_user AS user`);
  expect(rows[0]!.user).not.toBe('authenticated');
  expect(await asUser(async (tx) => (await tx.execute(sql`SELECT 1 AS one`)).rows)).toEqual([
    { one: 1 },
  ]);
});
