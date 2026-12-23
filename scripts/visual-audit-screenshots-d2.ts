// SP7 Phase D2 visual-audit capture — intern flow only.
//
// The 3 form pages need a confirmed intern-identity cookie or they redirect
// to /intern/assessments. We satisfy the gate via a POST submit against the
// real action handler (seeded intern IMP-26-1042, in the cohort and
// employer below). After the redirect we have a signed cookie in the BrowserContext
// and can capture each form + the confirmation page.

import { chromium, type Browser, type BrowserContext } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_URL, withServer } from '../tests/e2e/server';

const PROTOTYPE_DIR = 'C:/Projects/impact-prototype/Prototypes/PROTOTYPE';
const OUT_DIR = 'docs/superpowers/visual-fidelity-screenshots/2026-05-18-sp7-d2';
const VIEWPORT = { width: 1440, height: 900 } as const;

// See db/seed-data/interns.ts.
const IDENTITY = {
  internCode: 'IMP-26-1042',
  employerId: '11111111-1111-1111-1111-111111111101',
  cohortId: '33333333-3333-3333-3333-333333333301',
};

type Pair = { slug: string; prototype?: string; prodPath: string; needsIdentity: boolean };

const PAIRS: Pair[] = [
  {
    slug: 'intern-assessments-gate',
    prototype: 'intern-assessments.html',
    prodPath: '/intern/assessments',
    needsIdentity: false,
  },
  {
    slug: 'intern-assessments-confirmed',
    prototype: 'intern-assessments.html',
    prodPath: '/intern/assessments',
    needsIdentity: true,
  },
  {
    slug: 'intern-personal-goals',
    prototype: 'personal-goals.html',
    prodPath: '/intern/personal-goals',
    needsIdentity: true,
  },
  {
    slug: 'intern-midpoint-reflection',
    prototype: 'midpoint-reflection.html',
    prodPath: '/intern/midpoint-reflection',
    needsIdentity: true,
  },
  {
    slug: 'intern-participant-feedback',
    prototype: 'participant-feedback.html',
    prodPath: '/intern/participant-feedback',
    needsIdentity: true,
  },
  {
    slug: 'intern-confirmation',
    prototype: 'assessment-confirmation.html',
    prodPath: '/intern/confirmation?type=personal-goals',
    needsIdentity: false,
  },
];

async function confirmIdentity(context: BrowserContext): Promise<void> {
  // Bypass the client-side cascade by POSTing the form directly to the
  // server action. The action signs + Set-Cookie's the identity; the
  // BrowserContext request helper funnels Set-Cookie into the context's
  // cookie jar automatically.
  const form = new URLSearchParams({ intent: 'confirm', ...IDENTITY });
  const resp = await context.request.post(`${APP_URL}/intern/assessments`, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: form.toString(),
    maxRedirects: 0,
  });
  console.log(`identity confirm: HTTP ${resp.status()}`);
  // Verify the cookie landed by hitting /intern/assessments and checking
  // for the post-confirm "Submitted" / chooser-card markup.
  const page = await context.newPage();
  await page.setViewportSize(VIEWPORT);
  await page.goto(`${APP_URL}/intern/assessments`, { waitUntil: 'networkidle' });
  const isConfirmed = await page.evaluate(
    () => !!document.querySelector('[data-testid="identity-confirmed-chip"]'),
  );
  await page.close();
  if (!isConfirmed) throw new Error('The intern identity was not accepted.');
}

async function capture(context: BrowserContext, url: string, outPath: string): Promise<void> {
  const page = await context.newPage();
  await page.setViewportSize(VIEWPORT);
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
  } catch {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: outPath, fullPage: true });
  await page.close();
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser: Browser = await chromium.launch();
  const anonCtx = await browser.newContext();
  const identCtx = await browser.newContext();
  console.log(`Confirming identity for intern ${IDENTITY.internCode} …`);
  await confirmIdentity(identCtx);

  for (const pair of PAIRS) {
    console.log(`  • ${pair.slug}`);
    if (pair.prototype) {
      const proto = pathToFileURL(path.join(PROTOTYPE_DIR, pair.prototype)).href;
      await capture(anonCtx, proto, path.join(OUT_DIR, `${pair.slug}__a-prototype.png`));
    }
    const ctx = pair.needsIdentity ? identCtx : anonCtx;
    await capture(
      ctx,
      `${APP_URL}${pair.prodPath}`,
      path.join(OUT_DIR, `${pair.slug}__b-production.png`),
    );
  }

  await browser.close();
  console.log(`\nDone. Screenshots in ${OUT_DIR}/`);
}

withServer(main).catch((e) => {
  console.error(e);
  process.exit(1);
});
