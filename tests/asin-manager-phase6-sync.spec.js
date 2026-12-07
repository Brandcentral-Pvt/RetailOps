import { test, expect } from '@playwright/test';

const actor = {
  Id: 'asin-sync-reviewer', _id: 'asin-sync-reviewer', firstName: 'Sync', lastName: 'Reviewer',
  role: { name: 'admin' }, permissions: ['asinmanager_view', 'scraping_manage', 'marketplace_amazon', 'marketplace_ajio'],
};
const catalogRow = (id, code, sellerId = 'seller-one', marketplace = 'amazon.in') => ({
  _id: id, asinCode: code, title: `Product ${code}`, status: 'Active', marketplace,
  seller: { _id: sellerId, name: sellerId, marketplace },
  currentPrice: 999, rating: 4.2, reviewCount: 10, bsr: 100, tags: '[]', history: [], weekHistory: [],
});
const first = catalogRow('asin-one', 'B0PHASE601');
const second = catalogRow('asin-two', 'B0PHASE602');
const acceptedBulk = total => ({ success: true, accepted: true, jobId: 'job-selected', status: 'QUEUED', total, resumed: false });

async function mockWorkspace(page, options = {}) {
  const state = { rows: [first, second], bulkRequests: [], unexpectedScrapeRequests: [], liveRequests: [], listRequests: [],
    bulkReceipt: acceptedBulk(2), bulkStatus: 200,
    selectedSeller: '', ...options };
  await page.route('**/socket.io/**', route => route.abort());
  await page.routeWebSocket('**/socket.io/**', socket => socket.close());
  await page.addInitScript(({ user, selectedSeller }) => {
    localStorage.setItem('retailops_onboarding_complete', 'true');
    localStorage.setItem('authToken', 'test-token');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('selectedSeller', selectedSeller);
    localStorage.setItem('selectedMarketplace', 'all');
  }, { user: actor, selectedSeller: state.selectedSeller });
  await page.route('**/api/**', route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const send = (json, status = 200) => route.fulfill({ status, json });
    if (path === '/api/auth/me') return send({ success: true, data: actor });
    if (path === '/api/asins/filters') return send({ success: true, data: { brands: [], categories: [], statuses: [], scrapeStatuses: [], tags: [], subBsrCategories: [] } });
    if (path === '/api/asins/stats') return send({ total: state.rows.length, active: state.rows.length, uniqueParents: 1 });
    if (path === '/api/sellers') return send({ success: true, data: { sellers: [], pagination: { page: 1, totalPages: 1, total: 0 } } });
    if (path === '/api/asins') {
      state.listRequests.push(Object.fromEntries(url.searchParams));
      const rows = state.rows.filter(row => !url.searchParams.get('seller') || row.seller._id === url.searchParams.get('seller'));
      // The production ASIN list is raw JSON, not a { success, data } envelope.
      return send({ asins: rows, pagination: { page: 1, limit: 25, total: rows.length, totalPages: 1 }, globalHistoryDates: [], months: [] });
    }
    if (path === '/api/scraper/scrape/start-bulk' && request.method() === 'POST') {
      state.bulkRequests.push(request.postDataJSON());
      return send(state.bulkReceipt, state.bulkStatus);
    }
    if (path === '/api/market-sync/sync-asins-live' && request.method() === 'POST') {
      state.liveRequests.push(request.postDataJSON());
      return send(state.liveReceipt);
    }
    if (request.method() === 'POST' && (path.startsWith('/api/scraper/') || path.startsWith('/api/market-sync/'))) {
      state.unexpectedScrapeRequests.push(path);
      return send({ success: false, error: 'Unexpected synchronization request.' }, 409);
    }
    return send({ success: true, data: [] });
  });
  await page.goto('/asin-tracker');
  await expect(page.getByRole('checkbox', { name: `Select ASIN ${state.rows[0].asinCode}`, exact: true })).toBeVisible({ timeout: 20000 });
  return state;
}

const checkbox = (page, row) => page.getByRole('checkbox', { name: `Select ASIN ${row.asinCode}`, exact: true });
async function select(page, rows) { for (const row of rows) await checkbox(page, row).check(); }
async function requestSync(page, live = false) {
  await page.getByRole('button', { name: live ? 'Live Sync' : 'Sync', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: live ? 'Start Live Sync' : 'OK', exact: true }).click();
}

