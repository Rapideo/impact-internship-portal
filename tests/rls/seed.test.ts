// `db:seed` wipes and refills every table except the login ones. Nobody with an account may
// be locked out by it: on 2026-09-11 an earlier version did that to all but two people.
//
// Runs in a database of its own on the local server, created and dropped here.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { connect, createServer, type AddressInfo } from 'node:net';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { seedDatabase } from '../../db/seed-base';
import { SEED_EMPLOYERS } from '../../db/seed-data/employers';

const NAME = 'impact_seed_test';
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${NAME}`;

const SEED_EMPLOYER = '11111111-1111-1111-1111-111111111101';
const OWN_EMPLOYER = 'eded0000-0000-4000-8000-0000000000e1';
const user = (n: number) => `eded0000-0000-4000-8000-00000000000${n}`;

const server = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
let sql: postgres.Sql;

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await server.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await server.unsafe(`CREATE DATABASE ${NAME}`);
  sql = postgres(url.href, { max: 1, onnotice: () => {} });
  await migrate(drizzle(sql), { migrationsFolder: 'db/migrations' });
}, 30_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await sql?.end();
  await server.unsafe(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await server.end();
});

beforeEach(() => sql`TRUNCATE auth.users, public.employers CASCADE`);

async function addAccount(
  n: number,
  email: string,
  profile?: { role: string; employer?: string },
  emailVerified = true,
) {
  await sql`INSERT INTO auth.users (id, email, email_verified)
            VALUES (${user(n)}, ${email}, ${emailVerified})`;
  await sql`INSERT INTO auth.accounts (user_id, account_id, provider_id, password)
            VALUES (${user(n)}, ${user(n)}, 'credential', ${`hash-${n}`})`;
  await sql`INSERT INTO auth.sessions (user_id, token, expires_at)
            VALUES (${user(n)}, ${`token-${n}`}, now() + interval '1 day')`;
  if (profile) {
    await sql`INSERT INTO public.profiles (user_id, role, employer_id)
              VALUES (${user(n)}, ${profile.role}, ${profile.employer ?? null})`;
  }
}

/** Everything signing in depends on, one row per account. */
const accounts = () => sql`
  SELECT u.email, u.email_verified AS verified, u.deactivated_at IS NOT NULL AS deactivated,
         a.password, s.token, p.role, p.employer_id AS employer,
         p.created_at AS since
  FROM auth.users u
  LEFT JOIN auth.accounts a ON a.user_id = u.id
  LEFT JOIN auth.sessions s ON s.user_id = u.id
  LEFT JOIN public.profiles p ON p.user_id = u.id
  ORDER BY u.email`;

describe('db:seed', { timeout: 30_000 }, () => {
  it('keeps every account, including one whose employer is not in the seed', async () => {
    await seedDatabase(url.href);
    await addAccount(1, 'staff@example.com', { role: 'admin' });
    await addAccount(2, 'seeded-employer@example.com', {
      role: 'employer',
      employer: SEED_EMPLOYER,
    });
    await sql`INSERT INTO public.employers (id, name, notes)
              VALUES (${OWN_EMPLOYER}, 'Added In The App', 'kept'),
                     ('eded0000-0000-4000-8000-0000000000e2', 'No Accounts', null)`;
    await addAccount(3, 'own-employer@example.com', { role: 'employer', employer: OWN_EMPLOYER });
    await addAccount(4, 'invited@example.com', { role: 'admin' }, false);
    await addAccount(5, 'deactivated@example.com', { role: 'admin' });
    await sql`UPDATE auth.users SET deactivated_at = now() WHERE id = ${user(5)}`;

    const before = await accounts();
    expect(before).toHaveLength(5);
    await seedDatabase(url.href);
    expect(await accounts()).toEqual(before);

    const employers = await sql`SELECT id, name, notes FROM public.employers`;
    expect(employers).toHaveLength(SEED_EMPLOYERS.length + 1);
    expect(employers).toContainEqual({ id: OWN_EMPLOYER, name: 'Added In The App', notes: 'kept' });
  });

  it('makes the two development accounts usable, whatever they were before', async () => {
    // `admin:create` makes every account an admin, and one may have no profile at all.
    await addAccount(1, 'employer1@example.com', { role: 'admin' }, false);
    await addAccount(2, 'admin@example.com', undefined, false);
    await seedDatabase(url.href);
    expect(await accounts()).toMatchObject([
      { email: 'admin@example.com', verified: true, role: 'admin', employer: null },
      {
        email: 'employer1@example.com',
        verified: true,
        role: 'employer',
        employer: SEED_EMPLOYER,
      },
    ]);
  });

  it('changes nothing at all if restoring the accounts fails', async () => {
    await seedDatabase(url.href);
    await addAccount(1, 'staff@example.com', { role: 'admin' });
    await sql`INSERT INTO public.employers (id, name) VALUES (${OWN_EMPLOYER}, 'Added In The App')`;
    const before = await accounts();
    // Rejects the insert that puts profiles back, which is the seed's last step.
    await sql.unsafe(`
      CREATE FUNCTION public.refuse() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER refuse BEFORE INSERT ON public.profiles EXECUTE FUNCTION public.refuse()`);
    try {
      await expect(seedDatabase(url.href)).rejects.toMatchObject({
        cause: { message: 'refused' },
      });
    } finally {
      await sql.unsafe('DROP FUNCTION public.refuse() CASCADE');
    }
    expect(await accounts()).toEqual(before);
    expect(await sql`SELECT 1 FROM public.employers WHERE id = ${OWN_EMPLOYER}`).toHaveLength(1);
  });

  it('changes nothing, and does not report success, if the connection drops midway', async () => {
    await seedDatabase(url.href);
    await addAccount(1, 'staff@example.com', { role: 'admin' });
    await sql`INSERT INTO public.employers (id, name) VALUES (${OWN_EMPLOYER}, 'Added In The App')`;
    const before = await accounts();
    await sql.unsafe(`
      CREATE FUNCTION public.hang_up() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NULL; END $$;
      CREATE TRIGGER hang_up AFTER INSERT ON public.cohorts EXECUTE FUNCTION public.hang_up()`);
    vi.mocked(console.log).mockClear();
    try {
      await expect(seedDatabase(url.href)).rejects.toThrow();
    } finally {
      await sql.unsafe('DROP FUNCTION public.hang_up() CASCADE');
    }
    expect(console.log).not.toHaveBeenCalledWith('Seed complete.');
    expect(await accounts()).toEqual(before);
    expect(await sql`SELECT 1 FROM public.employers WHERE id = ${OWN_EMPLOYER}`).toHaveLength(1);
  });

  it('fails cleanly if the connection is gone before it can undo anything', async () => {
    await seedDatabase(url.href);
    const before = await accounts();
    // Hangs up without a word, so there is nothing left to send the rollback to.
    const proxy = createServer((near) => {
      const far = connect(Number(url.port), url.hostname);
      far.on('error', () => {}).pipe(near.on('error', () => {}));
      near.on('data', (chunk) => {
        if (!chunk.includes('insert into "cohorts"')) return far.write(chunk);
        proxy.close();
        near.destroy();
        far.destroy();
      });
    });
    await new Promise<void>((ready) => proxy.listen(0, '127.0.0.1', ready));
    const viaProxy = new URL(url);
    viaProxy.port = String((proxy.address() as AddressInfo).port);
    const uncaught = vi.fn();
    process.on('uncaughtException', uncaught);
    try {
      await expect(seedDatabase(viaProxy.href)).rejects.toThrow('cohorts');
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off('uncaughtException', uncaught);
    }
    expect(uncaught.mock.calls).toEqual([]);
    expect(await accounts()).toEqual(before);
  });

  it('reports the first error even if the connection is then lost', async () => {
    await seedDatabase(url.href);
    await addAccount(1, 'staff@example.com', { role: 'admin' });
    await sql.unsafe(`
      CREATE FUNCTION public.refuse() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER refuse BEFORE INSERT ON public.profiles EXECUTE FUNCTION public.refuse()`);
    // Passes everything on, and hangs up for good once the database has refused.
    const ABORTED = Buffer.from('Z\0\0\0\x05E'); // ready, in a failed transaction
    const proxy = createServer((near) => {
      const far = connect(Number(url.port), url.hostname);
      near.on('error', () => {}).pipe(far.on('error', () => {}));
      far.on('data', (chunk) => {
        if (!chunk.includes(ABORTED)) return near.write(chunk);
        proxy.close();
        near.end(chunk);
        far.destroy();
      });
    });
    await new Promise<void>((ready) => proxy.listen(0, '127.0.0.1', ready));
    const viaProxy = new URL(url);
    viaProxy.port = String((proxy.address() as AddressInfo).port);
    try {
      await expect(seedDatabase(viaProxy.href)).rejects.toMatchObject({
        cause: { message: 'refused' },
      });
    } finally {
      await sql.unsafe('DROP FUNCTION public.refuse() CASCADE');
    }
  });

  it('gives up with a clear message when another connection holds the tables', async () => {
    const holder = postgres(url.href, { max: 1 });
    try {
      await holder.begin(async (tx) => {
        await tx`LOCK TABLE public.profiles IN ACCESS SHARE MODE`;
        await expect(seedDatabase(url.href)).rejects.toThrow(/another connection.*nothing/is);
      });
    } finally {
      await holder.end();
    }
  });

  it('refuses a database it does not know, without connecting', async () => {
    const seeding = seedDatabase('postgresql://u:s3cret@db.example.invalid/x');
    await expect(seeding).rejects.toThrow(/^DATABASE_URL does not point at a database listed/);
  });
});
