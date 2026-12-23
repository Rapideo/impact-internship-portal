/**
 * Copies the people and data of a Supabase project into the matching Neon branch, once:
 * impact-dev to staging, impact-prod to production. No other pair is possible.
 *
 *   SOURCE_DATABASE_URL=... DATABASE_URL=... npm run db:copy -- --target staging
 *
 * That checks everything and writes nothing. To copy, add `--apply`. The target must be empty;
 * for staging, `--replace` empties it first.
 *
 * Set both URLs for that one command only. Never store them in this repo, which is public. No
 * env file is read. SOURCE_DATABASE_URL is Supabase's direct or session pooler URL (port 5432)
 * and DATABASE_URL is Neon's. If the source's certificate cannot be verified, download the CA
 * certificate from the Supabase dashboard and set SOURCE_CA_FILE to its path.
 *
 * The source is only ever read, in a read-only transaction. The target is written in one
 * transaction, compared with the source, and only then committed. Sessions, one-time links and
 * attempt counters are not copied. The output holds only table names, counts and results, so
 * it can be pasted anywhere.
 */
import { readFileSync } from 'node:fs';
import { copyData } from './copy-data';
import { connectionTo, CopyError, databaseUrls, describeFailure, parseOptions } from './copy-plan';

function sourceCa(): string | undefined {
  const { SOURCE_CA_FILE } = process.env;
  if (!SOURCE_CA_FILE) return undefined;
  try {
    return readFileSync(SOURCE_CA_FILE, 'utf8');
  } catch (err) {
    throw new CopyError(`SOURCE_CA_FILE cannot be read (${describeFailure(err)}).`);
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const { source, target } = databaseUrls(options.environment, process.env);
  await copyData({
    ...options,
    source: connectionTo('SOURCE_DATABASE_URL', source, sourceCa()),
    target: connectionTo('DATABASE_URL', target),
    log: (line) => console.log(line),
  });
}

/** Leaves once everything has been printed. */
const finish = (code: number) =>
  process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));

main().then(
  () => finish(0),
  (err: unknown) => {
    console.error(`Failed. ${describeFailure(err)}`);
    finish(1);
  },
);
