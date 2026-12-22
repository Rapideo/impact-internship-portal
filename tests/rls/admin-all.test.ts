import { describe, it, expect, beforeAll } from 'vitest';
import postgres from 'postgres';
import { insertAuthUser, withClaims, ADMIN_CLAIMS } from './test-helpers';

// A known UUID; the claims are set directly through request.jwt.claims.
const FAKE_ADMIN_USER_ID = '00000000-0000-0000-0000-000000000001';

describe('RLS: admin_all', () => {
  beforeAll(async () => {
    // Ensure there's a profile row for the fake admin so the policies that
    // join through profiles still resolve. This is a *test harness* row,
    // not a real auth user. Inserted via service-role connection.
    const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
    try {
      await insertAuthUser(sql, { id: FAKE_ADMIN_USER_ID, email: 'rls-test-admin@example.com' });
      await sql`
        INSERT INTO public.profiles (user_id, role, employer_id)
        VALUES (${FAKE_ADMIN_USER_ID}, 'admin', NULL)
        ON CONFLICT (user_id) DO NOTHING
      `;
    } finally {
      await sql.end();
    }
  });

  it('admin sees all employers', async () => {
    const rows = await withClaims(ADMIN_CLAIMS(FAKE_ADMIN_USER_ID), async (sql) => {
      return sql`SELECT id FROM public.employers`;
    });
    expect(rows.length).toBeGreaterThanOrEqual(6);
  });

  it('admin sees all interns including from multiple employers', async () => {
    const rows = await withClaims(ADMIN_CLAIMS(FAKE_ADMIN_USER_ID), async (sql) => {
      return sql`SELECT id FROM public.interns WHERE deleted_at IS NULL`;
    });
    expect(rows.length).toBeGreaterThanOrEqual(3);
  });

  it('admin can insert into question_sets', async () => {
    const result = await withClaims(ADMIN_CLAIMS(FAKE_ADMIN_USER_ID), async (sql) => {
      return sql`
        INSERT INTO public.question_sets (id, kind, name, allow_multiple)
        VALUES ('test-admin-insert', 'standard', 'Test', false)
        RETURNING id
      `;
    });
    expect(result[0]?.id).toBe('test-admin-insert');

    // Cleanup
    const cleanupSql = postgres(process.env.DATABASE_URL!, { max: 1 });
    try {
      await cleanupSql`DELETE FROM public.question_sets WHERE id = 'test-admin-insert'`;
    } finally {
      await cleanupSql.end();
    }
  });
});
