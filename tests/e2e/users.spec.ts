// Settings -> Users: creating an account, passing on a reset link, and deactivating someone.
import { test, expect, type Page } from '@playwright/test';
import {
  clearFailedLogins,
  deleteAccounts,
  expectLinkInvalid,
  signInAsAdmin,
  signInAsEmployer,
  submitLogin,
  takeLink,
  type Account,
  open,
} from './support';

const CREATED = { email: 'e2e-created@example.com', password: 'Created-Account-5512' };
const FORGETFUL = { email: 'e2e-forgetful@example.com', password: 'Forgotten-Words-8264' };
const LEAVER = { email: 'e2e-leaver@example.com', password: 'Leaving-Shortly-3907' };
const EMAILS = [CREATED, FORGETFUL, LEAVER].map((account) => account.email);

// Two tests sign in with a refused password on purpose, which counts against the address.
const IP = '203.0.113.11';
test.use({ extraHTTPHeaders: { 'x-forwarded-for': IP } });

test.describe.configure({ mode: 'default' }); // one worker: the hooks below cover every test
const clean = () =>
  Promise.all([deleteAccounts(EMAILS), clearFailedLogins({ ip: IP, emails: EMAILS })]);
test.beforeEach(clean);
test.afterEach(clean);

/** As a signed-in admin, make an employer account and open its Manage page. */
async function createEmployer(page: Page, { email, password }: Account) {
  await open(page, '/admin/settings/users');
  await page.getByRole('link', { name: /\+ New User/i }).click();
  await expect(page).toHaveURL(/\/admin\/settings\/users\/new$/);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Role', { exact: true }).selectOption('employer');
  await page.getByLabel('Employer', { exact: true }).selectOption('Riverbend Manufacturing');
  await page.getByLabel('Set a password now').check();
  await page.getByPlaceholder('At least 12 characters').fill(password);
  await page.getByRole('button', { name: 'Create User' }).click();
  await expect(page).toHaveURL(/\/admin\/settings\/users(\?created=1)?$/);
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toBeVisible();
  await row.getByRole('link').click();
  await expect(page.getByRole('heading', { name: email })).toBeVisible();
}

test('admin creates an employer user with a password, who can sign in', async ({
  page,
  browser,
}) => {
  await signInAsAdmin(page);
  await createEmployer(page, CREATED);
  const theirs = await browser.newContext();
  await signInAsEmployer(await theirs.newPage(), CREATED);
  await theirs.close();
});

test('a reset link sets a new password once, and the old one stops working', async ({
  page,
  browser,
}) => {
  await signInAsAdmin(page);
  await createEmployer(page, FORGETFUL);
  await page.getByRole('button', { name: 'Create reset link' }).click();
  const link = await takeLink(page, FORGETFUL.email);

  const theirs = await browser.newContext();
  const person = await theirs.newPage();
  const changed = { ...FORGETFUL, password: 'Remembered-Now-6150' };
  await open(person, link);
  await person.getByLabel('New password').fill(changed.password);
  await person.getByLabel('Confirm password').fill(changed.password);
  await person.getByRole('button', { name: /save new password/i }).click();
  await expect(person).toHaveURL(/\/login\?reset=ok$/);
  await expect(person.getByRole('alert')).toHaveText(/password updated/i);

  await submitLogin(person, FORGETFUL);
  await expect(person.getByRole('alert')).toHaveText(/invalid email or password/i);
  await signInAsEmployer(person, changed);

  await expectLinkInvalid(browser, link);
  await theirs.close();
});

test('deactivating someone ends the session they are using', async ({ page, browser }) => {
  await signInAsAdmin(page);
  await createEmployer(page, LEAVER);

  const theirs = await browser.newContext();
  const person = await theirs.newPage();
  await signInAsEmployer(person, LEAVER);
  await open(person, '/employer/interns');
  await expect(person).toHaveURL(/\/employer\/interns$/);

  await page.getByRole('button', { name: 'Deactivate' }).click();
  await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible();

  await person
    .getByRole('link', { name: /^Cohorts$/ })
    .first()
    .click();
  await expect(person).toHaveURL(/\/login$/);
  await submitLogin(person, LEAVER);
  await expect(person.getByRole('alert')).toHaveText(/invalid email or password/i);
  await theirs.close();
});
