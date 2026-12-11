import { test, expect } from '@playwright/test';

const actor = {
  Id: 'scraper-reviewer', _id: 'scraper-reviewer', firstName: 'Scraper', lastName: 'Reviewer',
  role: { name: 'admin' }, permissions: ['scraping_view', 'scraping_manage'], assignedSellers: [],
};
const job = (Status, values = {}) => ({
  Id: 'job-recorded-one', JobType: 'SCRAPE', TargetType: 'SELLER', TargetId: 'seller-one', Status,
  TotalAsins: 5, CompletedAsins: 2, FailedAsins: 1, SkippedAsins: 1, CancelledAsins: 1,
  CreatedAt: '2026-11-30T10:00:00', RecoveryPending: false, ...values,
});

async function openDashboard(page, jobs) {
  const state = { jobs, cancellations: [], retries: [], dialogs: [] };
  page.on('dialog', async dialog => { state.dialogs.push(dialog.message()); await dialog.accept(); });
  await page.addInitScript(() => localStorage.setItem('retailops_onboarding_complete', 'true'));
  await page.route('**/socket.io/**', route => route.abort());
  await page.routeWebSocket('**/socket.io/**', socket => socket.close());
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const send = json => route.fulfill({ status: 200, json });
    if (path === '/api/auth/me') return send({ success: true, data: actor });
    if (path === '/api/scraper/health') return send({ success: true, ready: true, browserVersion: 'test-browser', headless: true });
    if (path === '/api/scraper/jobs') return send({ success: true, jobs: state.jobs });
    if (path === '/api/scraper/sellers/summary') return send({ success: true, sellers: [] });
    if (path === '/api/scraper/stats') return send({ success: true, stats: {
      totalJobs: state.jobs.length, asinsScraped: 2,
      activeJobs: state.jobs.filter(row => ['QUEUED', 'RUNNING', 'CANCELLING'].includes(row.Status)).length,
    } });
    if (path.startsWith('/api/scraper/scrape/cancel/')) {
      const id = path.split('/').at(-1); state.cancellations.push(id);
      state.jobs = state.jobs.map(row => row.Id === id ? { ...row, Status: 'CANCELLING' } : row);
      return send({ success: true, jobId: id, cancelled: true, status: 'CANCELLING' });
    }
    if (path.startsWith('/api/scraper/scrape/retry/')) {
      state.retries.push(path.split('/').at(-1));
      return send({ success: true, accepted: true, jobId: 'job-retry-one', status: 'QUEUED', total: 2 });
    }
    return send({ success: true, data: [] });
  });
  await page.goto('/scraper');
  await expect(page.locator('tr[data-job-id]').first()).toBeVisible({ timeout: 20000 });
  return state;
}

test('partial scraper work counts every recorded outcome and retries its exact job', async ({ page }) => {
  const state = await openDashboard(page, [job('PARTIAL')]);
  const row = page.locator('tr[data-job-id="job-recorded-one"]');
  await expect(row).toContainText('Partially completed');
  await expect(row).toContainText('100% processed');
  await expect(row).toContainText('1 skipped · 1 cancelled');
  await expect(row.locator('.progress-bar')).toHaveClass(/bg-warning/);
  await row.getByTitle('Retry failed ASINs').click();
  await expect.poll(() => state.retries).toEqual(['job-recorded-one']);
  await expect.poll(() => state.dialogs).toContain('Playwright job job-retry-one is queued for 2 catalog record(s).');
});

test('cancellation acknowledgement remains stopping until a terminal status is recorded', async ({ page }) => {
  const state = await openDashboard(page, [job('RUNNING', { CompletedAsins: 1, FailedAsins: 0, SkippedAsins: 0, CancelledAsins: 0 })]);
  const row = page.locator('tr[data-job-id="job-recorded-one"]');
  await row.getByTitle('Cancel job').click();
  await expect.poll(() => state.cancellations).toEqual(['job-recorded-one']);
  await expect.poll(() => state.dialogs).toEqual(['Cancellation requested. The job is stopping; check its recorded status below.']);
  await expect(row).toContainText('Stopping');
  await expect(row).not.toContainText('Cancelled');
  await expect(row.getByTitle('Cancel job')).toHaveCount(0);
  await expect(row.getByTitle('Retry failed ASINs')).toHaveCount(0);
});

test('completed and intentionally skipped items do not offer an empty retry', async ({ page }) => {
  await openDashboard(page, [job('PARTIAL', { CompletedAsins: 2, FailedAsins: 0, SkippedAsins: 3, CancelledAsins: 0 })]);
  const row = page.locator('tr[data-job-id="job-recorded-one"]');
  await expect(row).toContainText('100% processed');
  await expect(row).toContainText('3 skipped · 0 cancelled');
  await expect(row.getByTitle('Retry failed ASINs')).toHaveCount(0);
});

test('an expired scraper owner displays queued recovery without a success indicator', async ({ page }) => {
  await openDashboard(page, [job('QUEUED', { RecoveryPending: true, FailedAsins: 0, SkippedAsins: 0, CancelledAsins: 0 })]);
  const row = page.locator('tr[data-job-id="job-recorded-one"]');
  await expect(row).toContainText('Queued');
  await expect(row).toContainText('Waiting for recovery');
  await expect(row).toContainText('40% processed');
  await expect(row.locator('.progress-bar')).toHaveClass(/bg-primary/);
  await expect(row.getByTitle('Retry failed ASINs')).toHaveCount(0);
});
