import { test, expect } from '@playwright/test';
import {
  ADMIN,
  clearFailedLogins,
  signInAsAdmin,
  signInAsEmployer,
  submitLogin,
  open,
} from './support';

test('landing page renders the portal heading', async ({ page }) => {
  await open(page, '/');
  // SP7 Phase D1 rebuild — the landing H1 now mirrors the prototype's hero
  // headline ("EXPAND YOUR OPPORTUNITIES."). Match against that.
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/expand your/i);
});

test('admin can sign in and lands on /admin', async ({ page }) => {
  await signInAsAdmin(page);
  // SP7 Phase E1 — admin home H1 is the prototype's "GOOD MORNING/AFTERNOON/
  // EVENING, <name>." greeting, now time-of-day dependent (app/lib/format.ts
  // greetingFor(), evaluated in America/Indiana/Indianapolis). Match any of
  // the three greetings and require a name character after the comma so this
  // still proves the signed-in user's name rendered, not just any heading.
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    /good (morning|afternoon|evening),\s*\S/i,
  );
});

test('employer can sign in and lands on /employer', async ({ page }) => {
  await signInAsEmployer(page);
  // SP7 Phase G — employer home H1 is "YOUR PROGRAM<br/>AT A GLANCE." The
  // <br> means text-content extraction concatenates with no space between
  // "PROGRAM" and "AT" — match a partial prefix instead.
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/your program/i);
});

test('employer hitting /admin is redirected to /employer', async ({ page }) => {
  await signInAsEmployer(page);

  await open(page, '/admin');
  await expect(page).toHaveURL(/\/employer$/);
});

test('unauthenticated user hitting /admin is redirected to /login', async ({ page }) => {
  await open(page, '/admin');
  await expect(page).toHaveURL(/\/login$/);
});

// Failed sign-ins count against the address, so these tests have their own.
test.describe('failed sign-ins', () => {
  test.describe.configure({ mode: 'default' });
  const IP = '203.0.113.10';
  const NOBODY = { email: 'e2e-nobody@example.com', password: 'NotTheRightPassword!' };
  test.use({ extraHTTPHeaders: { 'x-forwarded-for': IP } });
  const clear = () => clearFailedLogins({ ip: IP, emails: [NOBODY.email] });
  test.beforeEach(clear);
  test.afterEach(clear);

  test('invalid credentials surface an error', async ({ page }) => {
    await submitLogin(page, NOBODY);
    await expect(page.getByRole('alert')).toHaveText(/invalid email or password/i);
    await expect(page).toHaveURL(/\/login$/);
  });

  test('after ten failures even the right password is refused', async ({ page }) => {
    test.slow(); // eleven sign-ins, each checking a password hash
    for (let i = 1; i <= 10; i++) {
      // Loads the page afresh, so this is never the previous attempt's message.
      await submitLogin(page, NOBODY);
      await expect(page.getByRole('alert')).toHaveText(/invalid email or password/i);
    }
    await submitLogin(page, ADMIN);
    await expect(page.getByRole('alert')).toHaveText(/too many attempts/i);
    await open(page, '/admin');
    await expect(page).toHaveURL(/\/login$/);
  });
});

test('signed-in admin can sign out', async ({ page }) => {
  await signInAsAdmin(page);

  // SP7 Phase E1 — the AdminNav admin-chip uses "Logout" as the button text
  // (the prototype's exact wording). Employer nav uses "Sign out" instead;
  // see employer-login.spec.ts for the employer-side equivalent.
  await page.getByRole('button', { name: /logout/i }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Confirm session is actually gone — hitting /admin again should bounce to /login.
  await open(page, '/admin');
  await expect(page).toHaveURL(/\/login$/);
});

test('without email, the forgotten-password page says who to ask', async ({ page }) => {
  await open(page, '/login');
  await page.getByRole('link', { name: /recover password/i }).click();
  await expect(page).toHaveURL(/\/auth\/forgot$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contact your administrator.');
  await expect(page.getByRole('textbox')).toHaveCount(0);
});
