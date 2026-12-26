'use strict';
// Exercise the real Sale Cost Margin routes, validation and controller; services are mocked.
const express = require('express');
const request = require('supertest');
const XLSX = require('xlsx');
const fs = require('fs');

let mockUser;
const mockImport = {
  BATCH_TYPES: { SALE_COST: 'SALE_COST', PO_DF_COST: 'PO_DF_COST' },
  previewSaleCostSheet: jest.fn(), previewPoDfCostSheet: jest.fn(), confirmSaleCostImport: jest.fn(),
  confirmPoDfCostImport: jest.fn(), listUploadBatches: jest.fn(), getUploadBatch: jest.fn(), cancelPreview: jest.fn(),
};
const mockSaleCost = {
  querySaleCostData: jest.fn(), exportSaleCostData: jest.fn(), updateSaleCost: jest.fn(), getSaleCostById: jest.fn(),
  getCompleteMappedView: jest.fn(), exportCompleteMappedView: jest.fn(),
  getMasterSkuMapping: jest.fn(), listSellerCodes: jest.fn(), listSellersWithCodes: jest.fn(),
};
const mockPoDf = { queryPoDfCostData: jest.fn(), exportPoDfCostData: jest.fn(), getPoDfForAsin: jest.fn(), getPoDfComparison: jest.fn(), getPoDfCostById: jest.fn() };
const mockMasterSku = { createMasterSku: jest.fn(), getMasterSkuById: jest.fn(), exportMasterSkus: jest.fn() };
const mockVendor = { listVendorCodes: jest.fn(), getVendorCodesByType: jest.fn(), getVendorCodeById: jest.fn(), bulkImportVendorCodes: jest.fn(), exportVendorCodes: jest.fn() };

jest.mock('../../database/db', () => ({ sql: {}, getPool: async () => ({}), generateId: () => 'test-id' }));
jest.mock('../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../../middleware/rateLimiter', () => ({
  TIERS: {},
  createLimiter: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/auth', () => {
  const allowed = (user, names) => names.some(name => user.permissions.includes('*') || user.permissions.includes(name));
  return {
    authenticate: (req, res, next) => { if (!mockUser) return res.sendStatus(401); req.user = mockUser; req.userId = mockUser.Id; next(); },
    requirePermission: name => (req, res, next) => (allowed(req.user, [name]) ? next() : res.status(403).json({ success: false })),
    requireAnyPermission: names => (req, res, next) => (allowed(req.user, names) ? next() : res.status(403).json({ success: false })),
  };
});
jest.mock('../../services/saleCostImportService', () => mockImport);
jest.mock('../../services/saleCostMarginService', () => mockSaleCost);
jest.mock('../../services/poDfCostService', () => mockPoDf);
jest.mock('../../services/masterSkuService', () => mockMasterSku);
jest.mock('../../services/vendorCodeService', () => mockVendor);
jest.mock('../../services/taxSlabService', () => ({}));
jest.mock('../../services/marginRuleService', () => ({}));

const { conflict } = require('../../services/saleCostErrors');
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/api/sale-cost-margin', require('../../routes/saleCostMarginRoutes'));
const api = '/api/sale-cost-margin';
const sheet = Buffer.from('Master SKU,Item Name\nA,B\n');

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { Id: 'u1', role: { name: 'super_admin' }, permissions: ['*'] };
});

test('requires authentication and the route permission', async () => {
  mockUser = null;
  expect((await request(app).get(`${api}/sale-cost`)).status).toBe(401);

  mockUser = { Id: 'u1', permissions: ['sale_cost_margin_view'] };
  mockSaleCost.querySaleCostData.mockResolvedValue({ data: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 0 } });
  expect((await request(app).get(`${api}/sale-cost`)).status).toBe(200);
  expect((await request(app).get(`${api}/po-df-cost/asin/B000000001`)).status).toBe(403);
  expect((await request(app).post(`${api}/upload/sale-cost/preview`).attach('file', sheet, 'a.csv')).status).toBe(403);
  expect((await request(app).post(`${api}/sale-cost/export`).send({})).status).toBe(403);
  expect(mockImport.previewSaleCostSheet).not.toHaveBeenCalled();
});

