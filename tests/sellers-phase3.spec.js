import { test, expect } from '@playwright/test';

const permissions = ['seller_view', 'seller_manage', 'asinmanager_view', 'asinmanager_manage', 'asinmanager_import', 'scraping_manage'];
const administrator = {
  Id: 'seller-designer', _id: 'seller-designer', firstName: 'Workspace', lastName: 'Reviewer',
  role: { name: 'super_admin' }, permissions, assignedSellers: [],
};
const managers = [
  { _id: 'manager-1', firstName: 'Meera', lastName: 'Chandrasekhar', email: 'meera@example.test', role: { name: 'brand_manager' } },
  { _id: 'manager-2', firstName: 'Rohan', lastName: 'Shah', email: 'rohan@example.test', role: { name: 'manager' } },
];
const sellerName = index => `Arcadia Lifestyle and Home Collection ${String(index).padStart(3, '0')}`;
const initialSellers = Array.from({ length: 67 }, (_, index) => ({
  _id: `seller-${index + 1}`, name: sellerName(index + 1),
  sellerId: `EXTERNAL-MERCHANT-${String(index + 1).padStart(4, '0')}`,
  marketplace: index % 3 === 0 ? 'amazon.in' : index % 3 === 1 ? 'ajio' : 'myntra',
  status: index === 1 ? 'Inactive' : 'Active', isActive: index !== 1,
  isPriority: index === 0, totalAsins: 127, activeAsins: 95,
  managers: [managers[0]], email: 'operations@example.test',
  lastScraped: '2026-11-29T10:00:00', createdAt: '2025-01-15T09:00:00',
  updatedAt: '2026-11-30T08:00:00', liveSyncEnabled: true, liveSyncConfigured: true,
}));
const products = Array.from({ length: 127 }, (_, index) => ({
  _id: `product-${index + 1}`, asinCode: `B${String(index + 1).padStart(9, '0')}`,
  title: `Catalog product ${String(index + 1).padStart(3, '0')} with an intentionally long descriptive product title`,
  sku: `SKU-${String(index + 1).padStart(3, '0')}`, status: index % 4 === 0 ? 'Paused' : 'Active',
  currentPrice: index === 0 ? null : 1234.5, uploadedPrice: 1299, bsr: null,
  rating: 4.7, reviewCount: 123, soldBy: 'Arcadia Retail', mrp: 1499,
  bulletPointsText: ['Soft cotton fabric', 'Machine washable'], subBSRs: ['#12 in Home accessories'],
  lastScraped: '2026-11-29T10:00:00', marketplace: 'amazon.in', seller: 'seller-1',
}));

function deferred() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

function filteredSellers(state, params) {
  return state.sellers.filter(seller =>
    (!state.restricted || seller._id === 'seller-1') &&
    (!params.get('search') || `${seller.name} ${seller.sellerId}`.toLowerCase().includes(params.get('search').toLowerCase())) &&
    (!params.get('status') || (params.get('status') === 'Active' ? seller.isActive : !seller.isActive)) &&
    (!params.get('marketplace') || seller.marketplace === params.get('marketplace')) &&
    (!params.get('manager') || seller.managers.some(manager => manager._id === params.get('manager')))
  );
}

function aggregate(sellers) {
  const totalAsins = sellers.reduce((total, seller) => total + seller.totalAsins, 0);
  const activeStores = sellers.filter(seller => seller.isActive).length;
  const marketplaceBreakdown = ['amazon.in', 'ajio', 'myntra'].map(marketplace => {
    const rows = sellers.filter(seller => seller.marketplace === marketplace);
    return {
      marketplace, stores: rows.length, activeStores: rows.filter(seller => seller.isActive).length,
      pausedStores: rows.filter(seller => !seller.isActive).length,
      totalAsins: rows.reduce((total, seller) => total + seller.totalAsins, 0),
      activeAsins: rows.reduce((total, seller) => total + seller.activeAsins, 0),
    };
  }).filter(group => group.stores);
  return {
    totalStores: sellers.length, activeStores, pausedStores: sellers.length - activeStores,
    totalAsins, activeAsins: sellers.reduce((total, seller) => total + seller.activeAsins, 0),
    marketplaces: marketplaceBreakdown.length, activeToday: 0, marketplaceBreakdown,
    freshness: { within24Hours: 0, oneToSevenDays: sellers.length, olderThanSevenDays: 0, neverSynced: 0, futureDated: 0 },
    asOf: '2026-11-30T12:00:00',
  };
}

function pageOf(rows, params, maxLimit = 1000) {
  const limit = Math.min(Number(params.get('limit') || 50), maxLimit);
  const totalPages = Math.ceil(rows.length / limit);
  const page = Math.min(Number(params.get('page') || 1), totalPages || 1);
  return { rows: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length, totalPages } };
}

