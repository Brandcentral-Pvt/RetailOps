import { test, expect } from '@playwright/test';

const principal = {
  Id: 'sellers-test-user',
  _id: 'sellers-test-user',
  firstName: 'Sellers',
  lastName: 'Reviewer',
  role: { name: 'super_admin' },
  permissions: ['seller_view'],
  assignedSellers: [],
};
const managers = [
  { _id: 'm1', firstName: 'Mira', lastName: 'Patel', role: { name: 'brand_manager' } },
  { _id: 'm2', firstName: 'Asha', lastName: 'Rao', role: { name: 'brand_manager' } },
];
const catalog = Array.from({ length: 1207 }, (_, index) => ({
  _id: `seller-${index + 1}`,
  name: `Store ${String(index + 1).padStart(4, '0')}`,
  sellerId: `merchant-${index + 1}`,
  marketplace: ['amazon.in', 'ajio', 'myntra'][index % 3],
  status: index % 4 === 0 ? 'Paused' : 'Active',
  totalAsins: index % 7 + 1,
  activeAsins: index % 4 === 0 ? 0 : index % 7 + 1,
  managers: [managers[index % 2]],
  lastScraped: [
    '2026-11-30T09:00:00', '2026-11-27T10:00:00',
    '2026-11-01T10:00:00', null, '2026-12-01T10:00:00',
  ][index % 5],
}));

function rowsFor(params, restricted) {
  return catalog.filter(row =>
    (!restricted || row._id === 'seller-1') &&
    (!params.get('search') || row.name.toLowerCase().includes(params.get('search').toLowerCase())) &&
    (!params.get('status') || row.status === params.get('status')) &&
    (!params.get('marketplace') || row.marketplace === params.get('marketplace')) &&
    (!params.get('manager') || row.managers.some(manager => manager._id === params.get('manager')))
  );
}

function aggregate(rows) {
  const marketplaceBreakdown = ['amazon.in', 'ajio', 'myntra'].map(marketplace => {
    const group = rows.filter(row => row.marketplace === marketplace);
    return {
      marketplace, stores: group.length,
      activeStores: group.filter(row => row.status === 'Active').length,
      pausedStores: group.filter(row => row.status === 'Paused').length,
      totalAsins: group.reduce((sum, row) => sum + row.totalAsins, 0),
      activeAsins: group.reduce((sum, row) => sum + row.activeAsins, 0),
    };
  }).filter(group => group.stores > 0);
  const freshness = {
    within24Hours: rows.filter(row => row.lastScraped === '2026-11-30T09:00:00').length,
    oneToSevenDays: rows.filter(row => row.lastScraped === '2026-11-27T10:00:00').length,
    olderThanSevenDays: rows.filter(row => row.lastScraped === '2026-11-01T10:00:00').length,
    neverSynced: rows.filter(row => row.lastScraped === null).length,
    futureDated: rows.filter(row => row.lastScraped === '2026-12-01T10:00:00').length,
  };
  return {
    totalStores: rows.length,
    activeStores: rows.filter(row => row.status === 'Active').length,
    pausedStores: rows.filter(row => row.status === 'Paused').length,
    totalAsins: rows.reduce((sum, row) => sum + row.totalAsins, 0),
    activeAsins: rows.reduce((sum, row) => sum + row.activeAsins, 0),
    marketplaces: marketplaceBreakdown.length,
    activeToday: freshness.within24Hours,
    marketplaceBreakdown, freshness, asOf: '2026-11-30T10:00:00',
  };
}

function listResponse(params, restricted) {
  const rows = rowsFor(params, restricted);
  const sortBy = params.get('sortBy') || 'name';
  const sortOrder = params.get('sortOrder') || 'asc';
  rows.sort((left, right) => {
    const a = left[sortBy];
    const b = right[sortBy];
    if (a == null && b != null) return 1;
    if (b == null && a != null) return -1;
    const compared = typeof a === 'number' ? a - b : String(a || '').localeCompare(String(b || ''));
    return compared * (sortOrder === 'desc' ? -1 : 1) || left._id.localeCompare(right._id);
  });
  const limit = Number(params.get('limit') || 50);
  const totalPages = Math.ceil(rows.length / limit);
  const page = Math.min(Number(params.get('page') || 1), totalPages || 1);
  return {
    success: true,
    data: {
      sellers: rows.slice((page - 1) * limit, page * limit),
      pagination: { page, limit, total: rows.length, totalPages, sortBy, sortOrder },
    },
  };
}

