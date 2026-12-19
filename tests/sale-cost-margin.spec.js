import { expect, test } from '@playwright/test';

const ALL = [
  'sale_cost_margin_view', 'sale_cost_margin_import', 'sale_cost_margin_export', 'sale_cost_margin_delete',
  'sale_cost_margin_manage_master_sku', 'po_df_cost_view', 'po_df_cost_import', 'po_df_cost_export',
  'po_df_cost_delete', 'po_df_cost_manage_vendor_codes', 'sale_cost_analytics_view',
];

const saleCostRow = {
  id: 'sc1', masterSkuId: 'm1', masterSku: 'SW.Mahek.Yellow.M', productName: 'Cotton Kurta Yellow M', brand: 'Mahek',
  category: 'Apparel', asinCode: 'B0GZW3HMCH', sellerName: 'Acme Retail', sellerSku: 'MK-YL-M', mrpPrice: 1999,
  channelPrice: 1299, purchaseMarginPct: 40, finalPurchaseCost: 525, saleMarginPct: 22.5, finalSaleCost: 945,
  createdAt: '2026-12-01T10:30:00.000Z', updatedAt: '2026-12-01T10:30:00.000Z',
};
const poRow = {
  id: 'p1', asinCode: 'B0GZW3HMCH', codeType: 'PO', vendorCode: 'TOTOX', vendorName: 'Totox PO', asinTitle: 'Cotton Kurta Yellow M',
  modelNumber: 'SW.Mahek.Yellow.M', externalId: '8901234567890', currentCost: 500, costPrice: 512.25, costCurrency: 'INR',
  currentCostCurrency: 'INR', proposedEffectiveDate: '2026-03-05T00:00:00.000Z', replenishmentStatus: 'Active', createdAt: '2026-12-01T10:30:00.000Z',
};
const dfRow = { ...poRow, id: 'p2', codeType: 'DF', vendorCode: 'KR8EV', vendorName: 'KR8 DF', costPrice: 560, currentCost: 550 };
const page1 = rows => ({ success: true, data: rows, pagination: { page: 1, limit: 50, total: rows.length, totalPages: 1 } });