test('list filters are validated, typed and passed to the service', async () => {
  mockSaleCost.querySaleCostData.mockResolvedValue({ data: [{ id: 'r1' }], pagination: { page: 2, limit: 25, total: 26, totalPages: 2 } });
  const res = await request(app).get(`${api}/sale-cost?page=2&limit=25&sortOrder=ASC&brand=&latestOnly=false&unknown=x`);

  expect(res.status).toBe(200);
  expect(res.body).toEqual({ success: true, data: [{ id: 'r1' }], pagination: { page: 2, limit: 25, total: 26, totalPages: 2 } });
  expect(mockSaleCost.querySaleCostData.mock.calls[0][0]).toEqual({ page: 2, limit: 25, sortOrder: 'asc', latestOnly: false });

  const bad = await request(app).get(`${api}/sale-cost?limit=100000&dateFrom=yesterday`);
  expect(bad.status).toBe(400);
  expect(bad.body.code).toBe('validation_failed');
  expect(bad.body.details.map(d => d.field).sort()).toEqual(['dateFrom', 'limit']);
});

test('static routes are not captured by /:id', async () => {
  mockImport.listUploadBatches.mockResolvedValue({ data: [], pagination: {} });
  mockVendor.getVendorCodesByType.mockResolvedValue({ PO: [], DF: [] });

  expect((await request(app).get(`${api}/sale-cost/batches`)).status).toBe(200);
  expect(mockImport.listUploadBatches.mock.calls[0][0]).toMatchObject({ batchType: 'SALE_COST' });
  expect((await request(app).get(`${api}/po-df-cost/batches`)).status).toBe(200);
  expect(mockImport.listUploadBatches.mock.calls[1][0]).toMatchObject({ batchType: 'PO_DF_COST' });
  expect((await request(app).get(`${api}/vendor-codes/by-type`)).status).toBe(200);
  expect(mockSaleCost.getSaleCostById).not.toHaveBeenCalled();
  expect(mockVendor.getVendorCodeById).not.toHaveBeenCalled();

  mockMasterSku.exportMasterSkus.mockResolvedValue([]);
  mockVendor.exportVendorCodes.mockResolvedValue([]);
  expect((await request(app).get(`${api}/master-skus/export?brand=Acme`)).status).toBe(200);
  expect((await request(app).get(`${api}/vendor-codes/export?codeType=PO`)).status).toBe(200);
  expect(mockMasterSku.exportMasterSkus).toHaveBeenCalledWith({ brand: 'Acme' }, expect.anything(), { isGlobal: true, userId: 'u1', sellerIds: [] });
  expect(mockVendor.exportVendorCodes).toHaveBeenCalledWith({ codeType: 'PO' }, expect.anything(), { isGlobal: true, userId: 'u1', sellerIds: [] });
  expect(mockMasterSku.getMasterSkuById).not.toHaveBeenCalled();
  expect(mockVendor.getVendorCodeById).not.toHaveBeenCalled();
});

test('preview receives the uploaded file, its original name and the uploader; the temp file is removed', async () => {
  let seen;
  mockImport.previewSaleCostSheet.mockImplementation(async info => {
    seen = { ...info, existed: fs.existsSync(info.filePath) };
    return { batchId: 'b1', preview: { totalRows: 1, validRows: 1, invalidRows: 0 } };
  });
  const res = await request(app).post(`${api}/upload/sale-cost/preview`).attach('file', sheet, 'Sale Cost June.csv');

  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ success: true, batchId: 'b1', preview: { validRows: 1 } });
  expect(seen).toMatchObject({ fileName: 'Sale Cost June.csv', userId: 'u1', existed: true });
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(fs.existsSync(seen.filePath)).toBe(false);
});

test('uploads reject a missing file and unsupported file types', async () => {
  expect((await request(app).post(`${api}/upload/sale-cost/preview`)).body.code).toBe('file_required');
  const res = await request(app).post(`${api}/upload/po-df-cost/preview`).attach('file', Buffer.from('x'), 'notes.pdf');
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/Excel/);
  expect(mockImport.previewPoDfCostSheet).not.toHaveBeenCalled();
});

test('PO/DF preview takes PO, DF or AUTO (default) as the code type', async () => {
  mockImport.previewPoDfCostSheet.mockResolvedValue({ batchId: 'b2', preview: {} });
  await request(app).post(`${api}/upload/po-df-cost/preview`).field('codeType', 'df').attach('file', sheet, 'cost.xlsx');
  await request(app).post(`${api}/upload/po-df-cost/preview`).attach('file', sheet, 'cost.xlsx');

  expect(mockImport.previewPoDfCostSheet.mock.calls.map(call => call[0].codeType)).toEqual(['DF', 'AUTO']);
  const bad = await request(app).post(`${api}/upload/po-df-cost/preview`).field('codeType', 'XX').attach('file', sheet, 'cost.xlsx');
  expect(bad.status).toBe(400);
});

