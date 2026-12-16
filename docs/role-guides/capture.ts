/**
 * Screenshot capture for the three role quick-start guides.
 *
 * Runs against STAGING (impact-dev, demo data). It signs in as the demo admin
 * and the demo employer, and confirms a demo intern's identity on the public
 * chooser, then navigates and screenshots. It never submits an assessment or
 * saves a form. Re-runnable.
 *
 * Deliberately NOT captured: Settings → Users and Settings → Program Info. On
 * staging those list real people's email addresses and contact details, and
 * this repo is public.
 *
 *   npx tsx docs/role-guides/capture.ts
 *
 * Overrides: BASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, EMPLOYER_EMAIL,
 *            EMPLOYER_PASSWORD, INTERN_EMPLOYER, INTERN_COHORT, INTERN_CODE.
 * The default intern has Personal Goals submitted and nothing else, so the
 * chooser shows one completed card and two open ones.
 */
import { chromium, type Page } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const BASE_URL = process.env.BASE_URL ?? 'https://staging--impact-portal-app.netlify.app';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'DevPassword123!';
const EMPLOYER_EMAIL = process.env.EMPLOYER_EMAIL ?? 'employer1@example.com';
const EMPLOYER_PASSWORD = process.env.EMPLOYER_PASSWORD ?? 'DevPassword123!';
const INTERN_EMPLOYER = process.env.INTERN_EMPLOYER ?? 'BlueSky Solar Contractors';
const INTERN_COHORT = process.env.INTERN_COHORT ?? 'BlueSky Solar — Spring 2026';
const INTERN_CODE = process.env.INTERN_CODE ?? 'IMP-26-6140';
const OUT_DIR = join(process.cwd(), 'docs', 'role-guides', 'screenshots');

const VIEWPORT = { width: 1366, height: 850 };
const MAX_HEIGHT = 2000; // guides crop from the top; no need for 10,000px lists
const FORM_HEIGHT = 1500; // forms: top of the form plus the action bar

const results: { name: string; ok: boolean; note?: string }[] = [];

async function shot(page: Page, name: string, maxHeight = MAX_HEIGHT) {
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(700); // fonts / charts
  // Hide Netlify's branch-deploy drawer if present.
  await page.evaluate(() => {
    for (const el of Array.from(document.body.children)) {
      const id = `${el.id} ${el.getAttribute('class') ?? ''}`;
      if (/netlify/i.test(id)) el.remove();
    }
  });
  // Grow the viewport to the capture height instead of using fullPage, so the
  // forms' fixed action bar sits at the bottom of the image, not across the middle.
  const full = await page.evaluate(() => document.documentElement.scrollHeight);
  const height = Math.max(VIEWPORT.height, Math.min(full, maxHeight));
  await page.setViewportSize({ width: VIEWPORT.width, height });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(OUT_DIR, `${name}.png`) });
  await page.setViewportSize(VIEWPORT);
  results.push({ name, ok: true });
  console.log(`  captured ${name}`);
}

