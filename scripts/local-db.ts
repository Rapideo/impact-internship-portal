/**
 * The local test database: `npm run db:local:start` / `npm run db:local:stop`.
 *
 * A private PostgreSQL cluster in %LOCALAPPDATA%\impact-portal\pg, listening on
 * 127.0.0.1:5434 only. Start creates it on first use and writes its URL to the
 * git-ignored .env.test.local, which is the only env file the tests load.
 *
 * It only ever touches a folder holding its own marker file, and it only stops a
 * server through `pg_ctl stop -D <that folder>`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const PORT = 5434;
const NAME = 'impact_test'; // the database and the login that owns it
const ENV_FILE = join(process.cwd(), '.env.test.local');
export const MARKER_FILE = 'impact-portal-local-db.json';

type Marker = { password: string };

/** The first folder holding a complete server. An install can have the programs but not `share`. */
export function findPgBin(candidates: string[]): string {
  const found = candidates.find((bin) =>
    ['initdb.exe', 'pg_ctl.exe', 'postgres.exe', join('..', 'share', 'postgres.bki')].every(
      (file) => existsSync(join(bin, file)),
    ),
  );
  if (found) return found;
  throw new Error(
    `No complete PostgreSQL server in: ${candidates.join(', ')}. ` +
      'Install PostgreSQL 18 with its server, or set PG_BIN to the bin folder of one.',
  );
}

export function readMarker(dir: string): Marker {
  const file = join(dir, MARKER_FILE);
  if (!existsSync(file)) {
    throw new Error(`${dir} has no ${MARKER_FILE}, so it is not ours. It was left alone.`);
  }
  return JSON.parse(readFileSync(file, 'utf8')) as Marker;
}

/** Sets KEY=value lines in an env file's text, leaving every other line as it is. */
export function setEnvValues(text: string, values: Record<string, string>): string {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (at === -1) lines.push(`${key}=${value}`);
    else lines[at] = `${key}=${value}`;
  }
  return `${lines.join('\n')}\n`;
}

function paths() {
  const { LOCALAPPDATA, PG_BIN } = process.env;
  if (!LOCALAPPDATA) throw new Error('LOCALAPPDATA is not set. This script is for Windows.');
  const dir = join(LOCALAPPDATA, 'impact-portal', 'pg');
  const bin = findPgBin(
    PG_BIN
      ? [PG_BIN]
      : [
          'C:\\Program Files\\PostgreSQL\\18\\bin',
          // Another project's binaries: run from, never written to.
          join(LOCALAPPDATA, 'momenta-gate', 'pgsql', 'bin'),
        ],
  );
  return { dir, bin, data: join(dir, 'data'), log: join(dir, 'server.log') };
}

function isRunning(bin: string, data: string): boolean {
  return (
    spawnSync(join(bin, 'pg_ctl.exe'), ['status', '-D', data], { stdio: 'ignore' }).status === 0
  );
}

function initCluster(bin: string, dir: string, data: string, password: string): void {
  const passwordFile = join(dir, 'initdb-password');
  writeFileSync(passwordFile, password);
  try {
    const { status } = spawnSync(
      join(bin, 'initdb.exe'),
      [
        ...['-D', data, '-U', 'postgres', `--pwfile=${passwordFile}`, '-A', 'scram-sha-256'],
        // Neon's encoding and collation.
        ...['-E', 'UTF8', '--locale=C', '--locale-provider=builtin', '--builtin-locale=C.UTF-8'],
        ...['-c', `port=${PORT}`, '-c', 'listen_addresses=127.0.0.1'],
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    if (status !== 0) throw new Error(`initdb failed (exit ${status}).`);
  } finally {
    rmSync(passwordFile, { force: true });
  }
}

/** Detached and without pipes, or the server would inherit them and keep the caller waiting. */
function startServer(bin: string, data: string, log: string): Promise<void> {
  return new Promise((resolve, reject) => {
    spawn(join(bin, 'pg_ctl.exe'), ['start', '-D', data, '-l', log, '-w'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
      .once('error', reject)
      .once('exit', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`pg_ctl start failed (exit ${code}). See ${log}; is ${PORT} in use?`)),
      );
  });
}

/** A login with the same powers as Neon's owner role: not a superuser. */
async function ensureDatabase(password: string): Promise<void> {
  const sql = postgres({
    host: '127.0.0.1',
    port: PORT,
    user: 'postgres',
    password,
    database: 'postgres',
    max: 1,
  });
  try {
    if ((await sql`SELECT 1 FROM pg_roles WHERE rolname = ${NAME}`).length === 0) {
      await sql.unsafe(
        `CREATE ROLE ${NAME} LOGIN CREATEDB CREATEROLE BYPASSRLS PASSWORD '${password}'`,
      );
    }
    if ((await sql`SELECT 1 FROM pg_database WHERE datname = ${NAME}`).length === 0) {
      await sql.unsafe(`CREATE DATABASE ${NAME} OWNER ${NAME}`);
    }
  } finally {
    await sql.end();
  }
}

async function start(): Promise<void> {
  const { dir, bin, data, log } = paths();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    const marker: Marker = { password: randomBytes(24).toString('hex') };
    writeFileSync(join(dir, MARKER_FILE), JSON.stringify(marker));
  }
  const { password } = readMarker(dir);

  if (!existsSync(join(data, 'PG_VERSION'))) initCluster(bin, dir, data, password);
  if (!isRunning(bin, data)) await startServer(bin, data, log);
  await ensureDatabase(password);

  const url = `postgresql://${NAME}:${password}@127.0.0.1:${PORT}/${NAME}`;
  const before = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
  writeFileSync(ENV_FILE, setEnvValues(before, { DATABASE_URL: url, DATABASE_POOL_URL: url }));
  console.log(`Local database running on 127.0.0.1:${PORT}. Its URL is in .env.test.local.`);
}

function stop(): void {
  const { dir, bin, data } = paths();
  if (!existsSync(dir)) return console.log('There is no local database.');
  readMarker(dir);
  if (!isRunning(bin, data)) return console.log('The local database is not running.');
  const { status } = spawnSync(join(bin, 'pg_ctl.exe'), ['stop', '-D', data, '-m', 'fast', '-w'], {
    stdio: 'inherit',
  });
  if (status !== 0) throw new Error(`pg_ctl stop failed (exit ${status}).`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (command === 'start') await start();
  else if (command === 'stop') stop();
  else throw new Error('Usage: tsx scripts/local-db.ts start|stop');
}
