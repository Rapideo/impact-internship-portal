import { test, expect } from '@playwright/test';
import type postgres from 'postgres';
import { SEED_QUESTION_SETS } from '../../db/seed-data/question-sets';
import { signInAsAdmin, withDatabase, appRunning, open } from './support';

// Riverbend — Spring 2026 Production. Seeded in db/seed-data/cohorts.ts and
// chosen because it has no cohort-tier competency set bound to it (Phase G
// only seeded one for Northside CNA). The cohort UUID is the URL param for
// the cohort competency editor.
const RIVERBEND_COHORT_ID = '33333333-3333-3333-3333-333333333301';

/** Personal Goals as `db:seed` leaves it, and no questions for Riverbend's cohort. */
const restoreQuestions = () =>
  withDatabase((sql) =>
    sql.begin(async (tx) => {
      const { id, questions } = SEED_QUESTION_SETS.find((set) => set.id === 'personal-goals')!;
      await tx`DELETE FROM public.questions WHERE question_set_id = ${id}`;
      for (const q of questions) {
        await tx`
          INSERT INTO public.questions
            (id, question_set_id, type, label, helper_text, required, sort_order, config)
          VALUES (${q.id}, ${id}, ${q.type}, ${q.label}, ${q.helperText}, ${q.required},
                  ${q.sortOrder}, ${tx.json(q.config as postgres.JSONValue)})`;
      }
      await tx`DELETE FROM public.question_sets WHERE cohort_id = ${RIVERBEND_COHORT_ID}`;
    }),
  );

test.describe.configure({ mode: 'default' }); // one worker, so the hooks below run once
test.beforeAll(restoreQuestions);
test.afterAll(restoreQuestions);