async function mockWorkspace(page, options = {}) {
  const state = {
    principal: administrator, sellers: initialSellers.map(seller => ({ ...seller })),
    calls: [], writes: [], authCalls: 0, failOptions: false, failDetails: false,
    failSave: false, failCatalog: false, restricted: false,
    holdDetails: null, holdCatalog: null, holdSave: null, holdAuth: null,
    heldDetails: 0, heldCatalog: 0, completedDetails: 0, completedCatalog: 0,
    ...options,
  };
  await page.route('**/socket.io/**', route => route.abort());
  await page.routeWebSocket('**/socket.io/**', socket => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('retailops_onboarding_complete', 'true');
    window.__sellerWorkspaceAborts = [];
    const original = window.fetch;
    window.fetch = function(input, options = {}) {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (options.signal && (url.pathname.startsWith('/api/sellers') || url.pathname.startsWith('/api/asins/seller/'))) {
        options.signal.addEventListener('abort', () => window.__sellerWorkspaceAborts.push(url.pathname), { once: true });
      }
      return original.call(this, input, options);
    };
  });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const params = url.searchParams;
    const method = request.method();
    const send = (body, status = 200) => route.fulfill({ status, json: body });
    if (path === '/api/auth/me') {
      state.authCalls++;
      if (state.holdAuth) await state.holdAuth.promise;
      return send({ success: true, data: state.restricted
        ? { ...administrator, role: { name: 'brand_manager' }, permissions: ['seller_view'], assignedSellers: ['seller-1'] }
        : state.principal });
    }
    if (path === '/api/asins/stats') return send({ total: 8509 });
    if (path.startsWith('/api/market-sync/sync/status/')) return send({
      sellerId: decodeURIComponent(path.split('/').at(-1)),
      liveSync: { runId: null, status: 'IDLE', terminal: false },
    });
    if (path === '/api/sellers/options') {
      state.calls.push({ kind: 'options', params: Object.fromEntries(params) });
      return state.failOptions ? send({ success: false, error: 'Manager directory unavailable.' }, 503) : send({ success: true, data: managers });
    }
    if (path === '/api/scraper/scrape/start' && method === 'POST') {
      state.calls.push({ kind: 'sync', path, method, body: request.postDataJSON() });
      return send({ success: true, accepted: true, jobId: 'job-1', status: 'QUEUED', total: 3 });
    }
    if ((path === '/api/sellers' && method === 'POST') || (path.startsWith('/api/sellers/') && method === 'PUT')) {
      const payload = request.postDataJSON();
      state.writes.push({ path, method, payload });
      if (state.holdSave) await state.holdSave.promise;
      if (state.failSave) return send({ success: false, error: 'Seller could not be saved. Please retry.' }, 503);
      if (method === 'PUT') {
        const index = state.sellers.findIndex(seller => seller._id === path.split('/').at(-1));
        if (index >= 0) state.sellers[index] = { ...state.sellers[index], ...payload };
      } else {
        state.sellers.push({ ...initialSellers[0], ...payload, _id: 'seller-created' });
      }
      return send({ success: true, data: { _id: 'seller-created', ...payload } });
    }
    if (path === '/api/sellers' || path === '/api/sellers/stats') {
      const kind = path.endsWith('/stats') ? 'stats' : 'list';
      state.calls.push({ kind, params: Object.fromEntries(params) });
      const rows = filteredSellers(state, params);
      if (kind === 'stats') return send({ success: true, data: aggregate(rows) });
      const sortBy = params.get('sortBy') || 'name';
      const sortOrder = params.get('sortOrder') || 'asc';
      rows.sort((left, right) => {
        const a = left[sortBy], b = right[sortBy];
        return (typeof a === 'number' ? a - b : String(a || '').localeCompare(String(b || ''))) * (sortOrder === 'desc' ? -1 : 1) || left._id.localeCompare(right._id);
      });
      const selected = pageOf(rows, params);
      return send({ success: true, data: { sellers: selected.rows, pagination: { ...selected.pagination, sortBy, sortOrder } } });
    }
    if (path.startsWith('/api/sellers/') && method === 'GET') {
      state.calls.push({ kind: 'details', path, params: Object.fromEntries(params) });
      const seller = state.sellers.find(row => row._id === path.split('/').at(-1));
      const result = {
        seller: { ...seller, email: 'verified.contact@example.test' },
        asins: [{ AsinCode: 'PROFILE_SUMMARY_ONLY' }],
        pagination: { page: 1, limit: 1, total: seller?.totalAsins || 0, totalPages: seller?.totalAsins || 0 },
      };
      const hold = state.holdDetails;
      if (hold) { state.heldDetails++; await hold.promise; }
      try {
        return await (state.failDetails ? send({ success: false, error: 'Seller profile unavailable.' }, 503) : send(result));
      } catch (error) {
        if (!hold && !request.failure()) throw error;
      } finally { if (hold) state.completedDetails++; }
    }
    if (path.startsWith('/api/asins/seller/')) {
      state.calls.push({ kind: 'catalog', path, params: Object.fromEntries(params) });
      const filtered = products.filter(product =>
        (!params.get('search') || `${product.asinCode} ${product.sku} ${product.title}`.toLowerCase().includes(params.get('search').toLowerCase())) &&
        (!params.get('status') || product.status === params.get('status'))
      );
      const selected = pageOf(filtered, params, 200);
      const result = { asins: selected.rows, pagination: selected.pagination, catalogTotal: products.length };
      const hold = state.holdCatalog;
      if (hold) { state.heldCatalog++; await hold.promise; }
      try {
        return await (state.failCatalog ? send({ success: false, error: 'Catalog temporarily unavailable.' }, 503) : send(result));
      } catch (error) {
        if (!hold && !request.failure()) throw error;
      } finally { if (hold) state.completedCatalog++; }
    }
    return send({ success: true, data: [], total: 0, assigned: 0, available: 0, activeSyncs: 0 });
  });
  return state;
}

