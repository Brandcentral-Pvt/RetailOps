import { test, expect } from '@playwright/test';

const actor = {
  Id: 'sync-reviewer', _id: 'sync-reviewer', firstName: 'Sync', lastName: 'Reviewer', role: { name: 'admin' }, assignedSellers: [],
  permissions: ['seller_view', 'seller_manage', 'asinmanager_view', 'scraping_manage'],
};
const seller = {
  _id: 'seller-one', name: 'Northstar Store', sellerId: 'NORTHSTAR-MERCHANT', marketplace: 'amazon.in', status: 'Active', isActive: true,
  totalAsins: 5, activeAsins: 5, managers: [], lastScraped: '2026-11-29T10:00:00', liveSyncEnabled: true, liveSyncConfigured: true,
};
const otherSeller = { ...seller, _id: 'seller-ajio', name: 'Westside Ajio', marketplace: 'ajio' };
const runId = 'run-accepted-one';
const idle = id => ({ sellerId: id, liveSync: { runId: null, status: 'IDLE', terminal: false } });
const run = (status = 'RUNNING', options = {}) => ({ sellerId: seller._id, liveSync: {
  runId, status, terminal: !['RUNNING', 'QUEUED'].includes(status), progress: { processed: 0, total: 5 }, lastResult: null, error: null, reason: null, ...options,
} });
const completed = () => run('COMPLETED', { progress: { processed: 5, total: 5 }, lastResult: { totalAsins: 5, success: 5, failed: 0, pending: 0, skipped: 0 } });
const partial = () => run('PARTIAL', { progress: { processed: 3, total: 5 }, lastResult: { totalAsins: 5, success: 2, failed: 1, pending: 2, skipped: 0 }, error: 'Some provider results remain unavailable.' });
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };

async function mockWorkspace(page, options = {}) {
  const state = {
    principal: structuredClone(actor), sellers: [structuredClone(seller), structuredClone(otherSeller)], latest: idle(seller._id),
    runs: { [runId]: run('QUEUED') }, acceptance: { success: true, accepted: true, sellerId: seller._id, runId, status: 'QUEUED', reused: false },
    statusCalls: [], starts: [], authCalls: 0, holdDiscovery: null, holdExact: null, holdStart: null, holdAuth: null, overrideStatus: null,
    pendingStatus: 0, peakStatus: 0, ...options,
  };
  await page.clock.install({ time: new Date('2026-11-30T10:00:00Z') });
  await page.route('**/socket.io/**', route => route.abort());
  await page.routeWebSocket('**/socket.io/**', socket => socket.close());
  await page.addInitScript(() => {
    localStorage.setItem('retailops_onboarding_complete', 'true');
    window.__sellerSyncAborts = [];
    const original = window.fetch;
    window.fetch = function(input, options = {}) {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (options.signal && /\/market-sync\/sync\/(status|live)\//.test(url.pathname)) {
        options.signal.addEventListener('abort', () => window.__sellerSyncAborts.push(url.pathname + url.search), { once: true });
      }
      return original.call(this, input, options);
    };
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const send = (json, status = 200) => route.fulfill({ status, json });
    if (path === '/api/auth/me') { state.authCalls++; if (state.holdAuth) await state.holdAuth.promise; return send({ success: true, data: state.principal }); }
    if (path === '/api/market-sync/sync-all-live/status') {
      state.globalStatusCalls ||= [];
      state.globalStatusCalls.push(url.searchParams.get('runId'));
      return send(state.globalStatus || { success: true, isRunning: false, activeSyncs: 0 });
    }
    if (path === '/api/market-sync/sync-all-live' && request.method() === 'POST') {
      return send({ success: true, runId: 'global-run-one' });
    }
    if (path.startsWith('/api/market-sync/sync/status/')) {
      const id = decodeURIComponent(path.split('/').at(-1)), requestedRunId = url.searchParams.get('runId');
      const hold = requestedRunId ? state.holdExact : state.holdDiscovery;
      const body = structuredClone(state.overrideStatus || (requestedRunId ? state.runs[requestedRunId] : id === seller._id ? state.latest : idle(id)));
      const status = body ? (body.httpStatus || 200) : 404;
      state.statusCalls.push({ sellerId: id, runId: requestedRunId });
      state.pendingStatus++; state.peakStatus = Math.max(state.peakStatus, state.pendingStatus);
      try {
        if (hold) await hold.promise;
        await send(body || { success: false, error: 'Run not found.' }, status);
      } catch (error) { if (!hold && !request.failure()) throw error; }
      finally { state.pendingStatus--; }
      return;
    }
    if (path.startsWith('/api/market-sync/sync/live/') && request.method() === 'POST') {
      const hold = state.holdStart, response = structuredClone(state.acceptance);
      state.starts.push({ sellerId: path.split('/').at(-1), body: request.postDataJSON() });
      if (response?.runId && state.runs[response.runId]) state.latest = state.runs[response.runId];
      try { if (hold) await hold.promise; await send(response); }
      catch (error) { if (!hold && !request.failure()) throw error; }
      return;
    }
    if (path === '/api/sellers/options') return send({ success: true, data: [] });
    if (path === '/api/sellers/stats') return send({ success: true, data: {
      totalStores: state.sellers.length, activeStores: state.sellers.filter(row => row.isActive).length, pausedStores: 0,
      totalAsins: 10, activeAsins: 10, marketplaces: 2, activeToday: 0,
      marketplaceBreakdown: [{ marketplace: 'amazon.in', stores: 1, activeStores: 1, totalAsins: 5, activeAsins: 5 }],
      freshness: { within24Hours: 0, oneToSevenDays: state.sellers.length, olderThanSevenDays: 0, neverSynced: 0, futureDated: 0 }, asOf: '2026-11-30T10:00:00',
    } });
    if (path === '/api/sellers') {
      const search = url.searchParams.get('search')?.toLowerCase();
      const rows = state.sellers.filter(row => !search || row.name.toLowerCase().includes(search));
      return send({ success: true, data: { sellers: rows, pagination: { page: 1, limit: 50, total: rows.length, totalPages: 1, sortBy: 'name', sortOrder: 'asc' } } });
    }
    return send({ success: true, data: [] });
  });
  return state;
}