test('confirm needs an explicit confirmation and reports service conflicts with their status', async () => {
  expect((await request(app).post(`${api}/upload/sale-cost/confirm`).send({ batchId: 'b1' })).status).toBe(400);
  expect((await request(app).post(`${api}/upload/sale-cost/confirm`).send({ batchId: 'b1', confirm: false })).status).toBe(400);
  expect(mockImport.confirmSaleCostImport).not.toHaveBeenCalled();

  mockImport.confirmSaleCostImport.mockResolvedValue({ batchId: 'b1', processed: 420, skipped: 23, masterSkusCreated: 15 });
  const ok = await request(app).post(`${api}/upload/sale-cost/confirm`).send({ batchId: 'b1', confirm: true });
  expect(ok.body).toEqual({ success: true, batchId: 'b1', processed: 420, skipped: 23, masterSkusCreated: 15 });
  expect(mockImport.confirmSaleCostImport.mock.calls[0][0]).toEqual({ batchId: 'b1', userId: 'u1' });

  mockImport.confirmPoDfCostImport.mockRejectedValue(conflict('This upload is already completed', 'batch_not_in_preview'));
  const again = await request(app).post(`${api}/upload/po-df-cost/confirm`).send({ batchId: 'b2', confirm: true });
  expect(again.status).toBe(409);
  expect(again.body).toEqual({ success: false, code: 'batch_not_in_preview', message: 'This upload is already completed' });
});

test('unexpected errors do not leak internal messages', async () => {
  mockSaleCost.getCompleteMappedView.mockRejectedValue(new Error("Invalid column name 'p.AsinCode'"));
  const res = await request(app).get(`${api}/mapped/complete-view`);

  expect(res.status).toBe(500);
  expect(res.body.code).toBe('internal_error');
  expect(JSON.stringify(res.body)).not.toMatch(/AsinCode/);
});

test('export returns an Excel workbook built from the filtered rows', async () => {
  mockSaleCost.exportSaleCostData.mockResolvedValue([{ 'Master SKU': 'A-1', 'MRP Price': 1999 }]);
  const res = await request(app).post(`${api}/sale-cost/export`).send({ brand: 'Mahek', nonsense: 1 })
    .buffer(true).parse((response, done) => { const chunks = []; response.on('data', c => chunks.push(c)); response.on('end', () => done(null, Buffer.concat(chunks))); });

  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toMatch(/spreadsheetml/);
  expect(res.headers['content-disposition']).toMatch(/sale-cost-data-\d{4}-\d{2}-\d{2}\.xlsx/);
  expect(mockSaleCost.exportSaleCostData.mock.calls[0][0]).toEqual({ brand: 'Mahek' });
  const workbook = XLSX.read(res.body, { type: 'buffer' });
  expect(XLSX.utils.sheet_to_json(workbook.Sheets['Sale Cost'])).toEqual([{ 'Master SKU': 'A-1', 'MRP Price': 1999 }]);
});

test('write payloads are validated and normalised', async () => {
  mockMasterSku.createMasterSku.mockResolvedValue({ id: 'm1', masterSku: 'A-1' });
  expect((await request(app).post(`${api}/master-skus`).send({ productName: 'no code' })).status).toBe(400);
  const created = await request(app).post(`${api}/master-skus`).send({ masterSku: '  A-1 ', weight: '1.5', isAdmin: true });
  expect(created.status).toBe(201);
  expect(mockMasterSku.createMasterSku.mock.calls[0][0]).toEqual({ masterSku: 'A-1', weight: 1.5 });

  mockSaleCost.getSaleCostById.mockResolvedValue({ id: 'r1', asinCode: 'B000000001' });
  mockSaleCost.updateSaleCost.mockResolvedValue({ id: 'r1' });
  expect((await request(app).put(`${api}/sale-cost/r1`).send({})).status).toBe(400);
  expect((await request(app).put(`${api}/sale-cost/r1`).send({ mrpPrice: 'abc' })).status).toBe(400);
  expect((await request(app).put(`${api}/sale-cost/r1`).send({ mrpPrice: 10, masterSkuId: 'other' })).status).toBe(200);
  expect(mockSaleCost.updateSaleCost.mock.calls[0].slice(0, 2)).toEqual(['r1', { mrpPrice: 10 }]);
});