const sellerRows = page => page.getByTestId('seller-table').locator('tbody tr[data-row-key]');
const catalogRows = page => page.getByTestId('seller-catalog-table').locator('tbody tr[data-row-key]');
const details = page => page.getByTestId('seller-details');
const catalog = page => page.getByRole('dialog', { name: /^Catalog:/ });
const form = page => page.getByTestId('seller-form');

async function openWorkspace(page) {
  await page.goto(process.env.PLAYWRIGHT_PRODUCTION_PREVIEW==='true'?'/sellers':'/tests/fixtures/sellers-phase3.html');
  await expect(page.getByPlaceholder('Search storefronts...')).toBeVisible({ timeout: 20_000 });
  await expect(sellerRows(page).first()).toContainText(sellerName(1));
}

async function openDetails(page, index = 1) {
  await page.getByRole('button', { name: `Open ${sellerName(index)}`, exact: true }).click();
  await expect(page.getByRole('dialog', { name: `Seller details: ${sellerName(index)}`, exact: true })).toBeVisible();
}

async function openCatalog(page, index = 1) {
  await openDetails(page, index);
  await details(page).getByRole('button', { name: 'Open catalog', exact: true }).click();
  await expect(page.getByRole('dialog', { name: `Catalog: ${sellerName(index)}`, exact: true })).toBeVisible();
}

async function selectOption(page, label, name) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: new RegExp(`^${name}$`) }).click();
}

async function emitAccessChange(page) {
  await page.evaluate(async () => {
    const { getSocket } = await import('/src/services/realtimeService.ts');
    getSocket().emitEvent(['access_profile_changed', {}]);
  });
}

async function capture(page, testInfo, name) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: false, animations: 'disabled' });
}

async function assertDialogFits(dialog) {
  const dimensions = await dialog.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: window.innerWidth, height: window.innerHeight };
  });
  expect(dimensions.left).toBeGreaterThanOrEqual(-1);
  expect(dimensions.right).toBeLessThanOrEqual(dimensions.width + 1);
  expect(dimensions.top).toBeGreaterThanOrEqual(-1);
  expect(dimensions.bottom).toBeLessThanOrEqual(dimensions.height + 1);
}

async function workspaceClipping(page) {
  return page.evaluate(() => {
    const groups = [
      ['statistics', '[data-testid="seller-stats"] > div > *'],
      ['filters', 'section[aria-label="Seller filters"] > div'],
      ['pagination', '[data-testid="seller-table"] > div:last-child'],
    ];
    const clipped = [];
    for (const [group, selector] of groups) {
      for (const node of document.querySelectorAll(selector)) {
        const rect = node.getBoundingClientRect();
        for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor);
          // Content beyond the page scroll viewport is reachable. Content
          // outside an intervening overflow:hidden panel is not.
          if (/^(auto|scroll)$/.test(style.overflowY)) break;
          const parent = ancestor.getBoundingClientRect();
          const top = parent.top + ancestor.clientTop;
          const bottom = top + ancestor.clientHeight;
          if (/^(hidden|clip)$/.test(style.overflowY) && (rect.top < top - 1 || rect.bottom > bottom + 1)) {
            clipped.push({ group, text: node.textContent.trim().slice(0, 80), ancestor: ancestor.getAttribute('aria-label') || ancestor.className, top: rect.top - top, bottom: rect.bottom - bottom });
            break;
          }
        }
      }
    }
    return clipped;
  });
}

async function revealThroughPageScroll(locator) {
  await locator.evaluate(node => {
    const scroller = node.closest('.routes-container');
    if (!scroller) throw new Error('The production route scroll container is missing.');
    const target = node.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    scroller.scrollTop += target.top - viewport.top - Math.max(0, (scroller.clientHeight - target.height) / 2);
  });
  await expect(locator).toBeInViewport({ ratio: 1 });
}