test('two selected Amazon records from one seller enter one durable batch', async ({ page }) => {
  const state = await mockWorkspace(page); await select(page, [first, second]); await requestSync(page);
  await expect.poll(() => state.bulkRequests.length).toBe(1);
  expect(state.bulkRequests).toEqual([{ asinIds: [first._id, second._id] }]);
  expect(state.unexpectedScrapeRequests).toEqual([]);
  await expect(page.getByText('Sync accepted for 2 of 2 selected ASINs.', { exact: false })).toBeVisible();
  await expect(checkbox(page, first)).not.toBeChecked(); await expect(checkbox(page, second)).not.toBeChecked();
  await expect(page.getByText(/Sync initiated for/)).toHaveCount(0);
});

test('rejected batch admission keeps both selected records available for review', async ({ page }) => {
  const state = await mockWorkspace(page, { bulkReceipt: { success: false, error: 'A different selection is already synchronizing.' }, bulkStatus: 409 });
  await select(page, [first, second]); await requestSync(page);
  await expect(page.getByText(/Sync accepted for 0 of 2 selected ASINs/)).toBeVisible();
  await expect(page.getByText(/2 remain selected because acceptance was not confirmed/)).toBeVisible();
  await expect(checkbox(page, first)).toBeChecked(); await expect(checkbox(page, second)).toBeChecked();
  expect(state.bulkRequests).toHaveLength(1); expect(state.unexpectedScrapeRequests).toHaveLength(0);
  await expect(page.getByText(/Sync initiated for/)).toHaveCount(0);
});

test('a mixed selection submits only Amazon records and retains Ajio for whole-seller sync', async ({ page }) => {
  const ajio = catalogRow('ajio-one', '123456789012', 'seller-ajio', 'ajio');
  const state = await mockWorkspace(page, { rows: [first, ajio], bulkReceipt: acceptedBulk(1) });
  await select(page, [first, ajio]); await requestSync(page);
  await expect(page.getByText(/Sync accepted for 1 of 2 selected ASINs/)).toBeVisible();
  await expect(page.getByText(/Ajio only supports whole-seller sync/)).toBeVisible();
  expect(state.bulkRequests).toEqual([{ asinIds: [first._id] }]);
  expect(state.unexpectedScrapeRequests).toEqual([]);
  expect(state.liveRequests).toEqual([]);
  await expect(checkbox(page, first)).not.toBeChecked(); await expect(checkbox(page, ajio)).toBeChecked();
});

test('partial live admission clears only the seller with a verified run receipt', async ({ page }) => {
  const other = catalogRow('asin-other', 'B0PHASE603', 'seller-two');
  const state = await mockWorkspace(page, { rows: [first, other], liveReceipt: { success: true, syncing: 1, sellers: 1, runs: [
    { accepted: true, sellerId: 'seller-one', runId: 'live-accepted', status: 'QUEUED', requestedAsins: 1 },
    { accepted: false, sellerId: 'seller-two', code: 'seller_sync_scope_busy', error: 'Synchronization was not accepted for this seller.' },
  ] } });
  await select(page, [first, other]); await requestSync(page, true);
  await expect(page.getByText(/Live sync accepted for 1 of 2 ASINs across 1 sellers/)).toBeVisible();
  expect(state.liveRequests).toEqual([{ asinIds: [first._id, other._id] }]);
  await expect(checkbox(page, first)).not.toBeChecked(); await expect(checkbox(page, other)).toBeChecked();
  await expect(page.getByText(/1 remain selected/)).toBeVisible();
});

test('run-ID-only and PARTIAL socket events refresh scoped data without completion claims', async ({ page }) => {
  const state = await mockWorkspace(page, { selectedSeller: 'seller-one' });
  await expect.poll(() => page.evaluate(async () => {
    const { getSocket } = await import('/src/services/realtimeService.ts');
    return getSocket().listeners('liveSync:completed').length;
  })).toBeGreaterThan(0);
  for (const [event, payload] of [['liveSyncAll:completed', { runId: 'global-run' }], ['liveSync:completed', { runId: 'seller-run', status: 'PARTIAL' }]]) {
    const before = state.listRequests.length;
    await page.evaluate(async ([name, value]) => {
      const { getSocket } = await import('/src/services/realtimeService.ts'); getSocket().emitEvent([name, value]);
    }, [event, payload]);
    await expect.poll(() => state.listRequests.length).toBeGreaterThan(before);
    expect(state.listRequests.at(-1).seller).toBe('seller-one');
    await expect(page.getByText(/Live sync completed|Global live sync completed|undefined ASINs|undefined sellers/i)).toHaveCount(0);
    await expect(page.locator('.ant-message-success')).toHaveCount(0);
  }
});
