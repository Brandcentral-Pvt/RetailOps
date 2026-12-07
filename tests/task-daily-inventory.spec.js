import { expect, test } from '@playwright/test';
import { registerTaskDetailFixture } from './fixtures/canonical-task-detail.mjs';

test('support case detail requests its bound inventory and clears rows when the seller changes', async ({ page }) => {
  const task = { id: 'case-stock-followup', title: 'Follow up on seller stock', revision: 3,
    status: 'IN_PROGRESS', assignedTo: 'worker', profileKey: 'SUPPORT_CASES', versionId: 'case-template-v1' };
  const sellers = [
    { id: 'first', name: 'Seller One', marketplace: 'amazon.in' },
    { id: 'second', name: 'Seller Two', marketplace: 'amazon.in' },
  ];
  const sku = 'Case-Blue-S';
  const inventoryPath = '/api/inventory/task-context/' + task.id;
  const detailPath = '/api/tasks-workspace/detail/tasks/' + task.id;
  const calls = [];
  const unexpectedInventoryCalls = [];
  let allowNextSeller;
  const secondSeller = new Promise(resolve => { allowNextSeller = resolve; });

  await page.addInitScript(() => { localStorage.setItem('retailops_onboarding_complete', 'true'); });
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const ok = data => route.fulfill({ json: { success: true, data } });
    if (url.pathname === '/api/auth/me') return ok({ Id: 'worker', firstName: 'Case', lastName: 'Owner',
      role: { name: 'employee' }, permissions: ['tasks_view', 'tasks_execute'] });
    if (url.pathname === '/api/tasks-workspace/r14/operations/status') return ok({ enabled: true });
    if (url.pathname === '/api/pems/r15/cutover/status') return ok({ installed: true, mode: 'COMPATIBLE', epoch: 0 });
    if (url.pathname === '/api/tasks-workspace/r8/coordination/status') return ok({ enabled: true });
    if (url.pathname === '/api/tasks-workspace/r8/coordination/tasks') return ok({ tasks: [task] });
    if (url.pathname === inventoryPath) {
      const query = Object.fromEntries(url.searchParams);
      calls.push({ method: request.method(), query });
      const other = query.sellerId === 'second';
      if (other) await secondSeller;
      // The case response already carries only its bound items. The employee UI
      // must keep this server-provided identity, with no broader directory fetch.
      const rows = other ? [] : [{ rowNumber: 6, asin: 'B000000001', sku, matchStatus: 'BRAND_ONLY',
        brandQuantity: 0, vcQuantity: null }];
      return ok({ sellerId: query.sellerId, asOfDate: query.asOfDate || '2026-01-13', page: Number(query.page), pageSize: 25,
        snapshot: { reportDate: other ? '2026-01-10' : '2026-01-11', revision: other ? 1 : 2 },
        summary: { taskItemsOnly: true, totalRows: rows.length, quantityDifferences: 0, oneSourceRows: rows.length, identityConflicts: 0 },
        rows });
    }
    if (url.pathname.startsWith('/api/inventory/')) unexpectedInventoryCalls.push(url.pathname);
    return ok([]);
  });
  await registerTaskDetailFixture(page, { getTask: () => task, sellers, sourceTaskId: 'DLY-007',
    profileKey: task.profileKey, mode: 'employee', enabled: false });
  await page.route(url => url.pathname === detailPath, route => route.fulfill({
    json: { success: true, data: { task, mode: 'employee', template: { versionId: task.versionId,
      version: 1, sourceTaskId: 'DLY-007', name: 'Support case follow-up' }, sellers,
      activities: [], canUpdate: false, workflowAvailable: false, dailyInventoryAvailable: true } },
  }));

  await page.goto('/tasks/support-cases?mode=employee');
  await page.getByTestId('r8-task-list').getByText(task.title, { exact: true }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: task.title })).toBeVisible();
  expect(calls).toHaveLength(0);
  await drawer.locator('summary').filter({ hasText: 'Daily inventory' }).click();
  const panel = drawer.locator('details').filter({ has: page.getByText('Daily inventory', { exact: true }) });
  await expect(panel.getByText('Report dated 2026-01-11', { exact: true })).toBeVisible();
  await expect(panel.getByText('Revision 2 · Task items', { exact: false })).toBeVisible();
  const row = panel.getByRole('row').filter({ hasText: sku });
  await expect(row.getByRole('cell').nth(2)).toHaveText('0');
  await expect(row.getByRole('cell').nth(3)).toHaveText('Not reported');
  expect(calls[0]).toEqual({ method: 'GET', query: { mode: 'employee', sellerId: 'first', page: '1' } });

  const cutoff = '2026-01-12';
  await panel.getByLabel('Inventory as of date').fill(cutoff);
  const search = panel.getByPlaceholder('ASIN or SKU');
  await search.fill(sku);
  await search.press('Enter');
  const requested = { mode: 'employee', sellerId: 'first', asOfDate: cutoff, search: sku, page: '1' };
  await expect.poll(() => calls.at(-1)?.query).toEqual(requested);
  await expect(row).toBeVisible();
  await panel.getByRole('combobox', { name: 'Daily inventory seller' }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText('Seller Two', { exact: true }).click();
  try {
    await expect.poll(() => calls.at(-1)?.query).toEqual({ ...requested, sellerId: 'second' });
    await expect(row).toHaveCount(0);
    await expect(panel.getByText('Report dated 2026-01-11', { exact: true })).toHaveCount(0);
  } finally {
    allowNextSeller();
  }
  await expect(panel.getByText('Report dated 2026-01-10', { exact: true })).toBeVisible();
  await expect(panel.getByText('Revision 1 · Task items', { exact: false })).toBeVisible();
  await expect(panel.getByText('No published inventory rows match the items recorded on this task and these filters.')).toBeVisible();
  expect(unexpectedInventoryCalls).toEqual([]);
});
