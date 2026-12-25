// Interns submit without signing in, and row-level security lets nobody anonymous write.
// So the one way in is the app's service client, behind the identity check.
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { assessmentSubmissions } from '../../db/schema';
import { dbService } from '~/lib/db.service.server';
import { asAnon } from './test-helpers';

const INTERN = '44444444-4444-4444-4444-444444444401'; // from db:seed
const SUBMISSION = { internId: INTERN, type: 'personal-goals' as const, answers: { a: 'X' } };

const removeSubmissions = () =>
  dbService.delete(assessmentSubmissions).where(eq(assessmentSubmissions.internId, INTERN));
const submissions = () =>
  dbService
    .select({ type: assessmentSubmissions.type, answers: assessmentSubmissions.answers })
    .from(assessmentSubmissions)
    .where(eq(assessmentSubmissions.internId, INTERN));

describe('RLS: anonymous submissions', () => {
  beforeEach(removeSubmissions);
  afterAll(removeSubmissions);

  it('anon cannot insert into assessment_submissions', async () => {
    // Refused by row-level security, not by a missing privilege or a broken statement.
    await expect(
      asAnon(
        (sql) => sql`INSERT INTO public.assessment_submissions (intern_id, type, answers)
                     VALUES (${INTERN}, 'personal-goals', '{}')`,
      ),
    ).rejects.toMatchObject({
      code: '42501',
      message: 'new row violates row-level security policy for table "assessment_submissions"',
    });
    expect(await submissions()).toEqual([]);
  });

  it('anon sees no submissions', async () => {
    await dbService.insert(assessmentSubmissions).values(SUBMISSION);
    expect(await asAnon((sql) => sql`SELECT id FROM public.assessment_submissions`)).toEqual([]);
  });

  it('the service client inserts one', async () => {
    await dbService.insert(assessmentSubmissions).values(SUBMISSION);
    expect(await submissions()).toEqual([{ type: 'personal-goals', answers: { a: 'X' } }]);
  });
});