test.describe('Admin question editor', () => {
  test('edit Personal Goals: change a label, add a likert, save, reload, verify persistence', async ({
    page,
  }) => {
    await signInAsAdmin(page);

    // Land on the Assessments index. Heading is "ASSESSMENTS." rendered as
    // an <h1> via PageHead. Match partial / case-insensitive so a copy tweak
    // doesn't break the smoke.
    await open(page, '/admin/settings/questions');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/assessments/i);

    // Navigate into the Personal Goals editor. The row is rendered as a
    // <Link> wrapping the visible name; use a role-based locator first and
    // fall back to text-only to be tolerant of layout tweaks.
    await page
      .getByRole('link', { name: /Personal Goals/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/settings\/questions\/personal-goals$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Personal Goals/);

    // Expand the first seeded question (pg-skills) by clicking its row head,
    // then edit the label input — the editor uses #q-<questionId>-label.
    const skillsRow = page.locator('[data-question-id="pg-skills"]');
    await skillsRow.locator('.qs-question-row__head').click();
    const editedLabel = 'What skills do you want to build during this internship? (edited)';
    await page.locator('#q-pg-skills-label').fill(editedLabel);

    // Add a new Likert question via the "+ Add Question" picker.
    await page.getByRole('button', { name: /\+ Add Question/ }).click();
    await page.getByRole('button', { name: /^Likert$/ }).click();

    // The newly added row auto-expands; it's appended as the last row. Set
    // its prompt label via the per-row "-label" input. We rely on the row's
    // generated id rather than the question's UUID since the UUID is only
    // determined client-side.
    const newRowLabel = 'How prepared do you feel for the next phase?';
    const newRow = page.locator('[data-question-id]').last();
    await newRow.locator('input[id$="-label"]').fill(newRowLabel);

    // Save. The action redirects to /admin/settings/questions?updated=1.
    // SP7 Phase C — Save Changes button is rendered with a `&rarr;` arrow
    // span appended to the visible text, so the accessible name is "Save
    // Changes →" not exactly "Save Changes". Drop the `^...$` anchors so
    // the regex matches the leading "Save Changes" prefix.
    //
    // The editor's save handler does a `fetch(...)` POST then `navigate(res.url)`
    // on the JS side (NOT a synchronous form submit). The client-side
    // navigation has to complete after the fetch resolves, which can take
    // 1–2s on a cold dev server — bump the toHaveURL timeout above the
    // default 5s.
    await page.getByRole('button', { name: /Save Changes/ }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/questions(\?|$)/, { timeout: 15_000 });

    // Reload + re-enter the editor; verify both edits persisted.
    await page.reload();
    await appRunning(page);
    await page
      .getByRole('link', { name: /Personal Goals/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/settings\/questions\/personal-goals$/);

    // Original row should still exist with the updated label visible (it's
    // rendered in the row head before expanding). Then expand and confirm
    // the input value.
    const skillsRowAfter = page.locator('[data-question-id="pg-skills"]');
    await expect(skillsRowAfter).toBeVisible();
    await skillsRowAfter.locator('.qs-question-row__head').click();
    await expect(page.locator('#q-pg-skills-label')).toHaveValue(editedLabel);

    // The new likert question should now be present. Its question id is
    // generated client-side, so search by the visible label text in the row
    // head; the label text is the most stable thing about a row.
    await expect(page.getByText(newRowLabel)).toHaveCount(1);
  });

  test('competency landing renders the 3-tier layout', async ({ page }) => {
    await signInAsAdmin(page);
    await open(page, '/admin/settings/questions/competency');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/competency questions/i);

    // The three tier cards each have a card title. Match the literal text
    // (no regex) since these are static headings that program staff signed
    // off on.
    await expect(page.getByText('Core Competencies', { exact: true })).toBeVisible();
    await expect(page.getByText('Cohort Questions', { exact: true })).toBeVisible();
    await expect(page.getByText('Intern Questions', { exact: true })).toBeVisible();

    // The Core summary card shows a disabled <input> with the seeded core
    // question count. SP3 Phase G seeded 7 core rubric rows. React controls
    // the value via the `value` prop, so [value="7"] CSS-attribute matching
    // is unreliable — assert against the DOM property via toHaveValue.
    const coreCard = page.locator('article.qs-editor-card').first();
    await expect(coreCard.locator('input[type="text"]').first()).toHaveValue('7');
  });

  test('cohort competency tier: add 1 rubric row to Riverbend and save', async ({ page }) => {
    await signInAsAdmin(page);

    // Riverbend is unbound (no cohort-tier set seeded for it). Navigate
    // directly to its editor URL rather than the `/new` chooser route — the
    // chooser exists, but loading the cohort directly is the more
    // representative admin flow once the URL is known.
    await open(page, `/admin/settings/questions/competency/cohort/${RIVERBEND_COHORT_ID}`);

    // The bound cohort name should appear in the heading; the loader passes
    // it through as boundCohortName.
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Riverbend/);

    // The cohort <select> is locked in edit mode (disabled) and pre-selected
    // to the cohort param. Just confirm it rendered.
    await expect(page.locator('#qs-cohort')).toBeVisible();

    // Add one rubric row.
    await page.getByRole('button', { name: /\+ Add Question/ }).click();
    await page.getByRole('button', { name: /Rubric Row/ }).click();
    const newRow = page.locator('[data-question-id]').last();
    await newRow.locator('input[id$="-label"]').fill('Site safety');

    // Save. The action redirects to /admin/settings/questions/competency?updated=1.
    // Same client-side fetch-then-navigate pattern as the personal-goals
    // editor — bump the URL-wait timeout above the default.
    await page.getByRole('button', { name: /Save Changes/ }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/questions\/competency(\?|$)/, {
      timeout: 15_000,
    });

    // Back on the competency index, the Riverbend row should now show up in
    // the Cohort Questions table. Match by the cohort name rather than the
    // rubric label, since the rubric label only appears inside the editor.
    await expect(page.getByText(/Riverbend/).first()).toBeVisible();
  });
});