const layouts = [
  ...[1600, 1100, 768, 390].map(width => ({ width, height: width === 390 ? 844 : 960 })),
  ...[false, true].flatMap(collapsed => [
    { width: 1920, height: 910, collapsed, navigation: collapsed ? 'collapsed' : 'expanded' },
    { width: 1366, height: 768, collapsed, navigation: collapsed ? 'collapsed' : 'expanded' },
  ]),
];

for (const { width, height, collapsed, navigation } of layouts) {
  test(`seller workspace fits ${width}px and preserves pinned identity during table scrolling${navigation ? ` with ${navigation} navigation` : ''}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await mockWorkspace(page);
    await openWorkspace(page);
    await expect(page.getByTestId('global-header')).toBeVisible();
    if (collapsed) {
      await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
      await page.mouse.move(width - 24, 24);
    }
    if (width >= 992) {
      await expect.poll(() => page.locator('#sidebar').evaluate(node => node.getBoundingClientRect().width)).toBe(collapsed ? 70 : 240);
    } else {
      await expect(page.locator('#sidebar')).not.toBeInViewport();
    }
    await expect(sellerRows(page)).toHaveCount(50);
    await expect(page.getByTestId('seller-stats')).toContainText('67');
    await expect(page.getByTestId('seller-stats')).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByTestId('seller-stats').locator(':scope > div > *')).toHaveCount(6);
    const measurementRow = page.getByTestId('seller-table').locator('.ant-table-measure-row');
    await expect(measurementRow).toHaveCount(1);
    expect(await measurementRow.evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(1);
    const geometry = await page.getByTestId('sellers-workspace').evaluate(node => {
      const rect = node.getBoundingClientRect();
      const shell = document.querySelector('.routes-container').getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: node.clientWidth, scroll: node.scrollWidth, shellLeft: shell.left, shellRight: shell.right, viewport: innerWidth, documentWidth: document.documentElement.scrollWidth };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(geometry.shellLeft - 1);
    expect(geometry.right).toBeLessThanOrEqual(geometry.shellRight + 1);
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport + 1);
    const identity = page.getByTestId('seller-identity').first();
    const before = await identity.evaluate(node => node.closest('td').getBoundingClientRect().left);
    const scrolled = await page.getByTestId('seller-table').evaluate(node => {
      const scroll = [...node.querySelectorAll('.ant-table-content,.ant-table-body')].find(element => element.scrollWidth > element.clientWidth + 1);
      if (!scroll) return 0;
      scroll.scrollLeft = 240;
      return scroll.scrollLeft;
    });
    if (width <= 1100) expect(scrolled).toBeGreaterThan(0);
    if (scrolled > 0) {
      await expect.poll(() => identity.evaluate(node => node.closest('td').getBoundingClientRect().left)).toBeCloseTo(before, 0);
    }
    await page.getByTestId('seller-table').evaluate(node => node.querySelectorAll('.ant-table-content,.ant-table-body').forEach(element => { element.scrollLeft = 0; }));
    const captureSize = `${width}${navigation ? `-${navigation}` : ''}`;
    if (width === 1920 && collapsed) {
      // Reproduce the deployed defect inside the actual production shell.
      // This is the original workspace flex rule and default child shrink.
      const legacyLayout = await page.addStyleTag({ content: '[data-testid="sellers-workspace"] { flex: 1 1 0 !important; } [data-testid="sellers-workspace"] > * { flex-shrink: 1 !important; }' });
      try {
        await expect.poll(async () => [...new Set((await workspaceClipping(page)).map(item => item.group))].sort()).toEqual(['filters', 'pagination', 'statistics']);
        await capture(page, testInfo, 'sellers-1920-collapsed-legacy-clipping');
      } finally { await legacyLayout.evaluate(node => node.remove()); }
    }
    await expect.poll(() => workspaceClipping(page)).toEqual([]);
    await capture(page, testInfo, `sellers-${captureSize}`);
    await revealThroughPageScroll(page.getByTestId('seller-stats'));
    const filters = page.getByRole('region', { name: 'Seller filters', exact: true }).last();
    await revealThroughPageScroll(filters);
    await expect(filters.getByRole('combobox')).toHaveCount(3);
    await expect(filters.getByRole('button', { name: 'Refresh sellers', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(filters.getByText('Showing 50 of 67 storefronts', { exact: true })).toBeInViewport({ ratio: 1 });
    await capture(page, testInfo, `sellers-filters-${captureSize}`);
    await page.getByTestId('seller-table').scrollIntoViewIfNeeded();
    await capture(page, testInfo, `sellers-table-${captureSize}`);
    const footer = page.getByTestId('seller-table').locator(':scope > div:last-child');
    await revealThroughPageScroll(footer);
    await expect(footer.getByText('Showing 1 to 50 of 67', { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(footer.getByRole('combobox', { name: 'Sellers per page', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(footer.locator('.ant-pagination-next').getByRole('button')).toBeEnabled();
    await capture(page, testInfo, `sellers-pagination-${captureSize}`);
    await revealThroughPageScroll(page.getByTestId('seller-landscape'));
    await expect(page.getByTestId('seller-landscape').getByText('Future dated', { exact: true })).toBeInViewport({ ratio: 1 });
    expect(await page.locator('.routes-container').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await capture(page, testInfo, `sellers-overview-${captureSize}`);
    expect(errors).toEqual([]);
  });
}

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 800 }]) {
  test(`catalog import fits the production shell at ${viewport.width}px and restores keyboard focus`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const state = await mockWorkspace(page);
    await openWorkspace(page);
    const trigger = page.getByRole('region', { name: 'Seller filters', exact: true }).last().getByRole('button', { name: /Import catalog$/ });
    await revealThroughPageScroll(trigger);
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Inventory Bulk Import', exact: true });
    await expect(dialog).toBeVisible();
    await assertDialogFits(dialog);
    const types = dialog.getByRole('group', { name: 'Import type', exact: true });
    await expect(types.getByRole('button')).toHaveText(['Catalog Sync', 'Ajio Catalog', 'Tags Import', 'Global Upload']);
    await expect(types.getByRole('button', { name: 'Catalog Sync', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const dimensions = await page.getByTestId('bulk-import-workspace').evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
    const body = page.getByTestId('bulk-import-body');
    const bodyState = await body.evaluate(node => {
      node.scrollTop = node.scrollHeight;
      return { overflow: getComputedStyle(node).overflowY, height: node.clientHeight, scrollHeight: node.scrollHeight, scrollTop: node.scrollTop };
    });
    expect(bodyState.overflow).toBe('auto');
    expect(bodyState.height).toBeGreaterThan(100);
    if (bodyState.scrollHeight > bodyState.height + 1) expect(bodyState.scrollTop).toBeGreaterThan(0);
    await expect(dialog.getByRole('button', { name: 'Start Import', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('button', { name: 'Start Import', exact: true })).toBeDisabled();
    await capture(page, testInfo, `seller-import-${viewport.width}`);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    expect(state.writes).toHaveLength(0);
  });
}

test('seller viewers have profile access without management, catalog or synchronization actions', async ({ page }) => {
  await mockWorkspace(page, { principal: { ...administrator, role: { name: 'brand_manager' }, permissions: ['seller_view'], assignedSellers: ['seller-1'] }, restricted: true });
  await openWorkspace(page);
  await expect(page.getByRole('button', { name: /Add (seller|store)/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Sync all|Sync selected|Import catalog/i })).toHaveCount(0);
  await page.getByRole('button', { name: `Actions for ${sellerName(1)}`, exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Seller details', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Edit seller|Open catalog|Sync|Pause seller|Resume seller|Import/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await openDetails(page);
  await expect(details(page).getByRole('button', { name: 'Edit seller', exact: true })).toHaveCount(0);
  await expect(details(page).getByRole('button', { name: 'Open catalog', exact: true })).toHaveCount(0);
  await expect(details(page).locator('input[type="password"]')).toHaveCount(0);
});

test('seller details fetch the scoped profile, show failure and retry, and fit a mobile viewport', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const state = await mockWorkspace(page, { failDetails: true });
  await openWorkspace(page);
  await openDetails(page);
  await expect(details(page).getByRole('button', { name: 'Retry seller details', exact: true })).toBeVisible();
  await expect(details(page)).not.toContainText('PROFILE_SUMMARY_ONLY');
  state.failDetails = false;
  await details(page).getByRole('button', { name: 'Retry seller details', exact: true }).click();
  await expect(details(page)).toContainText('verified.contact@example.test');
  expect(state.calls.filter(call => call.kind === 'details').every(call => call.params.limit === '1')).toBe(true);
  await assertDialogFits(page.getByRole('dialog', { name: `Seller details: ${sellerName(1)}`, exact: true }));
  await capture(page, testInfo, 'seller-details-mobile');
});

test('authorization changes close seller details and discard the former profile response', async ({ page }) => {
  const profile = deferred(), auth = deferred();
  const state = await mockWorkspace(page, { holdDetails: profile });
  try {
    await openWorkspace(page);
    await openDetails(page);
    await expect.poll(() => state.heldDetails).toBe(1);
    state.restricted = true;
    state.holdAuth = auth;
    await emitAccessChange(page);
    await expect.poll(() => state.authCalls).toBe(2);
    await expect(details(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__sellerWorkspaceAborts.includes('/api/sellers/seller-1'))).toBe(true);
    profile.release();
    await expect.poll(() => state.completedDetails).toBe(1);
    auth.release();
    await expect(sellerRows(page)).toHaveCount(1);
    await expect(details(page)).toHaveCount(0);
    await expect(page.getByText('verified.contact@example.test', { exact: true })).toHaveCount(0);
  } finally { profile.release(); auth.release(); }
});

test('seller detail synchronization passes the selected seller ID to the Playwright job route', async ({ page }) => {
  const state = await mockWorkspace(page);
  await openWorkspace(page);
  await openDetails(page);
  await details(page).getByRole('button', { name: 'Sync seller', exact: true }).click();
  await expect.poll(() => state.calls.filter(call => call.kind === 'sync')).toEqual([
    { kind: 'sync', path: '/api/scraper/scrape/start', method: 'POST', body: { sellerId: 'seller-1', asinIds: [], onlyMissing: false } },
  ]);
  expect(state.calls.some(call => call.path?.includes('/undefined'))).toBe(false);
});

test('authorization changes dismiss an open pause confirmation before it can write', async ({ page }) => {
  const auth = deferred();
  const state = await mockWorkspace(page);
  try {
    await openWorkspace(page);
    await page.getByRole('button', { name: `Actions for ${sellerName(1)}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pause seller', exact: true }).click();
    const confirmation = page.getByRole('dialog').filter({ hasText: `Pause ${sellerName(1)}?` });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button', { name: 'Pause seller', exact: true })).toBeEnabled();
    state.restricted = true;
    state.holdAuth = auth;
    await emitAccessChange(page);
    await expect.poll(() => state.authCalls).toBe(2);
    await expect(confirmation).toHaveCount(0);
    expect(state.writes).toHaveLength(0);
    auth.release();
    await expect(sellerRows(page)).toHaveCount(1);
    await expect(confirmation).toHaveCount(0);
    expect(state.writes).toHaveLength(0);
  } finally { auth.release(); }
});

