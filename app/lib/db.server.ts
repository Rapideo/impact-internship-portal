import { openDatabase } from './db-pool.server';
import { env } from './env.server';

// The pooled connection string, used at runtime.
export const db = openDatabase(env.DATABASE_POOL_URL, 'db');
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
