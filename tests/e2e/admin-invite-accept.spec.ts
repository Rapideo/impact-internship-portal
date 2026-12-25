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
  withDatabase,
} from './support';

const INVITED = { email: 'e2e-invited@example.com', password: 'Accepted-Invite-7391' };

// The page shows one login per employer, so the second test has an employer of its own.
const UNWANTED = 'e2e-unwanted@example.com';
const COLLEAGUE = { email: 'e2e-colleague@example.com', password: 'Colleague-Login-4826' };
const EMPLOYER_NAME = 'E2E Two Logins';

test.describe.configure({ mode: 'default' }); // one worker: the hooks below cover every test
async function clean() {
  await deleteAccounts([INVITED.email, UNWANTED, COLLEAGUE.email]);
  await withDatabase((sql) => sql`DELETE FROM public.employers WHERE name = ${EMPLOYER_NAME}`);
}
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

test("cancelling an invite removes only that login, not a colleague's added since", async ({
  page,
  browser,
}) => {
  test.slow(); // three browsers' worth of steps, close to half the usual limit
  const [employer] = await withDatabase(
    (sql) => sql`INSERT INTO public.employers (name) VALUES (${EMPLOYER_NAME}) RETURNING id`,
  );
  await signInAsAdmin(page);
  await open(page, `/admin/settings/employers/${employer!.id}`);
  await page.getByLabel('Email', { exact: true }).fill(UNWANTED);
  await page.getByRole('button', { name: 'Send invite' }).click();
  const link = await takeLink(page, UNWANTED);

  // Elsewhere, a colleague gets a login that works at once. This page still shows the invite.
  const other = await page.context().newPage();
  await open(other, '/admin/settings/users/new');
  await other.getByLabel('Email', { exact: true }).fill(COLLEAGUE.email);
  await other.getByLabel('Employer', { exact: true }).selectOption(EMPLOYER_NAME);
  await other.getByLabel('Set a password now').check();
  await other.getByPlaceholder('At least 12 characters').fill(COLLEAGUE.password);
  await other.getByRole('button', { name: 'Create User' }).click();
  await expect(other).toHaveURL(/\/admin\/settings\/users\?created=1$/);
  const theirs = await browser.newContext();
  const colleague = await theirs.newPage();
  await signInAsEmployer(colleague, COLLEAGUE);

  await page.getByRole('button', { name: 'Cancel invite' }).click();
  const cancelling = page.getByRole('dialog', { name: 'Cancel this invite?' });
  await expect(cancelling).toContainText(
    `The invitation link for ${UNWANTED} will stop working. You can re-invite later from this page.`,
  );
  await cancelling.getByRole('button', { name: 'Cancel Invite' }).click();
  await expect(page.getByText('Invite cancelled.')).toBeVisible();
  await expect(page.getByText(`Signed in as ${COLLEAGUE.email}.`)).toBeVisible();
  await expectLinkInvalid(browser, link);
  await open(colleague, '/employer/interns');
  await expect(colleague).toHaveURL(/\/employer\/interns$/);

  // Now the colleague's own login, which the dialog names.
  await expect(page).toHaveURL(/\?account=cancelled$/);
  await page.getByRole('button', { name: 'Revoke access' }).click();
  const revoking = page.getByRole('dialog', { name: 'Revoke this account?' });
  await expect(revoking).toContainText(
    `${COLLEAGUE.email} will lose access immediately. You can re-invite later from this page.`,
  );
  await revoking.getByRole('button', { name: 'Revoke Access' }).click();
  await expect(page.getByText('Access revoked.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send invite' })).toBeVisible();
  await colleague.goto('/employer/interns');
  await expect(colleague).toHaveURL(/\/login$/);
  await theirs.close();
});
