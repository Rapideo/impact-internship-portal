/**
 * Screenshot capture for the Equus Quick Start & Testing Guide.
 *
 * Logs into the STAGING app (impact-dev, populated with demo data) as the admin
 * and captures the screens referenced by the guide. Read-only: it navigates and
 * screenshots; it never submits a form or mutates data. Re-runnable.
 *
 *   npx tsx docs/quick-start-guide/capture.ts
 *
 * Override the target with BASE_URL / ADMIN_EMAIL / ADMIN_PASSWORD env vars.
 * Set ONLY=users-list,phases to recapture just those shots.
 *
 * Screenshots are public, so they show fictional accounts only: the Users table
 * is rewritten in the browser with demo rows before its screenshot, and every
 * shot is refused if a non-example.com address is on the page.
 */
import { chromium, type Page, type BrowserContext } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const BASE_URL = process.env.BASE_URL ?? 'https://staging--impact-portal-app.netlify.app';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'DevPassword123!';
const OUT_DIR = join(process.cwd(), 'docs', 'quick-start-guide', 'screenshots');

const ONLY = (process.env.ONLY ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/** Fictional accounts shown in the Users screenshot: email, role, employer, status. */
const DEMO_USERS = [
  ['admin@example.com', 'Admin', '—', 'Active'],
  ['program.lead@example.com', 'Admin', '—', 'Active'],
  ['former.admin@example.com', 'Admin', '—', 'Deactivated'],
  ['riverbend@example.com', 'Employer', 'Riverbend Manufacturing', 'Active'],
  ['bluesky@example.com', 'Employer', 'BlueSky Solar Contractors', 'Active'],
  ['capitolcity@example.com', 'Employer', 'Capitol City Logistics', 'Invited'],
  ['hoosierbakery@example.com', 'Employer', 'Hoosier Heritage Bakery', 'Active'],
  ['hopebridge@example.com', 'Employer', 'Hopebridge Staffing Solutions', 'Active'],
];

/** Throws if the page shows any address outside example.com. */
async function assertNoRealEmails(page: Page) {
  const text = await page.evaluate(() =>
    [
      document.body.innerText,
      ...Array.from(document.querySelectorAll('input, textarea')).map(
        (el) => (el as HTMLInputElement).value,
      ),
    ].join('\n'),
  );
  const real = (text.match(/[\w.%+-]+@[\w.-]+/g) ?? []).filter(
    (e) => !/@([\w-]+\.)*example\.com$/i.test(e),
  );
  // Count only: the addresses themselves don't belong in a log either.
  if (real.length) throw new Error(`${real.length} non-example.com address(es) on the page`);
}

/** Replaces every Users row, cloning a real row of the same status for its pill. */
async function useDemoUsers(page: Page) {
  await page.locator('table.assessments tbody tr').first().waitFor({ timeout: 15_000 });
  await page.evaluate((users) => {
    const tbody = document.querySelector('table.assessments tbody')!;
    const rows = Array.from(tbody.querySelectorAll('tr'));
    const demo = users.map(([email, role, employer, status]) => {
      const source = rows.find((row) => row.cells[3]?.textContent?.trim() === status);
      if (!source) throw new Error(`no ${status} row to copy the status pill from`);
      const row = source.cloneNode(true) as HTMLTableRowElement;
      row.cells[0]!.textContent = email!;
      row.cells[1]!.textContent = role!;
      row.cells[2]!.textContent = employer!;
      return row;
    });
    tbody.replaceChildren(...demo);
  }, DEMO_USERS);
}

const results: { name: string; ok: boolean; note?: string }[] = [];

async function shot(page: Page, name: string, fullPage = true) {
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(600); // let fonts/charts settle
  await assertNoRealEmails(page);
  await page.screenshot({ path: join(OUT_DIR, `${name}.png`), fullPage });
  results.push({ name, ok: true });
  console.log(`  captured ${name}`);
}

async function go(page: Page, path: string) {
  await page.goto(`${BASE_URL}${path}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
}

async function capture(name: string, fn: () => Promise<void>) {
  if (ONLY.length && !ONLY.includes(name)) return;
  try {
    await fn();
  } catch (err) {
    results.push({ name, ok: false, note: (err as Error).message.split('\n')[0] });
    console.log(`  SKIPPED ${name}: ${(err as Error).message.split('\n')[0]}`);
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const context: BrowserContext = await browser.newContext({
    viewport: { width: 1366, height: 850 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  console.log(`Capturing from ${BASE_URL}`);

  // --- Public login page (before auth) ---
  await capture('login', async () => {
    await go(page, '/login');
    await page.getByLabel(/email/i).waitFor({ timeout: 20_000 });
    await shot(page, 'login', false);
  });

  // --- Sign in ---
  await go(page, "/login");
  await page.getByLabel(/email/i).fill(ADMIN_EMAIL);
  await page.getByLabel(/password/i).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL(/\/admin$/, { timeout: 30_000 });
  console.log('  signed in as admin');

  await capture('admin-home', async () => {
    await go(page, '/admin');
    await shot(page, 'admin-home');
  });

  await capture('interns-list', async () => {
    await go(page, '/admin/interns');
    await shot(page, 'interns-list');
  });

  let internId = '';
  await capture('intern-detail', async () => {
    await go(page, '/admin/interns');
    const link = page.locator('a[href^="/admin/interns/"]:not([href$="/new"])').first();
    await link.waitFor({ timeout: 15_000 });
    const href = await link.getAttribute('href');
    internId = (href ?? '').split('/').pop() ?? '';
    await link.click();
    await page.waitForURL(/\/admin\/interns\/[0-9a-f-]+$/, { timeout: 15_000 });
    await shot(page, 'intern-detail');
  });

  await capture('intern-new', async () => {
    await go(page, '/admin/interns/new');
    await shot(page, 'intern-new');
  });

  await capture('employers-list', async () => {
    await go(page, '/admin/settings/employers');
    await shot(page, 'employers-list');
  });

  await capture('employer-detail', async () => {
    await go(page, '/admin/settings/employers');
    // Rows are <tr onClick={navigate(...)}>, not anchors.
    const row = page.locator('table.assessments tbody tr').first();
    await row.waitFor({ timeout: 15_000 });
    await row.click();
    await page.waitForURL(/\/admin\/settings\/employers\/[0-9a-f-]+$/, { timeout: 15_000 });
    await shot(page, 'employer-detail');
  });

  await capture('assessments-list', async () => {
    await go(page, '/admin/assessments');
    await shot(page, 'assessments-list');
  });

  // The competency assessment form (question engine). Competency is started via
  // a modal intern-picker, so navigate straight to the form for an intern.
  await capture('competency-new', async () => {
    if (!internId) throw new Error('no internId captured from intern-detail');
    await go(page, `/admin/assessments/competency/new?internId=${internId}`);
    await shot(page, 'competency-new');
  });

  await capture('self-assessment-results', async () => {
    await go(page, '/admin/self-assessment-results');
    await shot(page, 'self-assessment-results');
  });

  await capture('reports', async () => {
    await go(page, '/admin/reports');
    await page.waitForTimeout(1200); // charts
    await shot(page, 'reports');
  });

  await capture('settings-index', async () => {
    await go(page, '/admin/settings');
    await shot(page, 'settings-index');
  });

  await capture('users-list', async () => {
    await go(page, '/admin/settings/users');
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await useDemoUsers(page);
    await shot(page, 'users-list');
  });

  await capture('users-new', async () => {
    await go(page, '/admin/settings/users/new');
    await shot(page, 'users-new');
  });

  await capture('phases', async () => {
    await go(page, '/admin/settings/phases');
    await shot(page, 'phases');
  });

  await capture('participation-factors', async () => {
    await go(page, '/admin/settings/participation-factors');
    await shot(page, 'participation-factors');
  });

  await capture('questions', async () => {
    await go(page, '/admin/settings/questions');
    await shot(page, 'questions');
  });

  // --- Public intern self-assessment chooser, from a clean (logged-out) context ---
  await capture('intern-chooser', async () => {
    const anon = await browser.newContext({
      viewport: { width: 1366, height: 850 },
      deviceScaleFactor: 2,
    });
    const anonPage = await anon.newPage();
    await anonPage.goto(`${BASE_URL}/intern/assessments`, {
      waitUntil: 'domcontentloaded',
      timeout: 45_000,
    });
    await anonPage.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await anonPage.waitForTimeout(800);
    // Strip Netlify's deploy-preview drawer (a fixed bar pinned to the bottom)
    // so it doesn't appear in the published guide.
    await anonPage.evaluate(() => {
      for (const el of Array.from(document.body.children)) {
        const id = `${el.id} ${el.getAttribute('class') ?? ''}`;
        if (/netlify/i.test(id)) el.remove();
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const s = getComputedStyle(el);
        if (s.position === 'fixed' && parseFloat(s.bottom || '999') <= 1 && el.offsetHeight < 90) {
          el.style.display = 'none';
        }
      }
    });
    await anonPage.waitForTimeout(150);
    await assertNoRealEmails(anonPage);
    await anonPage.screenshot({ path: join(OUT_DIR, 'intern-chooser.png'), fullPage: true });
    results.push({ name: 'intern-chooser', ok: true });
    console.log('  captured intern-chooser');
    await anon.close();
  });

  await browser.close();

  console.log('\n=== capture summary ===');
  for (const r of results) {
    console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name}${r.note ? ` — ${r.note}` : ''}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} captured.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