test('create seller validates fields and keeps a pending save open without duplicate writes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const save = deferred();
  const state = await mockWorkspace(page, { holdSave: save });
  try {
    await openWorkspace(page);
    await page.getByRole('button', { name: /Add (seller|store)/i }).click();
    const dialog = page.getByRole('dialog', { name: 'Create seller', exact: true });
    await expect(dialog).toBeVisible();
    await form(page).getByLabel('Seller name', { exact: true }).fill('   ');
    await form(page).getByLabel('Seller ID', { exact: true }).fill('NEW-MERCHANT-1');
    await form(page).getByLabel('Contact email', { exact: true }).fill('invalid-email');
    await dialog.getByRole('button', { name: 'Create seller', exact: true }).click();
    await expect(form(page)).toContainText('Enter a seller name.');
    await expect(form(page)).toContainText('Enter a valid email address.');
    expect(state.writes).toHaveLength(0);
    await form(page).getByLabel('Seller name', { exact: true }).fill('New Seller Workspace');
    await form(page).getByLabel('Contact email', { exact: true }).fill('new.seller@example.test');
    await assertDialogFits(dialog);
    await capture(page, testInfo, 'seller-create-mobile');
    await dialog.getByRole('button', { name: 'Create seller', exact: true }).click();
    await expect.poll(() => state.writes.length).toBe(1);
    await expect(dialog.getByRole('button', { name: 'Create seller', exact: true })).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(form(page).getByLabel('Seller name', { exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].payload).toMatchObject({ name: 'New Seller Workspace', sellerId: 'NEW-MERCHANT-1', email: 'new.seller@example.test' });
    for (const key of ['liveSyncClientId', 'liveSyncClientSecret', 'octoparseId']) expect(state.writes[0].payload).not.toHaveProperty(key);
    save.release();
    await expect(dialog).not.toBeVisible();
    await expect.poll(() => state.sellers.some(seller => seller.name === 'New Seller Workspace')).toBe(true);
  } finally { save.release(); }
});

