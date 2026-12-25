// tests/e2e/reports.spec.ts
// Reports dashboard happy-path. Mirrors the login flow in
// tests/e2e/admin-crud.spec.ts and tests/e2e/employer-login.spec.ts.

import { test, expect } from '@playwright/test';
import { signInAsAdmin, signInAsEmployer, open } from './support';

test.describe('Reports dashboard', () => {
  test('admin sees the global reports dashboard and can scope by employer', async ({ page }) => {
    await signInAsAdmin(page);

    await open(page, '/admin/reports');
    await expect(page.getByRole('heading', { name: /program reports/i })).toBeVisible();
    // Global scope shows the Employers KPI tile. exact:true so we match the
    // KPI label and not the scope bar's "All Employers" option.
    await expect(page.getByText('Employers', { exact: true })).toBeVisible();
    await expect(page.locator('.reports-scopebar__chip')).toContainText(/program-wide/i);

    // Scope to one employer via the filter; the chart heading flips to cohort.
    await page.getByLabel(/filter by employer/i).selectOption({ label: 'Riverbend Manufacturing' });
    await expect(page.locator('.reports-scopebar__chip')).toContainText('Riverbend');
    await expect(page.getByText('Interns by Cohort')).toBeVisible();
  });

  test('employer sees only their own scoped reports', async ({ page }) => {
    await signInAsEmployer(page);

    // Nav and Quick Links both render a "Reports" link; .first() picks the nav entry.
    await page
      .getByRole('link', { name: /^Reports$/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/employer\/reports/);
    await expect(page.getByRole('heading', { name: /your reports/i })).toBeVisible();
    // Employer scope omits the global-only Employers KPI tile and pins scope.
    await expect(page.getByText('Employers', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Interns by Cohort')).toBeVisible();
  });
});