async function setup(page, { permissions = ALL } = {}) {
  const state = { requests: [], vendorCodes: [{ id: 'v1', vendorCode: 'TOTOX', codeType: 'PO', vendorName: 'Totox PO', isActive: true, costRecords: 1, createdAt: '2026-11-01T09:00:00.000Z' }], sellerCodes: [{ id: 's1', name: 'Codes Seller', sellerId: 'SELLER-1', marketplace: 'amazon.in', poCode: 'SELPO, SELPO2', dfCode: 'SELDF', warehouseCode: 'WH1', isActive: true }], mappingData: { masterSku: { id: 'm1', masterSku: 'SW.Mahek.Yellow.M' }, mappings: [] }, pageErrors: [] };
  page.on('pageerror', error => state.pageErrors.push(error.message));
  await page.addInitScript(() => { localStorage.setItem('retailops_onboarding_complete', 'true'); });
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (path.endsWith('/auth/me')) {
      return json({ success: true, data: { Id: 'u1', firstName: 'Cost', lastName: 'Analyst', role: { name: 'brand_manager' }, permissions } });
    }
    if (!path.startsWith('/sale-cost-margin/')) return json({ success: true, data: [] });
    const api = path.replace('/sale-cost-margin', '');
    state.requests.push({ method, api, query: Object.fromEntries(url.searchParams), body: request.postData() });

    if (api === '/master-skus/brands') return json({ success: true, data: ['Mahek'] });
    if (api === '/master-skus/categories') return json({ success: true, data: ['Apparel'] });
    if (api === '/seller-codes') return json({ success: true, data: state.sellerCodes });
    if (api === '/sellers') return json({ success: true, data: state.sellerCodes });
    if (api === '/master-skus') return json(page1([{ id: 'm1', masterSku: 'SW.Mahek.Yellow.M', productName: 'Cotton Kurta Yellow M', brand: 'Mahek', category: 'Apparel', asinCount: 1, updatedAt: '2026-12-01T10:30:00.000Z' }]));
    if (api === '/master-skus/m1/mapping') return json({ success: true, data: state.mappingData });
    if (api === '/vendor-codes/by-type') return json({ success: true, data: { PO: [{ id: 'v1', vendorCode: 'TOTOX' }], DF: [{ id: 'v2', vendorCode: 'KR8EV' }] } });
    if (api === '/vendor-codes' && method === 'POST') {
      const created = { id: 'v9', isActive: true, costRecords: 0, createdAt: '2026-12-19T09:00:00.000Z', ...JSON.parse(request.postData()) };
      state.vendorCodes = [created, ...state.vendorCodes];
      return json({ success: true, data: created }, 201);
    }
    if (api === '/vendor-codes') return json(page1(state.vendorCodes));
    if (api === '/sale-cost/batches' || api === '/po-df-cost/batches') return json(page1([{ id: 'b0', fileName: 'earlier.xlsx', processedRows: 3, startedAt: '2026-11-30T08:00:00.000Z' }]));
    if (api === '/sale-cost') return json(page1([saleCostRow]));
    if (api === '/upload/sale-cost/preview') {
      return json({
        success: true, batchId: 'b1', fileName: 'sale-cost.xlsx', sheetName: 'Sheet1', headerRowNumber: 1, unmappedHeaders: ['Rack'],
        preview: {
          totalRows: 3, validRows: 2, invalidRows: 1, duplicateRows: 0, errorCount: 1, warningCount: 0, newMasterSkus: 1, existingMasterSkus: 1,
          errors: [{ row: 4, field: 'asinCode', message: 'ASIN B0NOTINCAT not found in catalog' }], warnings: [],
          sampleValidRows: [{ rowNumber: 2, masterSku: 'SW.Mahek.Yellow.M', asinCode: 'B0GZW3HMCH', productName: 'Cotton Kurta', mrpPrice: 1999, channelPrice: 1299, finalPurchaseCost: 525, finalSaleCost: 945, saleMarginPct: 22.5 }],
        },
      });
    }
    if (api === '/upload/sale-cost/confirm') return json({ success: true, batchId: 'b1', processed: 2, skipped: 1, masterSkusCreated: 1, masterSkusUpdated: 1, saleCostRecordsCreated: 1, saleCostRecordsUpdated: 1 });
    if (api.startsWith('/upload/batches/') && method === 'DELETE') return json({ success: true, cancelled: true });
    if (api === '/po-df-cost') return json(page1([poRow, dfRow]));
    if (api === '/po-df-cost/asin/B0GZW3HMCH') {
      return json({ success: true, data: { asinCode: 'B0GZW3HMCH', asinTitle: 'Cotton Kurta Yellow M', po: [poRow], df: [dfRow], hasBoth: true, poCost: 512.25, dfCost: 560, difference: 47.75, differencePct: 9.32 } });
    }
    if (api === '/analytics/margin-analysis') {
      const group = { recordCount: 1, avgMrp: 1999, avgAsp: 1299, avgFinalPurchaseCost: 525, avgFinalSaleCost: 945, avgPurchaseMarginPct: 40, avgSaleMarginPct: 22.5 };
      return json({ success: true, data: { summary: { totalRecords: 1, totalMasterSkus: 1, totalAsins: 1, ...group }, byBrand: [{ brand: 'Mahek', ...group }], byCategory: [{ category: 'Apparel', ...group }], marginDistribution: [{ marginBand: '20-30%', count: 1 }] } });
    }
    if (api === '/analytics/master-sku-profitability') return json({ success: true, data: [{ masterSkuId: 'm1', masterSku: 'SW.Mahek.Yellow.M', brand: 'Mahek', asinCount: 1, avgAsp: 1299, avgSaleMarginPct: 22.5, avgPoCost: 512.25, avgDfCost: 560 }] });
    if (api === '/analytics/po-df-comparison') return json({ success: true, data: [{ asinCode: 'B0GZW3HMCH', asinTitle: 'Cotton Kurta Yellow M', poVendorCode: 'TOTOX', poCost: 512.25, dfVendorCode: 'KR8EV', dfCost: 560, difference: 47.75, differencePct: 9.32, currency: 'INR', hasPo: true, hasDf: true }] });
    if (api === '/analytics/po-df') return json({ success: true, data: { summary: [{ codeType: 'DF', uniqueAsins: 1, avgCostPrice: 560 }, { codeType: 'PO', uniqueAsins: 1, avgCostPrice: 512.25 }], byVendor: [], byReplenishmentStatus: [], costDistribution: [] } });
    if (api === '/mapped/complete-view') return json(page1([{ masterSkuId: 'm1', saleCostId: 'sc1', masterSku: 'SW.Mahek.Yellow.M', asinCode: 'B0GZW3HMCH', channelPrice: 1299, poVendorCode: 'TOTOX', poCostPrice: 512.25, dfVendorCode: 'KR8EV', dfCostPrice: 560, dfMinusPo: 47.75 }]));
    return json({ success: false, message: `Unmocked ${method} ${api}` }, 404);
  });
  return state;
}