function deferred() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

async function mockApi(page, options = {}) {
  const state = {
    calls: [], authCalls: 0, failStats: false, restricted: false,
    holdReads: null, holdAuth: null, heldReads: 0, completedHeldReads: 0,
    delayedSearch: null, ...options,
  };
  await page.route('**/socket.io/**', route => route.abort());
  await page.routeWebSocket('**/socket.io/**', socket => socket.close());
  await page.addInitScript(() => {
    window.__sellerAbortedRequests = [];
    const original = window.fetch;
    window.fetch = function(input, options = {}) {
      const address = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (address.pathname.startsWith('/api/sellers') && options.signal) {
        options.signal.addEventListener('abort', () => {
          window.__sellerAbortedRequests.push({ path: address.pathname, search: address.searchParams.get('search') });
        }, { once: true });
      }
      return original.call(this, input, options);
    };
  });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const params = url.searchParams;
    const send = (body, status = 200) => route.fulfill({ status, json: body });
    if (url.pathname === '/api/auth/me') {
      state.authCalls++;
      if (state.holdAuth) await state.holdAuth.promise;
      const user = state.restricted
        ? { ...principal, role: { name: 'brand_manager' }, assignedSellers: ['seller-1'] }
        : principal;
      return send({ success: true, data: user });
    }
    if (url.pathname === '/api/sellers/options') {
      return send({ success: true, data: state.restricted ? managers.slice(0, 1) : managers });
    }
    if (url.pathname === '/api/sellers' || url.pathname === '/api/sellers/stats') {
      const kind = url.pathname.endsWith('/stats') ? 'stats' : 'list';
      state.calls.push({ kind, params: Object.fromEntries(params) });
      const payload = kind === 'stats'
        ? { success: true, data: aggregate(rowsFor(params, state.restricted)) }
        : listResponse(params, state.restricted);
      const held = state.holdReads || (params.get('search') === state.delayedSearch?.value ? state.delayedSearch.gate : null);
      if (held) {
        state.heldReads++;
        await held.promise;
      }
      try {
        if (kind === 'stats' && state.failStats) return await send({ success: false, error: 'Statistics unavailable for test.' }, 503);
        return await send(payload);
      } catch (error) {
        // Aborted fetches cannot receive their deliberately delayed response.
        if (!held && !route.request().failure()) throw error;
      } finally {
        if (held) state.completedHeldReads++;
      }
    }
    return send({ success: true, data: [] });
  });
  return state;
}

const statsPanel = page => page.getByTestId('seller-stats');
const landscape = page => page.getByTestId('seller-landscape');
const tableRows = page => page.locator('.ant-table-tbody tr[data-row-key]');
const countFor = (state, kind) => state.calls.filter(call => call.kind === kind).length;

async function openSellers(page) {
  await page.goto('/tests/fixtures/sellers-phase2.html');
  await expect(page.getByPlaceholder('Search storefronts...')).toBeVisible({ timeout: 20_000 });
  await expect(tableRows(page).first()).toContainText('Store 0001');
}

async function selectFilter(page, label, nextLabel) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: nextLabel }).click();
}

async function emitSocket(page, event) {
  await page.evaluate(async name => {
    const { getSocket } = await import('/src/services/realtimeService.ts');
    // Deliver the same decoded event array as socket.io's transport would.
    getSocket().emitEvent([name, {}]);
  }, event);
}

