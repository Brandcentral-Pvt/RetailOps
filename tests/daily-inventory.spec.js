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
  const state = { sellers: [seller], searchRows: [], waitForOverview: null, revisions: published ? [snapshot] : [], replayedSnapshot: null, denied, actions: [], reads: [] };
  await page.addInitScript(() => { localStorage.setItem('retailops_onboarding_complete', 'true'); });
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const ok = data => route.fulfill({ json: { success: true, data } });
    if (url.pathname.endsWith('/auth/me')) return ok({ Id: 'inventory-worker', firstName: 'Inventory', lastName: 'Employee',
      role: { name: 'employee' }, permissions: ['inventoryreport_view'] });
    if (!url.pathname.startsWith('/api/inventory/daily/')) return ok([]);
    const action = url.pathname.split('/').at(-1);
    if (state.denied) return route.fulfill({ status: 403, json: { success: false, error: 'Seller access revoked.' } });
    if (request.method() === 'GET') {
      state.reads.push({ action, query: Object.fromEntries(url.searchParams) });
      const asOfDate = url.searchParams.get('date') || reportDate;
      const revision = url.searchParams.get('revision');
      const sellerId = url.searchParams.get('sellerId');
      const reports = state.revisions
        .filter(saved => saved.reportDate <= asOfDate && (!sellerId || saved.sellerId === sellerId))
        .sort((a,b) => b.reportDate.localeCompare(a.reportDate) || b.revision - a.revision);
      if (action === 'overview') {
        if (state.waitForOverview) await state.waitForOverview;
        const sellers = state.sellers.map(allowed => {
          const latest = reports.find(saved => saved.sellerId === allowed.id);
          return { ...allowed, reportDate: latest?.reportDate || null, revision: latest?.revision ?? null,
            ...(latest ? latest.summary || summary : {}) };
        });
        return ok({ asOfDate, sellers, canUpload });
      }
      if (action === 'items') {
        return ok({ asOfDate, page: Number(url.searchParams.get('page') || 1), pageSize: 25,
          total: state.searchRows.length, items: state.searchRows });
      }
      if (action === 'history') return ok({ history: state.revisions.filter(saved => saved.sellerId === sellerId) });
      if (action === 'latest') {
        const found = revision ? reports.find(saved => saved.revision === Number(revision) && saved.reportDate === asOfDate) : reports[0];
        return ok(found ? { snapshot: found, summary, rows: (found.rows || stock).map(row => ({ ...row, forecast })) }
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

function assignPortfolio(state) {
  const second={id:'seller-two',name:'Home collection'};
  const third={id:'seller-three',name:'Accessories'};
  const earlier={...snapshot,id:'daily-earlier',sellerId:second.id,reportDate:'2026-01-12',revision:2,
    summary:{brandUnits:0,vcUnits:2,differentPairs:1,conflictingSkus:0,brandZeroItems:1,vcZeroItems:0}};
  state.sellers=[seller,second,third];
  state.revisions=[snapshot,earlier];
  return {second,third,earlier};
}

test('assigned sellers open together with dated coverage and exact historical drilldown', async ({page}) => {
  const state=await setup(page);
  const {second,third,earlier}=assignPortfolio(state);
  await page.goto('/inventory');
  const reports=page.getByRole('region',{name:'Seller reports'});
  await expect(page.getByRole('heading',{name:'All assigned sellers'})).toBeVisible();
  await expect(page.getByText('2 of 3 sellers')).toBeVisible();
  const metrics=page.getByRole('region',{name:'Inventory overview'});
  await expect(metrics.getByText('Brand Central units',{exact:true}).locator('..').locator('dd')).toHaveText('5');
  await expect(metrics.getByText('VC available units',{exact:true}).locator('..').locator('dd')).toHaveText('6');
  const secondRow=reports.getByRole('row').filter({hasText:second.name});
  const missing=reports.getByRole('row').filter({hasText:third.name});
  await expect(secondRow.getByRole('cell').nth(3)).toHaveText('0');
  await expect(missing.getByRole('cell').nth(3)).toHaveText('N/A');
  await expect(reports.getByRole('button',{name:'On selected date'})).toContainText('1');
  await expect(reports.getByRole('button',{name:'No report'})).toContainText('1');
  await expect(page.getByRole('button',{name:'Upload daily reports'})).toHaveCount(0);
  expect(state.reads.every(read=>read.action==='overview')).toBe(true);

  await reports.getByRole('button',{name:'Earlier report'}).click();
  await expect(reports.getByRole('button',{name:'Open inventory for '+seller.name})).toHaveCount(0);
  await reports.getByRole('searchbox',{name:'Search sellers'}).fill('home');
  await secondRow.getByRole('button',{name:'Open inventory for '+second.name}).click();
  await expect(page.getByRole('heading',{name:'Saved revision'})).toBeVisible();
  await expect.poll(()=>state.reads.filter(read=>read.action==='latest').at(-1)?.query)
    .toEqual({sellerId:second.id,date:earlier.reportDate,revision:'2'});
  await page.getByRole('button',{name:'All assigned sellers'}).click();
  await expect(reports.getByRole('button',{name:'Earlier report'})).toHaveAttribute('aria-pressed','true');
  await expect(reports.getByRole('searchbox',{name:'Search sellers'})).toHaveValue('home');
  await reports.getByRole('searchbox',{name:'Search sellers'}).fill('');
  await reports.getByRole('button',{name:'No report'}).click();
  await missing.getByRole('button',{name:'Open inventory for '+third.name}).click();
  await expect(page.getByRole('button',{name:'Upload daily reports'})).toBeVisible();
  await expect.poll(()=>state.reads.filter(read=>read.action==='latest').at(-1)?.query)
    .toMatchObject({sellerId:third.id});
});

test('an ASIN or SKU search keeps matching sellers separate and opens the selected item’s report revision', async ({page}) => {
  const state=await setup(page);
  const {second,earlier}=assignPortfolio(state);
  const item={asin:'B000000001',sku:'SHARED-SKU',brandQuantity:1,vcQuantity:3,matchStatus:'QUANTITY_DIFF'};
  state.searchRows=[{...item,sellerId:seller.id,sellerName:seller.name,revision:1,reportDate},
    {...item,sellerId:second.id,sellerName:second.name,revision:2,reportDate:earlier.reportDate,brandQuantity:null,vcQuantity:0,matchStatus:'VC_ONLY'}];
  earlier.rows=[stock[1],{...item,sku:'SHARED-SKU',title:'Shared product',warehouses:[]}];
  await page.goto('/inventory');
  const lookup=page.getByRole('region',{name:'Find an ASIN or SKU'});
  const input=lookup.getByRole('searchbox',{name:'Search ASIN or SKU across sellers'});
  await input.fill('s');
  await lookup.getByRole('button',{name:'Search items'}).click();
  expect(state.reads.filter(read=>read.action==='items')).toHaveLength(0);
  await input.fill('SHARED-SKU');
  await lookup.getByRole('button',{name:'Search items'}).click();
  await expect(lookup.getByText('2 matching items')).toBeVisible();
  const secondRow=lookup.getByRole('row').filter({hasText:second.name});
  await expect(secondRow.getByRole('cell').nth(3)).toHaveText('Not reported');
  await expect(secondRow.getByRole('cell').nth(4)).toHaveText('0');
  expect(state.reads.find(read=>read.action==='items').query)
    .toEqual({search:'SHARED-SKU',date:reportDate,page:'1'});
  await secondRow.getByRole('button',{name:'Open inventory for '+second.name+' · SHARED-SKU'}).click();
  await expect(page.getByRole('heading',{name:'Saved revision'})).toBeVisible();
  await expect.poll(()=>state.reads.filter(read=>read.action==='latest').at(-1)?.query)
    .toEqual({sellerId:second.id,date:earlier.reportDate,revision:'2'});
  await expect(page.getByRole('searchbox',{name:'Search inventory'})).toHaveValue('SHARED-SKU');
  await expect(page.getByText('Shared product',{exact:true})).toBeVisible();
  await expect(page.getByText('Medium shirt',{exact:true})).toHaveCount(0);
});

test('changing the portfolio date clears old data while loading; revoked access clears the directory', async ({page}) => {
  const state=await setup(page);
  assignPortfolio(state);
  await page.goto('/inventory');
  await expect(page.getByText('2 of 3 sellers')).toBeVisible();
  let complete;
  state.waitForOverview=new Promise(resolve=>{complete=resolve;});
  try {
    await page.getByLabel('Overview as of (IST)').fill('2026-01-10');
    await expect.poll(()=>state.reads.filter(r=>r.action==='overview').at(-1)?.query.date).toBe('2026-01-10');
    await expect(page.getByText('2 of 3 sellers')).toHaveCount(0);
  } finally {
    complete();
  }
  await expect(page.getByText(/No seller has a published report on or before/)).toBeVisible();
  state.denied=true;
  await page.getByRole('button',{name:'Refresh overview'}).click();
  await expect(page.getByText('Seller access revoked.')).toBeVisible();
  await expect(page.getByRole('region',{name:'Seller reports'})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Find an ASIN or SKU'})).toHaveCount(0);
  await expect(page.getByText('Example apparel',{exact:true})).toHaveCount(0);
});

test('an employee with zero assigned sellers sees neither stock nor a publish action', async ({page}) => {
  const state=await setup(page);
  state.sellers=[];
  await page.goto('/inventory');
  await expect(page.getByText('No sellers are assigned to this account.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Upload daily reports'})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Seller reports'})).toHaveCount(0);
  expect(state.reads.every(r=>r.action==='overview')).toBe(true);
});