const statusFor = page => page.getByRole('status', { name: `Live sync for ${seller.name}`, exact: true });
async function open(page) {
  await page.goto('/tests/fixtures/sellers-phase6.html');
  await expect(page.getByTestId('seller-table').getByText(seller.name, { exact: true })).toBeVisible({ timeout: 20000 });
}
async function action(page, label) {
  await page.getByRole('button', { name: `Actions for ${seller.name}`, exact: true }).click();
  const item = page.getByRole('menuitem', { name: label, exact: true });
  await expect(item).toBeVisible();
  return item;
}
async function start(page) { await (await action(page, 'Live sync')).click(); }
async function check(page) { await (await action(page, 'Check live sync status')).click(); }
async function tick(page) { await page.clock.fastForward(8100); }
async function accessChanged(page) { await page.evaluate(async () => { const { getSocket } = await import('/src/services/realtimeService.ts'); getSocket().emitEvent(['access_profile_changed', {}]); }); }

test('acceptance follows one exact run through queued, running and verified completion', async ({ page }) => {
  const state = await mockWorkspace(page); await open(page); await start(page);
  await expect(statusFor(page)).toContainText('Queued'); await expect(statusFor(page)).toHaveAttribute('data-run-id', runId);
  await expect.poll(() => state.statusCalls.filter(call => call.runId).length).toBe(1);
  state.runs[runId] = run('RUNNING', { progress: { processed: 2, total: 5 } }); await tick(page);
  await expect(statusFor(page)).toContainText('Running'); await expect(statusFor(page)).toContainText('2/5 processed');
  state.runs[runId] = completed(); await tick(page);
  await expect(statusFor(page)).toContainText('Completed'); await expect(statusFor(page)).toContainText('5/5 updated');
  expect(state.statusCalls.filter(call => call.runId).every(call => call.runId === runId)).toBe(true);
  expect(state.statusCalls.every(call => call.sellerId === seller._id)).toBe(true);
  const calls = state.statusCalls.length; await tick(page); expect(state.statusCalls).toHaveLength(calls);
});