test('edit preserves immutable identity, reports failed saves and omits credentials from the payload', async ({ page }, testInfo) => {
  const state = await mockWorkspace(page, { failSave: true });
  await openWorkspace(page);
  await openDetails(page);
  await details(page).getByRole('button', { name: 'Edit seller', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Edit seller: ${sellerName(1)}`, exact: true });
  await expect(dialog).toBeVisible();
  await expect(form(page).getByLabel('Seller ID', { exact: true })).toBeDisabled();
  await expect(form(page).getByRole('combobox', { name: 'Marketplace', exact: true })).toBeDisabled();
  await expect(form(page).locator('input[type="password"]')).toHaveCount(0);
  await form(page).getByLabel('Seller name', { exact: true }).fill('Updated seller identity');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toContainText('Seller could not be saved. Please retry.');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save changes', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect(dialog.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  await expect(form(page).getByLabel('Seller name', { exact: true })).toHaveValue('Updated seller identity');
  expect(state.writes).toHaveLength(1);
  for (const key of ['marketplace', 'sellerId', 'liveSyncClientId', 'liveSyncClientSecret', 'octoparseId']) {
    expect(state.writes[0].payload).not.toHaveProperty(key);
  }
  expect(state.writes[0].payload).not.toHaveProperty('assignedUserIds');
  await capture(page, testInfo, 'seller-edit-retry');
  state.failSave = false;
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(state.writes).toHaveLength(2);
});

test('primary task owner can be selected without removing account manager access', async ({page}) => {
  const state=await mockWorkspace(page,{principal:{...administrator,permissions:[...permissions,'tasks_view','tasks_manage']}});
  await page.route('**/api/sellers/seller-1/task-routing-options',route=>route.fulfill({json:{
    success:true,data:{current:null,options:[
      {assigneeId:'manager-1',assigneeName:'Meera Chandrasekhar',reviewerId:'supervisor-1',reviewerName:'Direct Supervisor'},
      {assigneeId:'manager-2',assigneeName:'Rohan Shah',reviewerId:'supervisor-1',reviewerName:'Direct Supervisor'}
    ]},
  }}));
  await openWorkspace(page);
  await openDetails(page);
  await details(page).getByRole('button',{name:'Edit seller',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:`Edit seller: ${sellerName(1)}`});
  const owner=dialog.getByRole('combobox',{name:'Primary task owner and reviewer'});
  await expect(owner).toBeEnabled();
  await owner.click();
  await page.getByText('Meera Chandrasekhar · Supervisor: Direct Supervisor',{exact:true}).click();
  await dialog.getByRole('button',{name:'Save changes',exact:true}).click();
  await expect(dialog).not.toBeVisible();
  expect(state.writes[0].payload.taskRouting).toEqual({assigneeId:'manager-1',reviewerId:'supervisor-1'});
  expect(state.writes[0].payload).not.toHaveProperty('assignedUserIds');
});

test('manager directory failure is actionable and cannot silently clear an existing assignment', async ({ page }) => {
  const state = await mockWorkspace(page);
  await openWorkspace(page);
  await openDetails(page);
  state.failOptions = true;
  await details(page).getByRole('button', { name: 'Edit seller', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Edit seller: ${sellerName(1)}`, exact: true });
  await expect(dialog.getByRole('button', { name: /Retry.*manager/i })).toBeVisible();
  await expect(form(page).getByRole('combobox', { name: 'Account managers', exact: true })).toBeDisabled();
  await expect(form(page)).toContainText('Existing assignments will be kept.');
  expect(state.writes).toHaveLength(0);
  await expect(form(page)).toContainText('Meera Chandrasekhar');
  await form(page).getByLabel('Seller name', { exact: true }).fill('Safe profile change');
  await expect(dialog.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(state.writes[0].payload.name).toBe('Safe profile change');
  expect(state.writes[0].payload).not.toHaveProperty('assignedUserIds');
  expect(state.sellers[0].managers.map(manager => manager._id)).toEqual(['manager-1']);
});

test('catalog uses bounded pages, resets search and selection, and reports filtered totals', async ({ page }, testInfo) => {
  const state = await mockWorkspace(page);
  await openWorkspace(page);
  await openCatalog(page);
  await expect(catalogRows(page)).toHaveCount(50);
  await expect(catalogRows(page).first()).toContainText('B000000001');
  await catalogRows(page).first().getByRole('checkbox').check();
  await catalog(page).locator('.ant-pagination-next').click();
  await expect(catalogRows(page)).toHaveCount(50);
  await expect(catalogRows(page).first()).toContainText('B000000051');
  await expect(catalogRows(page).getByRole('checkbox', { checked: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Search seller catalog', exact: true }).fill('SKU-127');
  await expect.poll(() => state.calls.filter(call => call.kind === 'catalog').at(-1)?.params).toMatchObject({ page: '1', search: 'SKU-127' });
  await expect(catalogRows(page)).toHaveCount(1);
  await expect(catalogRows(page).first()).toContainText('B000000127');
  await expect(catalog(page).locator('.ant-pagination-next').getByRole('button')).toBeDisabled();
  await expect(catalog(page)).toContainText('1 matching records');
  await page.getByRole('textbox', { name: 'Search seller catalog', exact: true }).fill('');
  await selectOption(page, 'Catalog status', 'Active');
  await expect.poll(() => state.calls.filter(call => call.kind === 'catalog').at(-1)?.params).toMatchObject({ page: '1', status: 'Active' });
  await expect(catalogRows(page)).toHaveCount(50);
  await expect(catalogRows(page).first()).toContainText('B000000002');
  expect(state.calls.filter(call => call.kind === 'catalog').every(call => Number(call.params.limit) <= 200)).toBe(true);
  await expect(catalog(page).getByRole('button', { name: /Select all.*127/i })).toHaveCount(0);
  await capture(page, testInfo, 'seller-catalog-filtered');
});

test('catalog readers can inspect products without selection, imports, writes or sync controls', async ({ page }, testInfo) => {
  await mockWorkspace(page, { principal: { ...administrator, permissions: ['seller_view', 'asinmanager_view'] } });
  await openWorkspace(page);
  await openCatalog(page);
  await expect(catalogRows(page)).toHaveCount(50);
  await expect(catalog(page).getByRole('checkbox')).toHaveCount(0);
  await expect(catalog(page).getByRole('button', { name: /Add ASIN|Import|Delete|Pause|Resume|Sync/i })).toHaveCount(0);
  await expect(catalog(page).getByRole('button', { name: /Edit/i })).toHaveCount(0);
  await catalog(page).getByRole('button', { name: 'Actions for product B000000001', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'View product details', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Edit product|Pause product|Resume product|Archive product|Sync product|Delete product/i })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'View product details', exact: true }).click();
  const product = page.getByRole('dialog', { name: 'Product details: B000000001', exact: true });
  await expect(product).toBeVisible();
  const value = label => product.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
  await expect(value('SKU')).toHaveText('SKU-001');
  await expect(value('Recorded price')).toHaveText('Not recorded');
  await expect(value('Best seller rank')).toHaveText('Not recorded');
  await expect(value('Customer rating')).toHaveText('4.7');
  await expect(value('Reviews')).toHaveText('123');
  await expect(value('Sold by')).toHaveText('Arcadia Retail');
  await expect(value('Uploaded price')).toContainText('1,299');
  await expect(product).toContainText('Soft cotton fabric');
  await expect(product).toContainText('Machine washable');
  await expect(product).toContainText('#12 in Home accessories');
  await expect(product.getByRole('link', { name: 'Open marketplace listing', exact: true })).toHaveAttribute('href', 'https://www.amazon.in/dp/B000000001');
  await expect(product.getByRole('button', { name: /Edit|Delete|Save|Sync/i })).toHaveCount(0);
  const catalogLayer = await catalog(page).evaluate(node => Number.parseInt(getComputedStyle(node.closest('.ant-modal-wrap')).zIndex, 10));
  const productMaskLayer = await product.evaluate(node => {
    const mask = node.closest('.ant-modal-root')?.querySelector('.ant-modal-mask');
    return mask ? Number.parseInt(getComputedStyle(mask).zIndex, 10) : null;
  });
  expect(Number.isFinite(catalogLayer)).toBe(true);
  expect(Number.isFinite(productMaskLayer)).toBe(true);
  expect(productMaskLayer).toBeGreaterThan(catalogLayer);
  await capture(page, testInfo, 'seller-product-inspection');
  await product.getByRole('button', { name: 'Close product details', exact: true }).click();
  await expect(product).not.toBeVisible();
  await expect(catalog(page)).toBeVisible();
});

test('catalog failure is distinct from empty results and retry restores the bounded page', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const state = await mockWorkspace(page, { failCatalog: true });
  await openWorkspace(page);
  await openCatalog(page);
  await expect(catalog(page).getByRole('button', { name: 'Retry catalog', exact: true })).toBeVisible();
  await expect(catalog(page)).not.toContainText('No products');
  state.failCatalog = false;
  await catalog(page).getByRole('button', { name: 'Retry catalog', exact: true }).click();
  await expect(catalogRows(page)).toHaveCount(50);
  await assertDialogFits(page.getByRole('dialog', { name: `Catalog: ${sellerName(1)}`, exact: true }));
  await capture(page, testInfo, 'seller-catalog-mobile');
});

test('authorization revocation closes catalog and aborts a pending former-scope page', async ({ page }) => {
  const pending = deferred(), auth = deferred();
  const state = await mockWorkspace(page);
  try {
    await openWorkspace(page);
    await openCatalog(page);
    await expect(catalogRows(page)).toHaveCount(50);
    state.holdCatalog = pending;
    await catalog(page).locator('.ant-pagination-next').click();
    await expect.poll(() => state.heldCatalog).toBe(1);
    state.restricted = true;
    state.holdAuth = auth;
    await emitAccessChange(page);
    await expect.poll(() => state.authCalls).toBe(2);
    await expect(catalog(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__sellerWorkspaceAborts.includes('/api/asins/seller/seller-1'))).toBe(true);
    pending.release();
    await expect.poll(() => state.completedCatalog).toBe(1);
    auth.release();
    await expect(sellerRows(page)).toHaveCount(1);
    await expect(catalog(page)).toHaveCount(0);
    await expect(page.getByText('B000000051', { exact: true })).toHaveCount(0);
  } finally { pending.release(); auth.release(); }
});

test('paused sellers keep catalog readable while mutation and sync controls remain unavailable', async ({ page }) => {
  await mockWorkspace(page);
  await openWorkspace(page);
  await openCatalog(page, 2);
  await expect(catalogRows(page)).toHaveCount(50);
  await expect(catalog(page)).toContainText(/paused/i);
  const mutations = catalog(page).getByRole('button', { name: /Add ASIN|Import|Delete|Pause|Resume|Sync|Edit/i });
  for (const button of await mutations.all()) await expect(button).toBeDisabled();
  await expect(catalog(page).getByRole('checkbox')).toHaveCount(0);
  await catalog(page).getByRole('button', { name: 'Actions for product B000000001', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Edit product|Pause product|Resume product|Archive product|Sync product|Delete product/i })).toHaveCount(0);
});
