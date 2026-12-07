import { expect, test } from '@playwright/test';

const reportDate = '2026-01-15';
const seller = { id: 'inventory-seller', name: 'Example apparel' };
const stock = [
  { sku: 'STYLE-S', asin: 'B000000001', title: 'Small shirt', brandQuantity: 5, vcQuantity: 4, matchStatus: 'QUANTITY_DIFF', warehouses: [{ code: 'A1', name: 'North', quantity: 4 }] },
  { sku: 'STYLE-M', asin: 'B000000002', title: 'Medium shirt', brandQuantity: null, vcQuantity: 0, matchStatus: 'VC_ONLY', warehouses: [] },
];
const summary = { brandUnits: 5, vcUnits: 4, brandRows: 1, vcRows: 2, matchedPairs: 1, differentPairs: 1, conflictingSkus: 0 };
const forecast = { status: 'READY', daysObserved: 28, historyDays: 28, unitsPerDay: 1, demand7d: 7,
  brandDaysCover: 5, vcDaysCover: 4, brandStockoutDate: '2026-01-20', vcStockoutDate: '2026-01-19' };
const snapshot = { id: 'daily-1', sellerId: seller.id, reportDate, revision: 1, publishedAt: '2026-01-16T02:30:00Z' };

async function setup(page, { canUpload = true, published = false, denied = false } = {}) {
  const state = { revisions: published ? [snapshot] : [], replayedSnapshot: null, denied, actions: [], reads: [] };
  await page.addInitScript(() => { localStorage.setItem('retailops_onboarding_complete', 'true'); });
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const ok = data => route.fulfill({ json: { success: true, data } });
    if (url.pathname.endsWith('/auth/me')) return ok({ Id: 'inventory-worker', firstName: 'Inventory', lastName: 'Employee',
      role: { name: 'employee' }, permissions: ['inventoryreport_view'] });
    if (!url.pathname.startsWith('/api/inventory/daily/')) return ok([]);
    const action = url.pathname.split('/').at(-1);
    if (action === 'sellers') return ok({ sellers: [seller], canUpload });
    if (state.denied) return route.fulfill({ status: 403, json: { success: false, error: 'Seller access revoked.' } });
    if (request.method() === 'GET') {
      state.reads.push({ action, query: Object.fromEntries(url.searchParams) });
      if (action === 'history') return ok({ history: state.revisions });
      if (action === 'latest') {
        const revision = url.searchParams.get('revision');
        const found = revision ? state.revisions.find(saved => saved.revision === Number(revision)) : state.revisions[0];
        return ok(found ? { snapshot: found, summary, rows: stock.map(row => ({ ...row, forecast })) }
          : { snapshot: null, rows: [], summary: null });
      }
    }
    const body = await new Response(request.postDataBuffer(), {
      headers: { 'Content-Type': request.headers()['content-type'] },
    }).formData();
    state.actions.push({ action, sellerId: body.get('sellerId'), reportDate: body.get('reportDate'),
      brandFile: body.get('brandCentral').name, vcFile: body.get('vendorCentral').name,
      expectedRevision: body.get('expectedRevision'), hash: body.get('previewHash') });
    if (action === 'preview') return ok({ rows: stock, summary, previewHash: 'preview-hash', expectedRevision: state.revisions[0]?.revision || 0 });
    if (state.replayedSnapshot) return ok({ snapshot: state.replayedSnapshot, summary, replayed: true });
    state.revisions = [snapshot];
    return ok({ snapshot, summary, replayed: false });
  });
  return state;
}