test('duplicate clicks reuse the accepted run and late discovery cannot replace it', async ({ page }) => {
  const discovery = deferred(), acceptance = deferred();
  const state = await mockWorkspace(page, { holdDiscovery: discovery, holdStart: acceptance,
    acceptance: { success: true, accepted: true, sellerId: seller._id, runId, status: 'RUNNING', reused: true }, runs: { [runId]: run() } });
  await open(page); await expect.poll(() => state.statusCalls.length).toBe(1);
  const item = await action(page, 'Live sync'); await item.evaluate(node => { node.click(); node.click(); });
  await expect(statusFor(page)).toContainText('Requesting sync'); await expect.poll(() => state.starts.length).toBe(1);
  acceptance.release(); await expect(statusFor(page)).toContainText('Running');
  discovery.release(); await expect(statusFor(page)).toHaveAttribute('data-run-id', runId);
  await expect(statusFor(page)).toContainText('Running');
  await expect.poll(() => page.evaluate(() => window.__sellerSyncAborts.some(url => url.endsWith('/status/seller-one')))).toBe(true);
  expect(state.starts).toHaveLength(1);
});

test('refresh restores the scoped server run and resumes polling its exact ID', async ({ page }) => {
  const state = await mockWorkspace(page, { latest: run(), runs: { [runId]: run() } });
  await open(page); await expect(statusFor(page)).toContainText('Running'); await tick(page);
  await expect.poll(() => state.statusCalls.some(call => call.runId === runId)).toBe(true);
  await page.reload(); await expect(statusFor(page)).toContainText('Running'); await tick(page);
  await expect.poll(() => state.statusCalls.filter(call => call.runId).length).toBeGreaterThanOrEqual(2);
  expect(state.statusCalls.filter(call => !call.runId)).toHaveLength(2);
  expect(state.statusCalls.filter(call => call.runId).every(call => call.runId === runId)).toBe(true);
  expect(state.starts).toHaveLength(0);
});

for (const [name, response] of [
  ['idle', idle(seller._id)], ['missing payload', { sellerId: seller._id }],
  ['another run', run('COMPLETED', { ...completed().liveSync, runId: 'stale-run' })],
  ['unknown state', run('UNKNOWN')], ['unknown run', { httpStatus: 404, success: false, error: 'Run not found.' }],
  ['inconsistent completed counts', run('COMPLETED', { progress: { processed: 5, total: 5 }, lastResult: { totalAsins: 5, success: 4, failed: 0, pending: 1, skipped: 0 } })],
  ['skipped work labelled complete', run('COMPLETED', { progress: { processed: 5, total: 5 }, lastResult: { totalAsins: 5, success: 4, failed: 0, pending: 0, skipped: 1 } })],
]) {
  test(`${name} cannot complete an accepted run and status retrieval remains actionable`, async ({ page }) => {
    const state = await mockWorkspace(page, { runs: { [runId]: run() } }); await open(page); await start(page);
    await expect(statusFor(page)).toContainText('Running'); state.overrideStatus = response; await check(page);
    await expect(statusFor(page)).toContainText('Status unavailable'); await expect(statusFor(page)).not.toContainText('Completed');
    await expect(page.getByText(/^Live sync completed:/)).toHaveCount(0);
    state.overrideStatus = null; state.runs[runId] = completed();
    await statusFor(page).getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(statusFor(page)).toContainText('Completed'); expect(state.statusCalls.at(-1).runId).toBe(runId);
  });
}