test('one full-population aggregate response feeds the KPI strip and landscape', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const state = await mockApi(page);
  await openSellers(page);
  const expected = aggregate(catalog);
  await expect(statsPanel(page).getByText('1,207', { exact: true })).toBeVisible();
  await expect(statsPanel(page).getByText(expected.totalAsins.toLocaleString('en-IN'), { exact: true })).toBeVisible();
  await expect(landscape(page)).toContainText(/1,?207 storefronts/);
  await expect(landscape(page)).toContainText(expected.totalAsins.toLocaleString('en-IN'));
  await expect(landscape(page)).toContainText('24h to 7d');
  await expect(landscape(page)).toContainText('Never synced');
  await expect(landscape(page)).toContainText('Future dated');
  await expect(tableRows(page)).toHaveCount(50);
  expect(countFor(state, 'list')).toBe(1);
  expect(countFor(state, 'stats')).toBe(1);
  expect(state.calls.some(call => call.params.limit === '500')).toBe(false);
  expect(errors).toEqual([]);
});

test('sorting is sent to the server and resets pagination across the full population', async ({ page }) => {
  const state = await mockApi(page);
  await openSellers(page);
  await page.locator('.ant-pagination-next').click();
  await expect(tableRows(page).first()).toContainText('Store 0051');
  await page.getByRole('columnheader', { name: /STORE DETAILS/ }).click();
  await expect.poll(() => state.calls.filter(call => call.kind === 'list').at(-1)?.params)
    .toMatchObject({ page: '1', sortBy: 'name', sortOrder: 'desc' });
  await expect(tableRows(page).first()).toContainText('Store 1207');
  await page.locator('.ant-pagination-next').click();
  await expect(tableRows(page).first()).toContainText('Store 1157');
  await page.getByRole('columnheader', { name: /INVENTORY/ }).click();
  await expect.poll(() => state.calls.filter(call => call.kind === 'list').at(-1)?.params)
    .toMatchObject({ page: '1', sortBy: 'totalAsins', sortOrder: 'asc' });
  await expect(tableRows(page).first()).toContainText('1 ASINs');
  expect(countFor(state, 'stats')).toBe(1);
});