const sheetFile = { name: 'sale-cost.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('sheet') };

test('the bare module path opens the first permitted tab and hides the others', async ({ page }) => {
  const state = await setup(page, { permissions: ['po_df_cost_view'] });
  await page.goto('/sale-cost-margin');

  await expect(page).toHaveURL(/\/sale-cost-margin\/vendor-codes$/);
  await expect(page.getByRole('tab')).toHaveText(['Vendor Codes', 'PO/DF Cost']);
  await expect(page.getByRole('cell', { name: 'TOTOX', exact: true })).toBeVisible();
  await expect(page.getByText('Seller codes (from Sellers)')).toBeVisible();
  await expect(page.getByText('SELPO, SELPO2', { exact: true })).toBeVisible();
  // View-only: no write actions are offered.
  await expect(page.getByRole('button', { name: 'Add Vendor Code' })).toHaveCount(0);

  await page.getByRole('tab', { name: 'PO/DF Cost' }).click();
  await expect(page).toHaveURL(/\/sale-cost-margin\/po-df-cost$/);
  await expect(page.getByRole('button', { name: /Upload PO\/DF Cost Sheet/ })).toHaveCount(0);
  expect(state.pageErrors).toEqual([]);
});

test('sale cost grid shows current costs and the upload is validated before it is imported', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/sale-cost-margin/sale-cost');

  const row = page.getByRole('row', { name: /SW\.Mahek\.Yellow\.M/ });
  await expect(row).toContainText('B0GZW3HMCH');
  await expect(row).toContainText('₹1,299.00');
  await expect(row).toContainText('22.50%');
  await expect(row).toContainText('01/12/2026 10:30');

  await page.getByRole('button', { name: 'Upload Marketplace Cost Sheet' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload Marketplace Cost Sheet' });
  await expect(dialog.getByRole('button', { name: 'Validate file' })).toBeDisabled();
  await dialog.locator('input[type="file"]').setInputFiles(sheetFile);
  await dialog.getByRole('button', { name: 'Validate file' }).click();

  await expect(dialog).toContainText('Nothing has been saved yet');
  await expect(dialog).toContainText('ASIN B0NOTINCAT not found in catalog');
  await expect(dialog).toContainText('1 row(s) have errors and will be skipped');
  expect(state.requests.some(r => r.api === '/upload/sale-cost/confirm')).toBe(false);

  await dialog.getByRole('button', { name: 'Import 2 valid rows' }).click();
  await expect(dialog).toContainText('2 rows imported');
  const confirm = state.requests.find(r => r.api === '/upload/sale-cost/confirm');
  expect(JSON.parse(confirm.body)).toEqual({ batchId: 'b1', confirm: true });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  // A confirmed upload is not discarded when the dialog closes.
  expect(state.requests.some(r => r.method === 'DELETE')).toBe(false);
  expect(state.pageErrors).toEqual([]);
});

test('closing the dialog after validation discards the unconfirmed upload', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/sale-cost-margin/sale-cost');
  await page.getByRole('button', { name: 'Upload Marketplace Cost Sheet' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload Marketplace Cost Sheet' });
  await dialog.locator('input[type="file"]').setInputFiles(sheetFile);
  await dialog.getByRole('button', { name: 'Validate file' }).click();
  await expect(dialog.getByRole('button', { name: 'Import 2 valid rows' })).toBeVisible();

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => state.requests.filter(r => r.method === 'DELETE').map(r => r.api)).toEqual(['/upload/batches/b1']);
});

test('an empty Master SKU mapping response does not break the dialog', async ({ page }) => {
  const state = await setup(page);
  state.mappingData = null;
  await page.goto('/sale-cost-margin/master-sku');

  await page.getByRole('row', { name: /SW\.Mahek\.Yellow\.M/ }).getByRole('button').first().click();
  await expect(page.getByRole('dialog')).toContainText('No sale cost rows are linked to this Master SKU yet');
  expect(state.pageErrors).toEqual([]);
});

test('PO/DF grid lists the PO and the DF row of an ASIN and shows them side by side', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/sale-cost-margin/po-df-cost');

  await expect(page.getByRole('row', { name: /TOTOX/ })).toContainText('₹512.25');
  await expect(page.getByRole('row', { name: /KR8EV/ })).toContainText('05/03/2026');

  await page.getByRole('combobox').nth(0).click();
  await page.getByTitle('DF (Direct Fulfilment)').click();
  await expect.poll(() => state.requests.filter(r => r.api === '/po-df-cost').at(-1).query).toMatchObject({ codeType: 'DF', page: '1' });

  await page.getByRole('button', { name: 'B0GZW3HMCH' }).first().click();
  const dialog = page.getByRole('dialog', { name: /PO \/ DF cost — B0GZW3HMCH/ });
  await expect(dialog).toContainText('+₹47.75');
  await expect(dialog).toContainText('TOTOX — Totox PO');
  await expect(dialog).toContainText('KR8EV — KR8 DF');
  expect(state.pageErrors).toEqual([]);
});

test('a vendor code is registered with its PO/DF type', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/sale-cost-margin/vendor-codes');

  await page.getByRole('button', { name: 'Add Seller Code' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add seller code' });
  await dialog.getByRole('combobox', { name: '* Seller' }).click();
  await page.getByTitle('Codes Seller (SELLER-1)').click();
  await dialog.getByRole('combobox', { name: '* Seller code' }).click();
  await page.getByTitle('DF: SELDF').click();
  await dialog.getByRole('button', { name: 'Create' }).click();

  await expect(dialog).toBeHidden();
  const created = state.requests.find(r => r.api === '/vendor-codes' && r.method === 'POST');
  expect(JSON.parse(created.body)).toMatchObject({ vendorCode: 'SELDF', codeType: 'DF', vendorName: 'Codes Seller' });
  await expect(page.getByRole('row', { name: /SELDF/ })).toContainText('Codes Seller');
  expect(state.pageErrors).toEqual([]);
});

test('analytics shows margins, the PO vs DF comparison and the complete mapped view', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/sale-cost-margin/analytics');

  await expect(page.locator('.ant-statistic', { hasText: 'Avg sale margin' })).toContainText('22.50%');
  await expect(page.locator('.ant-statistic', { hasText: 'ASINs with both' })).toContainText('1');

  await page.getByRole('tab', { name: 'PO vs DF comparison' }).click();
  const comparison = page.getByRole('row', { name: /B0GZW3HMCH/ });
  await expect(comparison).toContainText('+₹47.75');
  await expect(comparison).toContainText('9.32%');

  await page.getByRole('tab', { name: 'Complete mapped view' }).click();
  const mapped = page.getByRole('row', { name: /SW\.Mahek\.Yellow\.M/ });
  await expect(mapped).toContainText('TOTOX');
  await expect(mapped).toContainText('KR8EV');
  expect(state.pageErrors).toEqual([]);
});