test('granular RBAC separates edit, import, export, delete, and mapped view export', async () => {
  mockUser = { Id: 'u2', permissions: ['sale_cost_margin_import'] };
  expect((await request(app).put(`${api}/sale-cost/r1`).send({ mrpPrice: 10 })).status).toBe(403);
  expect((await request(app).get(`${api}/sale-cost`)).status).toBe(403);

  mockUser = { Id: 'u3', role: { name: 'super_admin' }, permissions: ['sale_cost_margin_edit'] };
  mockSaleCost.getSaleCostById.mockResolvedValue({ id: 'r1', asinCode: 'B000000001' });
  mockSaleCost.updateSaleCost.mockResolvedValue({ id: 'r1' });
  expect((await request(app).put(`${api}/sale-cost/r1`).send({ mrpPrice: 10 })).status).toBe(200);

  mockUser = { Id: 'u4', permissions: ['mapped_view_view'] };
  mockSaleCost.getCompleteMappedView.mockResolvedValue({ data: [], pagination: {} });
  expect((await request(app).get(`${api}/mapped/complete-view`)).status).toBe(200);
  expect((await request(app).post(`${api}/mapped/complete-view/export`).send({})).status).toBe(403);

  mockUser = { Id: 'u5', permissions: ['mapped_view_export'] };
  expect((await request(app).post(`${api}/mapped/complete-view/export`).send({})).status).toBe(403);

  mockUser = { Id: 'u6', permissions: ['mapped_view_view', 'mapped_view_export'] };
  mockSaleCost.exportCompleteMappedView.mockResolvedValue([{ 'Master SKU': 'SKU-1', 'Calc Sale - PO (Ex-GST)': 0 }]);
  const exp = await request(app)
    .post(`${api}/mapped/complete-view/export`)
    .send({ brand: 'Acme', columns: ['masterSku', 'calcSaleBaseMinusPo'] })
    .buffer(true)
    .parse((response, done) => {
      const chunks = [];
      response.on('data', c => chunks.push(c));
      response.on('end', () => done(null, Buffer.concat(chunks)));
    });
  expect(exp.status).toBe(200);
  expect(exp.headers['content-type']).toMatch(/spreadsheetml/);
  expect(exp.headers['content-disposition']).toMatch(/complete-mapped-view-\d{4}-\d{2}-\d{2}\.xlsx/);
  expect(mockSaleCost.exportCompleteMappedView).toHaveBeenCalledWith(
    { brand: 'Acme', columns: ['masterSku', 'calcSaleBaseMinusPo'] },
    expect.anything(),
    { isGlobal: false, userId: 'u6', sellerIds: [] }
  );
  const wb = XLSX.read(exp.body, { type: 'buffer' });
  expect(XLSX.utils.sheet_to_json(wb.Sheets['Complete Mapped View'])).toEqual([
    { 'Master SKU': 'SKU-1', 'Calc Sale - PO (Ex-GST)': 0 },
  ]);
});

test('PO/DF lookups normalise the ASIN and split the comparison list', async () => {
  mockPoDf.getPoDfForAsin.mockResolvedValue({ asinCode: 'B000000001', po: [], df: [], hasBoth: false });
  mockPoDf.getPoDfComparison.mockResolvedValue([]);

  expect((await request(app).get(`${api}/po-df-cost/asin/b000000001`)).status).toBe(200);
  expect(mockPoDf.getPoDfForAsin.mock.calls[0][0]).toBe('B000000001');
  await request(app).get(`${api}/analytics/po-df-comparison?asinCodes=B1, B2,&onlyBoth=true`);
  expect(mockPoDf.getPoDfComparison.mock.calls[0][0]).toEqual({ asinCodes: ['B1', 'B2'], onlyBoth: true });
});

test('separate Master SKU bulk import route is removed', async () => {
  const res = await request(app).post(`${api}/master-skus/bulk`).attach('file', sheet, 'master.csv');
  expect(res.status).toBe(404);
});