test('search, status, marketplace and manager use identical list and aggregate filters', async ({ page }) => {
  const state = await mockApi(page);
  await openSellers(page);
  await page.locator('.ant-pagination-next').click();
  await expect(tableRows(page).first()).toContainText('Store 0051');
  await page.getByPlaceholder('Search storefronts...').fill('Store 00');
  await expect.poll(() => state.calls.filter(call => call.kind === 'stats').at(-1)?.params.search).toBe('Store 00');
  await selectFilter(page, 'Seller status', 'Paused');
  await expect.poll(() => state.calls.filter(call => call.kind === 'stats').at(-1)?.params.status).toBe('Paused');
  await selectFilter(page, 'Seller marketplace', 'Ajio');
  await expect.poll(() => state.calls.filter(call => call.kind === 'stats').at(-1)?.params.marketplace).toBe('ajio');
  await selectFilter(page, 'Seller manager', 'Mira Patel');
  const filters = { search: 'Store 00', status: 'Paused', marketplace: 'ajio', manager: 'm1' };
  await expect.poll(() => state.calls.filter(call => call.kind === 'stats').at(-1)?.params).toEqual(filters);
  await expect.poll(() => state.calls.filter(call => call.kind === 'list').at(-1)?.params).toMatchObject({ ...filters, page: '1' });
  const expected = aggregate(rowsFor(new URLSearchParams(filters), false));
  await expect(statsPanel(page).getByText(String(expected.totalStores), { exact: true }).first()).toBeVisible();
  await expect(landscape(page)).toContainText(`${expected.totalStores} storefronts`);
  await expect(tableRows(page)).toHaveCount(expected.totalStores);
  await expect(page.getByRole('button', { name: /^Paused sellers:/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('combobox', { name: 'Additional seller status', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Remove status filter', exact: true }).click();
  await expect.poll(() => state.calls.filter(call => call.kind === 'stats').at(-1)?.params).toEqual({ search: 'Store 00', marketplace: 'ajio', manager: 'm1' });
  await expect(page.getByRole('button', { name: /^Paused sellers:/ })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect.poll(() => state.calls.filter(call => call.kind === 'stats').at(-1)?.params).toEqual({});
  await expect(tableRows(page).first()).toContainText('Store 0001');
});

test('filter changes abort old reads and delayed responses cannot replace the new scope', async ({ page }) => {
  const slow = deferred();
  const state = await mockApi(page, { delayedSearch: { value: 'Store 00', gate: slow } });
  try {
    await openSellers(page);
    await expect(statsPanel(page).getByText('1,207', { exact: true })).toBeVisible();
    await page.getByPlaceholder('Search storefronts...').fill('Store 00');
    await expect.poll(() => state.heldReads).toBe(2);
    await expect(statsPanel(page)).not.toContainText('1,207');
    await page.getByPlaceholder('Search storefronts...').fill('Store 12');
    await expect(tableRows(page).first()).toContainText('Store 1200');
    await expect(landscape(page)).toContainText('8 storefronts');
    const aborted = await page.evaluate(() => window.__sellerAbortedRequests);
    expect(aborted.filter(request => request.search === 'Store 00').map(request => request.path).sort())
      .toEqual(['/api/sellers', '/api/sellers/stats']);
    slow.release();
    await expect.poll(() => state.completedHeldReads).toBe(2);
    await expect(tableRows(page).first()).toContainText('Store 1200');
    await expect(landscape(page)).toContainText('8 storefronts');
    await expect(tableRows(page)).toHaveCount(8);
  } finally {
    slow.release();
  }
});

test('aggregate failures remain explicit and retry does not fabricate empty statistics', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const state = await mockApi(page, { failStats: true });
  await openSellers(page);
  await expect(page.getByText('Seller statistics could not be loaded.', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry statistics', exact: true }).first()).toBeEnabled();
  await expect(landscape(page)).not.toContainText('No storefronts match');
  await expect(tableRows(page)).toHaveCount(50);
  state.failStats = false;
  await page.getByRole('button', { name: 'Retry statistics', exact: true }).first().click();
  await expect(statsPanel(page).getByText('1,207', { exact: true })).toBeVisible();
  await expect(landscape(page)).toContainText(/1,?207 storefronts/);
  expect(countFor(state, 'stats')).toBe(2);
  expect(errors).toEqual([]);
});

test('a successful empty scope is distinguishable from a request failure', async ({ page }) => {
  await mockApi(page);
  await openSellers(page);
  await page.getByPlaceholder('Search storefronts...').fill('No matching storefront');
  await expect(landscape(page)).toContainText('No storefronts match your current filters.');
  await expect(tableRows(page)).toHaveCount(0);
  await expect(statsPanel(page).getByText('0', { exact: true })).toHaveCount(6);
  await expect(page.getByRole('button', { name: 'Retry statistics', exact: true })).toHaveCount(0);
});

test('access changes clear old aggregates immediately and reject pending former-scope responses', async ({ page }) => {
  const oldReads = deferred();
  const auth = deferred();
  const state = await mockApi(page);
  try {
    await openSellers(page);
    await expect(landscape(page)).toContainText(/1,?207 storefronts/);
    state.holdReads = oldReads;
    await emitSocket(page, 'ASINS_UPDATED');
    await expect.poll(() => state.heldReads).toBe(2);
    state.holdReads = null;
    state.restricted = true;
    state.holdAuth = auth;
    await emitSocket(page, 'access_profile_changed');
    await expect.poll(() => state.authCalls).toBe(2);
    await expect(page.getByText('Store 0002', { exact: true })).toHaveCount(0);
    await expect(page.getByText('1,207', { exact: true })).toHaveCount(0);
    auth.release();
    await expect(landscape(page)).toContainText('1 storefront');
    await expect(tableRows(page)).toHaveCount(1);
    oldReads.release();
    await expect.poll(() => state.completedHeldReads).toBe(2);
    await expect(landscape(page)).toContainText('1 storefront');
    await expect(tableRows(page)).toHaveCount(1);
    await expect(page.getByText('Store 0002', { exact: true })).toHaveCount(0);
  } finally {
    auth.release();
    oldReads.release();
  }
});
