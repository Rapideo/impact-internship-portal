// An admin invites an employer and passes the link on, because no email is configured here.
// The new person opens it in a browser of their own.
import { test, expect } from '@playwright/test';
import {
  deleteAccounts,
  expectLinkInvalid,
  signInAsAdmin,
  signInAsEmployer,
  takeLink,
  open,
} from './support';

const INVITED = { email: 'e2e-invited@example.com', password: 'Accepted-Invite-7391' };

const clean = () => deleteAccounts([INVITED.email]);
test.beforeEach(clean);
test.afterEach(clean);

test('an invited employer sets a password and signs in, and the link works once', async ({
  page,
  browser,
}) => {
  await signInAsAdmin(page);
  await open(page, '/admin/settings/users/new');
  await page.getByLabel('Email', { exact: true }).fill(INVITED.email);
  await page.getByLabel('Employer', { exact: true }).selectOption('Riverbend Manufacturing');
  await page.getByLabel('Send invite email').check();
  await page.getByRole('button', { name: 'Create User' }).click();
  const link = await takeLink(page, INVITED.email);

  const theirs = await browser.newContext();
  const invited = await theirs.newPage();
  await open(invited, link);
  await expect(invited).toHaveURL(/\/auth\/accept/);
  await invited.getByLabel('New password').fill(INVITED.password);
  await invited.getByLabel('Confirm password').fill(INVITED.password);
  await invited.getByRole('button', { name: /save password/i }).click();
  await expect(invited).toHaveURL(/\/employer$/);
  await expect(invited.locator('.employer-chip__name')).toContainText('Riverbend');

  await invited.getByRole('button', { name: /sign out/i }).click();
  await expect(invited).toHaveURL(/\/login$/);
  await signInAsEmployer(invited, INVITED);

  await expectLinkInvalid(browser, link);
  await theirs.close();
});