test('brand manager 6-perm baseline accesses only cost sheet & PO/DF view/import/export', async () => {
  mockUser = {
    Id: 'bm1',
    permissions: [
      'sale_cost_margin_view', 'sale_cost_margin_import', 'sale_cost_margin_export',
      'po_df_cost_view', 'po_df_cost_import', 'po_df_cost_export',
    ],
  };
  mockSaleCost.querySaleCostData.mockResolvedValue({ data: [], pagination: {} });
  mockSaleCost.exportSaleCostData.mockResolvedValue([]);
  mockPoDf.queryPoDfCostData.mockResolvedValue({ data: [], pagination: {} });
  mockPoDf.exportPoDfCostData.mockResolvedValue([]);
  mockImport.previewSaleCostSheet.mockResolvedValue({ batchId: 'b1', preview: { validRows: 0 } });
  mockImport.previewPoDfCostSheet.mockResolvedValue({ batchId: 'b2', preview: { validRows: 0 } });

  expect((await request(app).get(`${api}/sale-cost`)).status).toBe(200);
  expect((await request(app).post(`${api}/upload/sale-cost/preview`).attach('file', sheet, 'sc.csv')).status).toBe(200);
  expect((await request(app).post(`${api}/sale-cost/export`).send({})).status).toBe(200);
  expect((await request(app).get(`${api}/po-df-cost`)).status).toBe(200);
  expect((await request(app).post(`${api}/upload/po-df-cost/preview`).attach('file', sheet, 'pd.csv')).status).toBe(200);
  expect((await request(app).post(`${api}/po-df-cost/export`).send({})).status).toBe(200);

  // Blocked from edit, delete, config, master SKUs, vendor codes, analytics, and mapped view
  expect((await request(app).put(`${api}/sale-cost/r1`).send({ mrpPrice: 10 })).status).toBe(403);
  expect((await request(app).delete(`${api}/sale-cost/r1`)).status).toBe(403);
  expect((await request(app).put(`${api}/po-df-cost/r1`).send({ costPrice: 10 })).status).toBe(403);
  expect((await request(app).delete(`${api}/po-df-cost/r1`)).status).toBe(403);
  expect((await request(app).get(`${api}/master-skus`)).status).toBe(403);
  expect((await request(app).get(`${api}/vendor-codes`)).status).toBe(403);
  expect((await request(app).get(`${api}/margins`)).status).toBe(403);
  expect((await request(app).get(`${api}/tax-slabs`)).status).toBe(403);
  expect((await request(app).get(`${api}/analytics/margin-analysis`)).status).toBe(403);
  expect((await request(app).get(`${api}/mapped/complete-view`)).status).toBe(403);
  expect((await request(app).post(`${api}/mapped/complete-view/export`).send({})).status).toBe(403);
});

test('upload batch list/read/cancel enforce domain permissions', async () => {
  mockUser = { Id: 'u-po', permissions: ['po_df_cost_import'] };
  mockImport.listUploadBatches.mockResolvedValue({ data: [], pagination: {} });
  expect((await request(app).get(`${api}/upload/batches`)).status).toBe(200);
  expect(mockImport.listUploadBatches.mock.calls[0][0]).toMatchObject({ batchType: 'PO_DF_COST' });
  expect((await request(app).get(`${api}/upload/batches?batchType=SALE_COST`)).status).toBe(403);
  expect((await request(app).get(`${api}/po-df-cost/batches`)).status).toBe(200);
  expect((await request(app).get(`${api}/sale-cost/batches`)).status).toBe(403);

  mockImport.getUploadBatch.mockResolvedValue({ id: 'b-sale', batchType: 'SALE_COST', status: 'PREVIEW', uploadedBy: 'u-po' });
  expect((await request(app).get(`${api}/upload/batches/b-sale`)).status).toBe(403);
  expect((await request(app).delete(`${api}/upload/batches/b-sale`)).status).toBe(403);
  expect(mockImport.cancelPreview).not.toHaveBeenCalled();

  mockImport.getUploadBatch.mockResolvedValue({ id: 'b-po-other', batchType: 'PO_DF_COST', status: 'PREVIEW', uploadedBy: 'someone-else' });
  expect((await request(app).get(`${api}/upload/batches/b-po-other`)).status).toBe(403);
  expect((await request(app).delete(`${api}/upload/batches/b-po-other`)).status).toBe(403);

  mockImport.getUploadBatch.mockResolvedValue({ id: 'b-po', batchType: 'PO_DF_COST', status: 'PREVIEW', uploadedBy: 'u-po' });
  mockImport.cancelPreview.mockResolvedValue({ cancelled: true });
  expect((await request(app).get(`${api}/upload/batches/b-po`)).status).toBe(200);
  expect((await request(app).delete(`${api}/upload/batches/b-po`)).status).toBe(200);
  expect(mockImport.cancelPreview).toHaveBeenCalledWith('b-po', 'u-po', expect.anything());
});

