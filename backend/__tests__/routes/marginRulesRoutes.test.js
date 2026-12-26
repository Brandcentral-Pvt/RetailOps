'use strict';

const express = require('express');
const request = require('supertest');
const XLSX = require('xlsx');

let mockUser;
const mockMargins = {
  listMarginRules: jest.fn(),
  getMarginRuleById: jest.fn(),
  saveMarginStage: jest.fn(),
  saveTpRule: jest.fn(),
  submitMarginRule: jest.fn(),
  deleteMarginRule: jest.fn(),
  generateMarginTemplate: jest.fn(),
  bulkImportMarginRules: jest.fn(),
};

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
jest.mock('../../services/marginRuleService', () => mockMargins);
jest.mock('../../services/taxSlabService', () => ({}));
jest.mock('../../services/saleCostImportService', () => ({ BATCH_TYPES: { SALE_COST: 'SALE_COST', PO_DF_COST: 'PO_DF_COST' } }));
jest.mock('../../services/saleCostMarginService', () => ({}));
jest.mock('../../services/poDfCostService', () => ({}));
jest.mock('../../services/masterSkuService', () => ({}));
jest.mock('../../services/vendorCodeService', () => ({}));

const app = express();
app.use(express.json());
app.use('/api/sale-cost-margin', require('../../routes/saleCostMarginRoutes'));
const api = '/api/sale-cost-margin';

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { Id: 'u1', role: { name: 'super_admin' }, permissions: ['*'] };
});

test('template download returns an Excel workbook and is not shadowed by /:id', async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Seller Name']]), 'Margins');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  mockMargins.generateMarginTemplate.mockResolvedValue(buf);

  const res = await request(app)
    .get(`${api}/margins/template`)
    .buffer(true)
    .parse((response, done) => {
      const chunks = [];
      response.on('data', c => chunks.push(c));
      response.on('end', () => done(null, Buffer.concat(chunks)));
    });

  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toMatch(/spreadsheetml/);
  expect(res.headers['content-disposition']).toMatch(/margin-rules-template\.xlsx/);
  expect(mockMargins.getMarginRuleById).not.toHaveBeenCalled();
});

test('saving purchase stage validates payload and returns 201 for new draft', async () => {
  const bad = await request(app).post(`${api}/margins/stage`).send({
    stage: 'PURCHASE',
    slabs: [{ fromPrice: 0, toPrice: 500, metricType: 'RUPEE', marginValue: 50 }],
  });
  expect(bad.status).toBe(400);

  mockMargins.saveMarginStage.mockResolvedValue({ id: 'm1', sellerId: 's1', status: 'DRAFT' });
  const ok = await request(app).post(`${api}/margins/stage`).send({
    sellerId: 's1',
    stage: 'PURCHASE',
    slabs: [{ fromPrice: 0, toPrice: 500, metricType: 'RUPEE', marginValue: 50 }],
  });
  expect(ok.status).toBe(201);
  expect(ok.body.data).toMatchObject({ id: 'm1', status: 'DRAFT' });
  expect(mockMargins.saveMarginStage.mock.calls[0][1]).toBe('u1');
});

test('final submit and permission checks work on /margins routes', async () => {
  mockMargins.getMarginRuleById.mockResolvedValue({ id: 'm1', sellerId: 's1' });
  mockMargins.submitMarginRule.mockResolvedValue({ id: 'm1', status: 'SUBMITTED' });
  const ok = await request(app).post(`${api}/margins/m1/submit`).send({
    saleSlabs: [{ fromPrice: 0, toPrice: 500, metricType: 'PERCENT', marginValue: 15 }],
  });
  expect(ok.status).toBe(200);
  expect(ok.body.data.status).toBe('SUBMITTED');

  mockUser = { Id: 'u2', permissions: ['sale_cost_margin_view'] };
  expect((await request(app).post(`${api}/margins/stage`).send({
    sellerId: 's1', stage: 'PURCHASE', slabs: [{ fromPrice: 0, toPrice: 100, metricType: 'RUPEE', marginValue: 10 }],
  })).status).toBe(403);
  expect((await request(app).delete(`${api}/margins/m1`)).status).toBe(403);
});

test('bulk import accepts multipart spreadsheet upload and requires margins_view + margins_import', async () => {
  mockMargins.bulkImportMarginRules.mockResolvedValue({ totalRows: 1, created: 1, updated: 0, skipped: 0, slabsSaved: 1, errors: [] });
  const csv = Buffer.from('Seller Name,Margin Stage,From Price,To Price,Metric,Value\nAcme,PURCHASE,0,500,RUPEE,50\n');

  mockUser = { Id: 'u-orphan', permissions: ['margins_import'] };
  expect((await request(app).get(`${api}/margins/template`)).status).toBe(403);
  expect((await request(app).post(`${api}/margins/bulk`).attach('file', csv, 'margins.csv')).status).toBe(403);

  mockUser = { Id: 'u-bm', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['margins_view', 'margins_import'] };
  expect((await request(app).post(`${api}/margins/bulk`).attach('file', csv, 'margins.csv')).status).toBe(403);

  mockUser = { Id: 'u-ok', role: { name: 'super_admin' }, permissions: ['margins_view', 'margins_import'] };
  const res = await request(app).post(`${api}/margins/bulk`).attach('file', csv, 'margins.csv');
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ success: true, created: 1, slabsSaved: 1 });
});

test('POST /margins/tp validates input, checks permissions, and is not shadowed by /:id', async () => {
  expect((await request(app).post(`${api}/margins/tp`).send({})).status).toBe(400);

  mockMargins.saveTpRule.mockResolvedValue({ id: 'tp1', sellerId: 's1', ruleType: 'TP', status: 'DRAFT' });
  const created = await request(app).post(`${api}/margins/tp`).send({ sellerId: 's1' });
  expect(created.status).toBe(201);
  expect(created.body.data).toMatchObject({ id: 'tp1', ruleType: 'TP', status: 'DRAFT' });
  expect(mockMargins.saveTpRule.mock.calls[0][1]).toBe('u1');

  mockMargins.getMarginRuleById.mockResolvedValue({ id: 'tp1', sellerId: 's1' });
  const updated = await request(app).post(`${api}/margins/tp`).send({ id: 'tp1' });
  expect(updated.status).toBe(200);

  mockUser = { Id: 'u2', permissions: ['margins_view'] };
  expect((await request(app).post(`${api}/margins/tp`).send({ sellerId: 's1' })).status).toBe(403);
  expect((await request(app).delete(`${api}/margins/m1`)).status).toBe(403);
  expect((await request(app).post(`${api}/margins/bulk`)).status).toBe(403);

  mockUser = { Id: 'u3', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['margins_manage'] };
  expect((await request(app).post(`${api}/margins/tp`).send({ sellerId: 's1' })).status).toBe(201);
  expect((await request(app).post(`${api}/margins/tp`).send({ sellerId: 's-other' })).status).toBe(403);
  expect((await request(app).delete(`${api}/margins/m1`)).status).toBe(403);
});
