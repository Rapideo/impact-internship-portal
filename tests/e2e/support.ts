import { createHash } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import postgres from 'postgres';
import { databaseUrl } from './env';

export interface Account {
  email: string;
  password: string;
}

/** Made by `admin:create`; `db:seed` then gives each its role. */
export const ADMIN: Account = {
  email: process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com',
  password: process.env.E2E_ADMIN_PASSWORD ?? 'DevPassword123!',
};
export const EMPLOYER: Account = {
  email: process.env.E2E_EMPLOYER_EMAIL ?? 'employer1@example.com',
  password: process.env.E2E_EMPLOYER_PASSWORD ?? 'DevPassword123!',
};

/**
 * Wait until React runs the page. Until then it shows the server's HTML, and anything chosen in
 * a form is lost. `<ScrollRestoration>` in app/root.tsx sets this once the page has started.
 */
export const appRunning = (page: Page) =>
  page.waitForFunction(() => window.history.scrollRestoration === 'manual');

/** Open an address and wait until the page there can be used. */
export async function open(page: Page, url: string) {
  await page.goto(url);
  await appRunning(page);
}

export async function submitLogin(page: Page, { email, password }: Account) {
  await open(page, '/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
}

export async function signInAsAdmin(page: Page) {
  await submitLogin(page, ADMIN);
  await expect(page).toHaveURL(/\/admin$/);
}

export async function signInAsEmployer(page: Page, account = EMPLOYER) {
  await submitLogin(page, account);
  await expect(page).toHaveURL(/\/employer$/);
}

export async function withDatabase<T>(run: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
}

/**
 * Failed sign-ins and Intern IDs count against an address for 15 minutes, across runs. A test
 * that fails on purpose takes an address of its own (`x-forwarded-for`), one per spec file,
 * and clears it before and after.
 */
export const clearFailedInternIds = (ip: string) =>
  withDatabase((sql) => sql`DELETE FROM public.identity_attempts WHERE ip = ${ip}`);

export function clearFailedLogins({ ip, emails }: { ip: string; emails: string[] }) {
  // Stored hashed; see app/lib/login-throttle.server.ts.
  const keys = [`ip:${ip}`, ...emails.map((email) => `email:${email}`)].map((key) =>
    createHash('sha256').update(key).digest('hex'),
  );
  return withDatabase((sql) => sql`DELETE FROM public.login_attempts WHERE key IN ${sql(keys)}`);
}

/** Remove accounts a test made, with their sessions, profiles and unused one-time links. */
export const deleteAccounts = (emails: string[]) =>
  withDatabase(async (sql) => {
    const users = await sql`DELETE FROM auth.users WHERE email IN ${sql(emails)} RETURNING id`;
    const ids = users.map((user) => user.id as string);
    if (ids.length) await sql`DELETE FROM auth.verifications WHERE value IN ${sql(ids)}`;
  });

/** Copy the one-time link shown to the admin, as they would. */
export async function takeLink(page: Page, email: string): Promise<string> {
  const callout = page.getByTestId('one-time-link');
  await expect(callout).toContainText(`Send this link to ${email} yourself.`);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await callout.getByRole('button', { name: 'Copy' }).click();
  await expect(callout.getByRole('button')).toHaveText('Copied');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await expect(callout.getByRole('textbox')).toHaveValue(link);
  return link;
}

/** Opened in a browser of its own: anyone signed in would be sent on from /login. */
export async function expectLinkInvalid(browser: Browser, link: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await open(page, link);
  await expect(page).toHaveURL(/\/login\?error=link-invalid$/);
  await expect(page.getByRole('alert')).toHaveText(/no longer valid\. Ask your administrator/);
  await context.close();
}