for (const [code, label] of [['PARTIAL', 'Partially completed'], ['DEFERRED', 'Deferred'], ['FAILED', 'Failed'], ['CANCELLED', 'Cancelled'], ['INTERRUPTED', 'Interrupted']]) {
  test(`${label} shows unfinished counts and retries only the recorded run scope`, async ({ page }) => {
    const initial = { ...partial(), liveSync: { ...partial().liveSync, status: code } };
    const state = await mockWorkspace(page, { latest: initial, runs: { [runId]: initial } }); await open(page);
    await expect(statusFor(page)).toContainText(label); await expect(statusFor(page)).toContainText('2/5 updated · 1 failed · 2 pending');
    const retryId = 'run-retry-one'; state.acceptance = { ...state.acceptance, runId: retryId }; state.runs[retryId] = run('QUEUED', { runId: retryId });
    await statusFor(page).getByRole('button', { name: 'Retry live sync', exact: true }).click();
    await expect(statusFor(page)).toContainText('Queued'); await expect(statusFor(page)).toHaveAttribute('data-run-id', retryId);
    expect(state.starts).toEqual([{ sellerId: seller._id, body: { retryRunId: runId } }]);
    await expect.poll(() => state.statusCalls.at(-1)?.runId).toBe(retryId);
  });
}

test('paused sellers keep interrupted status readable while retry remains disabled', async ({ page }) => {
  const state = await mockWorkspace(page, {
    sellers: [{ ...seller, status: 'Inactive', isActive: false }],
    latest: run('INTERRUPTED', { reason: 'seller_sync_paused', lastResult: { totalAsins: 5, success: 0, failed: 0, pending: 5, skipped: 0 } }),
  });
  await open(page); await expect(statusFor(page)).toContainText('Seller paused. Resume the seller before retrying.');
  await expect(statusFor(page).getByRole('button', { name: 'Retry live sync', exact: true })).toHaveCount(0);
  await expect(await action(page, 'Retry live sync')).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('menuitem', { name: 'Check live sync status', exact: true }).click();
  await expect.poll(() => state.statusCalls.length).toBe(2); expect(state.starts).toHaveLength(0);
});

test('all skipped records remain skipped without a success toast or unfinished-only retry', async ({ page }) => {
  await mockWorkspace(page, { latest: run('SKIPPED', { progress: { processed: 5, total: 5 }, lastResult: { totalAsins: 5, success: 0, failed: 0, pending: 0, skipped: 5 } }) });
  await open(page); await expect(statusFor(page)).toContainText('Skipped'); await expect(statusFor(page)).toContainText('0/5 updated · 5 skipped');
  await expect(statusFor(page).getByRole('button', { name: 'Retry live sync', exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Live sync completed:/)).toHaveCount(0);
});

test('view-only sync permission can monitor but cannot start or retry a run', async ({ page }) => {
  const state = await mockWorkspace(page, { principal: { ...actor, permissions: ['seller_view', 'scraping_view'] }, latest: partial() });
  await open(page); await expect(statusFor(page)).toContainText('Partially completed');
  await expect(statusFor(page).getByRole('button', { name: 'Retry live sync', exact: true })).toHaveCount(0);
  const item = await action(page, 'Check live sync status'); await expect(item).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^(Retry live sync|Live sync|Sync catalog)$/ })).toHaveCount(0);
  expect(state.starts).toHaveLength(0);
});

test('accounts without sync permissions make no status discovery requests', async ({ page }) => {
  const state = await mockWorkspace(page, { principal: { ...actor, permissions: ['seller_view'] }, latest: run() });
  await open(page); await tick(page); expect(state.statusCalls).toHaveLength(0); await expect(statusFor(page)).toHaveCount(0);
});

test('permission changes abort a pending exact status request and discard the former run', async ({ page }) => {
  const hold = deferred(), auth = deferred();
  const state = await mockWorkspace(page, { latest: run(), runs: { [runId]: completed() }, holdExact: hold });
  await open(page); await expect(statusFor(page)).toContainText('Running'); await tick(page);
  await expect.poll(() => state.statusCalls.filter(call => call.runId).length).toBe(1);
  state.holdAuth = auth; state.principal = { ...actor, permissions: ['seller_view'] }; await accessChanged(page);
  await expect(statusFor(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__sellerSyncAborts.some(url => url.includes('runId=run-accepted-one')))).toBe(true);
  hold.release(); auth.release();
  await expect(page.getByTestId('seller-table').getByText(seller.name, { exact: true })).toBeVisible();
  await tick(page); await expect(statusFor(page)).toHaveCount(0);
  await expect(page.getByText(/^Live sync completed:/)).toHaveCount(0);
  expect(state.statusCalls).toHaveLength(2);
});

