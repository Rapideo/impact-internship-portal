import { attachDatabasePool } from '@vercel/functions';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../../db/schema';
import { safeError } from './safe-error';

export type Database = NodePgDatabase<typeof schema> & { $client: pg.Pool };

/**
 * A pool of connections, and Drizzle on top of it. `label` names it in the log.
 *
 * Use this instead of `drizzle(pool)`, whose `transaction()` does not survive a lost connection:
 * see `runTransaction`.
 */
export function openDatabase(connectionString: string, label: string, max = 5): Database {
  // One Vercel function instance serves several requests at once, so the pool is small but
  // not single.
  const pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 10000,
    // Finds out that the other end has gone without saying so, which otherwise leaves a query
    // waiting. The delay has to be set: the system's own is two hours.
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });

  // An idle connection that drops emits `error` on the pool; unhandled, that ends the process.
  pool.on('error', (err) => console.error(`[${label}] idle connection error`, safeError(err)));

  // Keeps a Vercel function alive until idle connections have closed, so none is left
  // half-open when the instance is suspended. Does nothing outside Vercel.
  attachDatabasePool(pool);

  const db = drizzle(pool, { schema });
  // On the object itself, because Better Auth and `withUserDb` call it there too.
  db.transaction = (fn, config) => runTransaction(pool, label, fn, config);
  return db;
}

/**
 * `db.transaction`, for a connection that can be lost at any moment. Drizzle's own version, given
 * the pool, listens for no errors on the connection, so losing it ends the process. It also never
 * returns the connection if `begin` fails, and lets a failed `rollback` hide the first error.
 */
async function runTransaction<T>(
  pool: pg.Pool,
  label: string,
  fn: Parameters<Database['transaction']>[0],
  config: Parameters<Database['transaction']>[1],
): Promise<T> {
  const client = await pool.connect();
  // Until the transaction has ended properly, the connection may be dead or still inside it.
  let reusable = false;
  const onError = (err: Error) => {
    console.error(`[${label}] connection lost in a transaction`, safeError(err));
  };
  client.on('error', onError);

  const query = async (statement: pg.QueryConfig, values?: unknown[]) => {
    const isRollback = statement.text === 'rollback';
    try {
      const result = await client.query(statement, values);
      if (isRollback || statement.text === 'commit') reusable = true;
      return result;
    } catch (err) {
      if (!isRollback) throw err;
      return { rows: [] }; // Drizzle then throws what made it roll back
    }
  };
  // Everything else about the connection stays as it is.
  const connection = Object.create(client, { query: { value: query } }) as pg.PoolClient;
  try {
    return (await drizzle(connection, { schema }).transaction(fn, config)) as T;
  } finally {
    client.off('error', onError);
    client.release(!reusable); // true closes it, and frees its place in the pool
  }
}