test('seller scoping restricts non-global users and grants full scope to super_admin/operational_manager/supervisor', async () => {
  const { resolveSaleCostScope } = require('../../services/saleCostScope');
  expect(resolveSaleCostScope({ Id: 'a', role: { name: 'super_admin' } }).isGlobal).toBe(true);
  expect(resolveSaleCostScope({ Id: 'b', role: { name: 'operational_manager' } }).isGlobal).toBe(true);
  expect(resolveSaleCostScope({ Id: 'c', role: { name: 'supervisor' } }).isGlobal).toBe(true);
  expect(resolveSaleCostScope({ Id: 'd', role: { name: 'brand_manager' }, assignedSellers: ['s1'] })).toEqual({
    isGlobal: false,
    userId: 'd',
    sellerIds: ['s1'],
  });

  mockUser = { Id: 'bm-scoped', role: { name: 'brand_manager' }, assignedSellers: ['s1', 's2'], permissions: ['sale_cost_margin_view', 'sale_cost_margin_export', 'po_df_cost_view'] };
  mockSaleCost.querySaleCostData.mockResolvedValue({ data: [], pagination: {} });
  mockSaleCost.exportSaleCostData.mockResolvedValue([]);
  mockPoDf.queryPoDfCostData.mockResolvedValue({ data: [], pagination: {} });

  expect((await request(app).get(`${api}/sale-cost`)).status).toBe(200);
  expect(mockSaleCost.querySaleCostData.mock.calls[0][2]).toEqual({ isGlobal: false, userId: 'bm-scoped', sellerIds: ['s1', 's2'] });
  expect((await request(app).post(`${api}/sale-cost/export`).send({})).status).toBe(200);
  expect(mockSaleCost.exportSaleCostData.mock.calls[0][2]).toEqual({ isGlobal: false, userId: 'bm-scoped', sellerIds: ['s1', 's2'] });
  expect((await request(app).get(`${api}/po-df-cost`)).status).toBe(200);
  expect(mockPoDf.queryPoDfCostData.mock.calls[0][2]).toEqual({ isGlobal: false, userId: 'bm-scoped', sellerIds: ['s1', 's2'] });
});

test('master-sku mapping and seller lookups strip unauthorized cross-domain fields', async () => {
  mockMasterSku.getMasterSkuById.mockResolvedValue({ id: 'm1', masterSku: 'SKU-1' });
  mockSaleCost.getMasterSkuMapping.mockResolvedValue([{
    saleCostId: 'sc1', asinCode: 'B000000001', sellerName: 'Acme', sellerSku: 'S1',
    mrpPrice: 999, channelPrice: 799, finalPurchaseCost: 400, finalSaleCost: 500, saleMarginPct: 20,
    poVendorCode: 'PO1', poCostPrice: 350, dfVendorCode: 'DF1', dfCostPrice: 380, uploadedAt: '2026-01-01', asinTitle: 'Prod',
  }]);

  mockUser = { Id: 'u-ms', role: { name: 'super_admin' }, permissions: ['master_sku_view'] };
  const msOnly = await request(app).get(`${api}/master-skus/m1/mapping`);
  expect(msOnly.status).toBe(200);
  expect(msOnly.body.data.mappings[0]).not.toHaveProperty('channelPrice');
  expect(msOnly.body.data.mappings[0]).not.toHaveProperty('finalPurchaseCost');
  expect(msOnly.body.data.mappings[0]).not.toHaveProperty('poCostPrice');
  expect(msOnly.body.data.mappings[0]).not.toHaveProperty('dfCostPrice');

  mockUser = { Id: 'u-ms-sc', role: { name: 'super_admin' }, permissions: ['master_sku_view', 'sale_cost_margin_view'] };
  const msSale = await request(app).get(`${api}/master-skus/m1/mapping`);
  expect(msSale.body.data.mappings[0]).toHaveProperty('finalSaleCost', 500);
  expect(msSale.body.data.mappings[0]).not.toHaveProperty('poCostPrice');

  mockSaleCost.listSellersWithCodes.mockResolvedValue([{
    id: 's1', name: 'Acme', sellerId: 'A1', marketplace: 'Amazon.in', isActive: true,
    poCode: 'PO1', dfCode: 'DF1', warehouseCode: 'WH1',
  }]);
  mockUser = { Id: 'u-margins', role: { name: 'super_admin' }, permissions: ['margins_view'] };
  expect((await request(app).get(`${api}/seller-codes`)).status).toBe(403);
  const sellersRes = await request(app).get(`${api}/sellers`);
  expect(sellersRes.status).toBe(200);
  expect(sellersRes.body.data[0]).toEqual({ id: 's1', name: 'Acme', sellerId: 'A1', marketplace: 'Amazon.in', isActive: true });
});