async function go(page: Page, path: string) {
  await page.goto(`${BASE_URL}${path}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
}

async function capture(name: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    const note = (err as Error).message.split('\n')[0];
    results.push({ name, ok: false, note });
    console.log(`  SKIPPED ${name}: ${note}`);
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const ctxOpts = { viewport: VIEWPORT, deviceScaleFactor: 2 };
  console.log(`Capturing from ${BASE_URL}`);

  // ───────────── Admin ─────────────
  const adm = await (await browser.newContext(ctxOpts)).newPage();
  await go(adm, '/login');
  await adm.getByLabel(/email/i).fill(ADMIN_EMAIL);
  await adm.getByLabel(/password/i).fill(ADMIN_PASSWORD);
  await adm.getByRole('button', { name: /sign in/i }).click();
  await adm.waitForURL(/\/admin$/, { timeout: 30_000 });
  console.log('  signed in as admin');

  for (const [name, path, max] of [
    ['admin-home', '/admin', MAX_HEIGHT],
    ['admin-interns', '/admin/interns', 1300],
    ['admin-intern-new', '/admin/interns/new', MAX_HEIGHT],
    ['admin-employers', '/admin/settings/employers', 1300],
    ['admin-assessments', '/admin/assessments', MAX_HEIGHT],
    ['admin-self-results', '/admin/self-assessment-results', 1300],
    ['admin-reports', '/admin/reports', 2400],
    ['admin-users-new', '/admin/settings/users/new', MAX_HEIGHT],
    ['admin-phases', '/admin/settings/phases', 1300],
    ['admin-factors', '/admin/settings/participation-factors', 1300],
    ['admin-questions', '/admin/settings/questions', 1300],
  ] as const) {
    await capture(name, async () => {
      await go(adm, path);
      if (name === 'admin-reports') await adm.waitForTimeout(1200);
      await shot(adm, name, max);
    });
  }

  let adminInternId = '';
  await capture('admin-intern-detail', async () => {
    await go(adm, '/admin/interns');
    const href = await adm
      .locator('a[href^="/admin/interns/"]:not([href$="/new"])')
      .first()
      .getAttribute('href');
    adminInternId = (href ?? '').split('/').pop() ?? '';
    if (!href) throw new Error('no intern link');
    await go(adm, href);
    await shot(adm, 'admin-intern-detail', 2600);
  });

  await capture('admin-intern-issued', async () => {
    if (!adminInternId) throw new Error('no internId');
    // The "ID issued" callout is driven by the query string alone, so it can be
    // shown for an existing intern without creating one.
    await go(adm, `/admin/interns/${adminInternId}?issued=1`);
    await shot(adm, 'admin-intern-issued', 1100);
  });

  await capture('admin-employer-detail', async () => {
    await go(adm, '/admin/settings/employers');
    const row = adm.locator('table.assessments tbody tr').first();
    await row.waitFor({ timeout: 15_000 });
    await row.click();
    await adm.waitForURL(/\/admin\/settings\/employers\/[0-9a-f-]+$/, { timeout: 15_000 });
    await shot(adm, 'admin-employer-detail');
  });

  await capture('admin-competency-new', async () => {
    if (!adminInternId) throw new Error('no internId');
    await go(adm, `/admin/assessments/competency/new?internId=${adminInternId}`);
    await shot(adm, 'admin-competency-new', FORM_HEIGHT);
  });

  // ───────────── Employer ─────────────
  const emp = await (await browser.newContext(ctxOpts)).newPage();

  await capture('login', async () => {
    await go(emp, '/login');
    await emp.getByLabel(/email/i).waitFor({ timeout: 20_000 });
    await shot(emp, 'login');
  });

  await capture('forgot-password', async () => {
    await go(emp, '/auth/forgot');
    await shot(emp, 'forgot-password');
  });

  await go(emp, '/login');
  await emp.getByLabel(/email/i).fill(EMPLOYER_EMAIL);
  await emp.getByLabel(/password/i).fill(EMPLOYER_PASSWORD);
  await emp.getByRole('button', { name: /sign in/i }).click();
  await emp.waitForURL(/\/employer$/, { timeout: 30_000 });
  console.log('  signed in as employer');

  for (const [name, path] of [
    ['employer-home', '/employer'],
    ['employer-cohorts', '/employer/cohorts'],
    ['employer-interns', '/employer/interns'],
    ['employer-assessments', '/employer/assessments'],
    ['employer-reports', '/employer/reports'],
    ['employer-profile', '/employer/profile'],
    ['employer-roles', '/employer/roles'],
  ] as const) {
    await capture(name, async () => {
      await go(emp, path);
      if (name === 'employer-reports') await emp.waitForTimeout(1200);
      await shot(emp, name);
    });
  }

  await capture('employer-cohort-detail', async () => {
    await go(emp, '/employer/cohorts');
    const href = await emp.locator('a[href^="/employer/cohorts/"]').first().getAttribute('href');
    if (!href) throw new Error('no cohort link');
    await go(emp, href);
    await shot(emp, 'employer-cohort-detail');
  });

  let internPath = '';
  await capture('employer-intern-detail', async () => {
    await go(emp, '/employer/interns');
    internPath =
      (await emp.locator('a[href^="/employer/interns/"]').first().getAttribute('href')) ?? '';
    if (!internPath) throw new Error('no intern link');
    await go(emp, internPath);
    await shot(emp, 'employer-intern-detail');
  });
  const internId = internPath.split('/').pop() ?? '';

  await capture('employer-assessments-picker', async () => {
    await go(emp, '/employer/assessments');
    await emp.getByRole('button').filter({ hasText: /competency/i }).first().click();
    await emp.getByRole('dialog').waitFor({ timeout: 10_000 });
    await shot(emp, 'employer-assessments-picker');
  });

  await capture('employer-competency-new', async () => {
    if (!internId) throw new Error('no internId');
    await go(emp, `/employer/competency/new?internId=${internId}`);
    await shot(emp, 'employer-competency-new', FORM_HEIGHT);
  });

  await capture('employer-exit-survey', async () => {
    if (!internId) throw new Error('no internId');
    await go(emp, `/employer/exit-survey?internId=${internId}`);
    await shot(emp, 'employer-exit-survey', FORM_HEIGHT);
  });

  // ───────────── Intern (anonymous) ─────────────
  const intern = await (await browser.newContext(ctxOpts)).newPage();

  await capture('public-home', async () => {
    await go(intern, '/');
    await shot(intern, 'public-home');
  });

  await capture('intern-gate', async () => {
    await go(intern, '/intern/assessments');
    await intern.getByLabel('Employer').waitFor({ timeout: 20_000 });
    await shot(intern, 'intern-gate');
  });

  await capture('intern-gate-filled', async () => {
    await intern.getByLabel('Employer').selectOption({ label: INTERN_EMPLOYER });
    await intern.getByLabel('Cohort').selectOption({ label: INTERN_COHORT });
    await intern.getByLabel('Intern ID').fill(INTERN_CODE);
    await shot(intern, 'intern-gate-filled');
  });

  await capture('intern-cards', async () => {
    await intern.getByRole('button', { name: /confirm/i }).click();
    await intern.getByText(/not you\? switch/i).waitFor({ timeout: 20_000 });
    await shot(intern, 'intern-cards');
  });

  await capture('intern-form', async () => {
    await go(intern, '/intern/midpoint-reflection');
    await intern.waitForURL(/midpoint-reflection/, { timeout: 15_000 });
    await shot(intern, 'intern-form', FORM_HEIGHT);
  });

  await capture('intern-confirmation', async () => {
    await go(intern, '/intern/confirmation?type=personal-goals');
    await shot(intern, 'intern-confirmation');
  });

  await browser.close();

  console.log('\n=== capture summary ===');
  for (const r of results) {
    console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name}${r.note ? ` — ${r.note}` : ''}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} captured.`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