test('permission changes abort pending admission and suppress its late acceptance', async ({ page }) => {
  const hold = deferred(), state = await mockWorkspace(page, { holdStart: hold }); await open(page); await start(page);
  await expect(statusFor(page)).toContainText('Requesting sync');
  await expect.poll(() => state.starts.length).toBe(1);
  state.principal = { ...actor, permissions: ['seller_view'] }; await accessChanged(page);
  await expect(statusFor(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__sellerSyncAborts.some(url => url.endsWith('/live/seller-one')))).toBe(true);
  hold.release(); await tick(page);
  await expect(page.getByText('Live sync accepted. Following its recorded progress.', { exact: true })).toHaveCount(0);
  expect(state.statusCalls.filter(call => call.runId)).toHaveLength(0);
});

test('status discovery is bounded to four visible Amazon requests and is cancelled on a filter change', async ({ page }) => {
  const hold = deferred();
  const state = await mockWorkspace(page, { holdDiscovery: hold,
    sellers: [seller, ...Array.from({ length: 10 }, (_, index) => ({ ...seller, _id: `amazon-${index}`, name: `Amazon store ${index}` })), otherSeller],
  });
  await open(page); await expect.poll(() => state.statusCalls.length).toBe(4); expect(state.peakStatus).toBe(4);
  await page.getByRole('textbox', { name: 'Search sellers', exact: true }).fill('Westside');
  await page.clock.fastForward(600); await expect(page.getByTestId('seller-table').getByText(otherSeller.name, { exact: true })).toBeVisible();
  await expect(page.getByTestId('seller-table').getByText(seller.name, { exact: true })).toHaveCount(0);
  hold.release(); await tick(page); expect(state.statusCalls).toHaveLength(4);
  expect(state.statusCalls.every(call => call.sellerId !== otherSeller._id)).toBe(true);
});

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 800 }]) {
  test(`sync result labels, counts and retry remain reachable at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport); await mockWorkspace(page, { latest: partial() }); await open(page);
    const table = page.getByTestId('seller-table');
    const identity = table.locator(`tr[data-row-key="${seller._id}"]`).getByTestId('seller-identity');
    const status = statusFor(page); await expect(status).toHaveCount(1);
    await expect(status).toContainText('Partially completed');
    await expect(status).toContainText('2/5 updated · 1 failed · 2 pending');
    await expect(status).toContainText('Some provider results remain unavailable.');
    await identity.scrollIntoViewIfNeeded();
    const pinnedLeft = await identity.evaluate(node => node.getBoundingClientRect().left);
    await table.locator('.ant-table-body').evaluate(node => { node.scrollLeft = node.scrollWidth; });
    await expect.poll(() => identity.evaluate(node => node.getBoundingClientRect().left)).toBeCloseTo(pinnedLeft, 0);
    await status.scrollIntoViewIfNeeded();
    await expect.poll(() => status.evaluate(node => Boolean(node.closest('[data-testid="seller-identity"]')))).toBe(viewport.width < 768);
    if (viewport.width < 768) {
      expect(await status.evaluate(node => {
        const rect = node.getBoundingClientRect(), cell = node.closest('td').getBoundingClientRect();
        return rect.left >= cell.left && rect.right <= cell.right && rect.top >= cell.top && rect.bottom <= cell.bottom;
      })).toBe(true);
    }
    const sellerButton = identity.getByRole('button', { name: `Open ${seller.name}`, exact: true });
    if (viewport.width < 768) await expect(sellerButton).toHaveAttribute('title', seller.name);
    await sellerButton.click({ trial: true });
    const retry = status.getByRole('button', { name: 'Retry live sync', exact: true });
    await expect(retry).toHaveCount(1); await expect(retry).toBeInViewport({ ratio: 1 });
    await retry.click({ trial: true });
    // Clear the intentional name hover before inspecting the header beneath its tooltip.
    await page.mouse.move(2, 2);
    // The fixture uses a controlled clock; allow the real desktop tooltip exit transition to finish.
    await page.clock.runFor(500);
    await expect(page.getByRole('tooltip').filter({ hasText: seller.name })).toBeHidden();
    const bounds = await status.evaluate(node => { const rect = node.getBoundingClientRect(); return { width: node.clientWidth, scroll: node.scrollWidth, height: rect.height }; });
    expect(bounds.scroll).toBeLessThanOrEqual(bounds.width + 1); expect(bounds.height).toBeGreaterThan(0);
    // Geometry alone misses a scrolling cell painting over the pinned identity.
    // Every wrapped line and the pinned cells must receive hits above that layer.
    const obscuredText = await status.evaluate(node => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const obscured = [];
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (!text.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(text);
        for (const rect of range.getClientRects()) {
          if (!rect.width || !rect.height) continue;
          for (const x of [rect.left + Math.min(2, rect.width / 2), rect.left + rect.width / 2, rect.right - Math.min(2, rect.width / 2)]) {
            const target = document.elementFromPoint(x, rect.top + rect.height / 2);
            if (!target || !node.contains(target)) obscured.push(text.textContent.trim());
          }
        }
      }
      return obscured;
    });
    expect(obscuredText).toEqual([]);
    for (const pinned of [identity, table.getByRole('columnheader', { name: 'STORE DETAILS', exact: true }),
      table.locator(`tr[data-row-key="${seller._id}"] .ant-table-selection-column`), table.locator('thead .ant-table-selection-column')]) {
      expect(await pinned.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return [rect.left + 3, rect.left + rect.width / 2, rect.right - 3].every(x => {
          const target = document.elementFromPoint(x, rect.top + rect.height / 2);
          return target && node.contains(target);
        });
      })).toBe(true);
    }
    const pageBounds = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    expect(pageBounds.scroll).toBeLessThanOrEqual(pageBounds.width + 1);
    await page.screenshot({ path: testInfo.outputPath(`seller-sync-result-${viewport.width}.png`), animations: 'disabled' });
    await page.getByRole('button', { name: `Actions for ${seller.name}`, exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Check live sync status', exact: true })).toBeVisible();
  });
}

test('an idle global snapshot cannot announce success for the accepted run', async ({ page }) => {
  const state = await mockWorkspace(page); await open(page);
  await page.getByRole('button', { name: 'Seller operations', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Live sync all sellers', exact: true }).click();
  await expect(page.getByText('Global live sync accepted. Following its recorded progress.', { exact: true })).toBeVisible();
  await expect(page.getByText('Global live sync running', { exact: true })).toBeVisible();
  await page.clock.fastForward(10100);
  await expect(page.getByText('Global sync stopped; check recorded results.', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Global sync completed:/)).toHaveCount(0);
  expect(state.globalStatusCalls.at(-1)).toBe('global-run-one');
});

test('a global completion event reads persisted partial counts before describing the outcome', async ({ page }) => {
  const state = await mockWorkspace(page); await open(page);
  await page.getByRole('button', { name: 'Seller operations', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Live sync all sellers', exact: true }).click();
  await expect(page.getByText('Global live sync accepted. Following its recorded progress.', { exact: true })).toBeVisible();
  await expect(page.getByText('Global live sync running', { exact: true })).toBeVisible();
  state.globalStatus = { success: true, runId: 'global-run-one', status: 'COMPLETED', isRunning: false,
    summary: { totalSellers: 3, success: 1, partial: 1, failed: 1, failedAsins: 2, aborted: false } };
  await page.evaluate(async () => { const { getSocket } = await import('/src/services/realtimeService.ts');
    getSocket().emitEvent(['liveSyncAll:completed', { success: 3, totalSellers: 3, totalAsinsUpdated: 500 }]); });
  await expect(page.getByText('Global sync finished with unfinished work: 1/3 sellers completed, 1 partial, 1 failed. Check recorded results.', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Global sync completed:/)).toHaveCount(0);
  expect(state.globalStatusCalls.at(-1)).toBe('global-run-one');
});
