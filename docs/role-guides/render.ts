/**
 * Render the three role quick-start guides to print-ready PDFs (US Letter)
 * using headless Chromium via Playwright. Re-runnable; uses the committed
 * screenshots, so no live environment is needed.
 *
 *   npx tsx docs/role-guides/render.ts            # all three
 *   npx tsx docs/role-guides/render.ts intern     # just one (intern|employer|admin)
 */
import { chromium, type Browser } from 'playwright';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'docs', 'role-guides');

const GUIDES = [
  { key: 'intern', html: 'intern-guide.html', pdf: 'Equus-Portal-Intern-Quick-Start.pdf', title: 'Intern Quick Start' },
  { key: 'employer', html: 'employer-guide.html', pdf: 'Equus-Portal-Employer-Quick-Start.pdf', title: 'Employer Quick Start' },
  { key: 'admin', html: 'admin-guide.html', pdf: 'Equus-Portal-Admin-Quick-Start.pdf', title: 'Admin Quick Start' },
] as const;

const footer = (title: string) => `
  <div style="width:100%; font-family:'IBM Plex Mono', monospace; font-size:7px;
              letter-spacing:0.08em; text-transform:uppercase; color:#5b6480;
              padding:0 0.7in; display:flex; justify-content:space-between; align-items:center;">
    <span>Equus Internship Portal &middot; ${title}</span>
    <span>Page <span class="pageNumber"></span> / <span class="totalPages"></span></span>
  </div>`;

async function render(browser: Browser, guide: (typeof GUIDES)[number]): Promise<boolean> {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(join(DIR, guide.html)).href, { waitUntil: 'networkidle' });
  // Web fonts and every screenshot must be decoded before printing.
  const broken = await page.evaluate(async () => {
    await (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready;
    await Promise.all(
      Array.from(document.images).map((img) =>
        img.complete ? Promise.resolve() : img.decode().catch(() => undefined),
      ),
    );
    return Array.from(document.images)
      .filter((img) => img.naturalWidth === 0)
      .map((img) => img.getAttribute('src'));
  });
  await page.emulateMedia({ media: 'print' });

  // Pagination guard: each .page must fit the printable area (11in minus the
  // 0.6in footer margin), or it spills a sliver onto a blank extra page.
  const LIMIT = Math.round(10.4 * 96);
  const heights = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.page')).map((el) =>
      Math.round(el.getBoundingClientRect().height),
    ),
  );
  const over = heights.map((h, i) => ({ page: i + 1, h })).filter(({ h }) => h > LIMIT + 0.5);

  await page.pdf({
    path: join(DIR, guide.pdf),
    format: 'Letter',
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: '<div></div>',
    footerTemplate: footer(guide.title),
    margin: { top: '0', right: '0', bottom: '0.6in', left: '0' },
  });
  await page.close();

  console.log(`${guide.pdf} — ${heights.length} pages`);
  for (const src of broken) console.warn(`  MISSING IMAGE: ${src}`);
  for (const o of over) console.warn(`  page ${o.page} overflows: ${o.h}px (over by ${o.h - LIMIT}px)`);
  return broken.length === 0 && over.length === 0;
}

async function main() {
  const only = process.argv[2];
  const guides = GUIDES.filter((g) => !only || g.key === only);
  if (!guides.length) throw new Error(`Unknown guide "${only}". Use intern, employer or admin.`);
  const browser = await chromium.launch();
  let ok = true;
  for (const g of guides) ok = (await render(browser, g)) && ok;
  await browser.close();
  if (!ok) {
    console.error('\nFix the warnings above: a missing image or an overflowing page ships a broken PDF.');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