test('daily inventory previews both source reports and publishes the reviewed revision', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/inventory');
  await expect(page.getByText('No inventory has been published for this seller.')).toBeVisible();
  await page.getByRole('button', { name: 'Upload daily reports' }).click();
  await page.getByLabel('Report date (IST)', { exact: true }).fill(reportDate);
  const brand = { name: 'brand.csv', mimeType: 'text/csv', buffer: Buffer.from('sku,Model No,old_quantity\nSTYLE-S,B000000001,5') };
  const vc = { name: 'vc.csv', mimeType: 'text/csv', buffer: Buffer.from('SKU,ASIN,Warehouse,Available units\nSTYLE-S,B000000001,A1,4') };
  await page.getByLabel('Brand Central report file').setInputFiles(brand);
  await expect(page.getByRole('button', { name: 'Preview reports' })).toBeDisabled();
  await page.getByLabel('Vendor Central report file').setInputFiles(vc);
  await page.getByRole('button', { name: 'Preview reports' }).click();
  await expect(page.getByRole('heading', { name: 'Upload preview' })).toBeVisible();
  await expect(page.getByText('Quantities differ', { exact: true })).toBeVisible();
  await page.getByLabel('Brand Central report file').setInputFiles({ ...brand, name: 'corrected.csv' });
  await expect(page.getByRole('button', { name: 'Publish daily inventory' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Preview reports' }).click();
  await page.getByRole('button', { name: 'Publish daily inventory' }).click();
  await expect(page.getByText('Daily inventory published for', { exact: false })).toBeVisible();
  expect(state.actions.map(call => call.action)).toEqual(['preview', 'preview', 'publish']);
  expect(state.actions.at(-1)).toEqual({ action: 'publish', sellerId: seller.id, reportDate, brandFile: 'corrected.csv', vcFile: 'vc.csv', hash: 'preview-hash', expectedRevision: '0' });
  await page.getByRole('button', { name: 'View report ' + reportDate + ' revision 1' }).click();
  await expect.poll(() => state.reads.some(({ action, query }) => action === 'latest' && query.date === reportDate && query.revision === '1')).toBe(true);
});

test('published inventory separates missing quantities from zero and clears the seller view on denied refresh', async ({ page }) => {
  const state = await setup(page, { canUpload: false, published: true });
  await page.goto('/inventory');
  await expect(page.getByRole('heading', { name: 'Latest published inventory' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upload daily reports' })).toHaveCount(0);
  const report = page.getByRole('region', { name: 'Inventory report rows' });
  await report.getByRole('searchbox', { name: 'Search inventory' }).fill('STYLE-M');
  const row = report.getByRole('row').filter({ hasText: 'Medium shirt' });
  await expect(row.getByRole('cell').nth(2)).toHaveText('N/A');
  await expect(row.getByRole('cell').nth(3)).toHaveText('0');
  await report.getByRole('tab', { name: 'Demand forecast' }).click();
  await expect(report.getByText('Forecast available', { exact: false })).toBeVisible();
  await expect(report.getByRole('row').filter({ hasText: 'Medium shirt' }).getByRole('cell').nth(3)).toHaveText('7');
  state.denied = true;
  await page.getByRole('button', { name: 'Refresh reports' }).click();
  await expect(page.getByText('Seller access revoked.')).toBeVisible();
  await expect(page.getByText('Medium shirt')).toHaveCount(0);
});

test('an already-published pair reopens its exact revision after a newer correction', async ({ page }) => {
  const state = await setup(page, { published: true });
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Upload daily reports' }).click();
  await page.getByLabel('Report date (IST)', { exact: true }).fill(reportDate);
  await page.getByLabel('Brand Central report file').setInputFiles({
    name: 'reviewed-brand.csv', mimeType: 'text/csv', buffer: Buffer.from('sku,Model No,old_quantity\nSTYLE-S,B000000001,5'),
  });
  await page.getByLabel('Vendor Central report file').setInputFiles({
    name: 'reviewed-vc.csv', mimeType: 'text/csv', buffer: Buffer.from('SKU,ASIN,Warehouse,Available units\nSTYLE-S,B000000001,A1,4'),
  });
  await page.getByRole('button', { name: 'Preview reports' }).click();
  await expect(page.getByText('New files create revision 2', { exact: false })).toBeVisible();

  // Another employee corrects this date while the existing publication is being retried.
  state.revisions.unshift({ ...snapshot, id: 'daily-2', revision: 2 });
  state.replayedSnapshot = snapshot;
  await page.getByRole('button', { name: 'Publish daily inventory' }).click();
  await expect(page.getByText('These files were already published as revision 1', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Saved revision' })).toBeVisible();
  await expect(page.getByText(/Example apparel · Report dated .* · Revision 1/)).toBeVisible();
  expect(state.actions.at(-1)).toMatchObject({ action: 'publish', expectedRevision: '1', hash: 'preview-hash' });
  expect(state.reads.filter(read => read.action === 'latest').at(-1).query).toEqual({
    sellerId: seller.id, date: reportDate, revision: '1',
  });
  await page.getByRole('button', { name: 'Show latest' }).click();
  await expect(page.getByText(/Example apparel · Report dated .* · Revision 2/)).toBeVisible();
});
