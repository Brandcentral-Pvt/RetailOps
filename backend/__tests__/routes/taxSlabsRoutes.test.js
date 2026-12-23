'use strict';

const express = require('express');
const request = require('supertest');

let mockUser;
const mockTax = {
  listTaxSlabs: jest.fn(),
  getTaxSlabById: jest.fn(),
  createTaxSlab: jest.fn(),
  updateTaxSlab: jest.fn(),
  deleteTaxSlab: jest.fn(),
};

jest.mock('../../database/db', () => ({ sql: {}, getPool: async () => ({}), generateId: () => 'test-id' }));
jest.mock('../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../../middleware/auth', () => {
  const allowed = (user, names) => names.some(name => user.permissions.includes('*') || user.permissions.includes(name));
  return {
    authenticate: (req, res, next) => { if (!mockUser) return res.sendStatus(401); req.user = mockUser; req.userId = mockUser.Id; next(); },
    requirePermission: name => (req, res, next) => (allowed(req.user, [name]) ? next() : res.status(403).json({ success: false })),
    requireAnyPermission: names => (req, res, next) => (allowed(req.user, names) ? next() : res.status(403).json({ success: false })),
  };
});
jest.mock('../../services/taxSlabService', () => mockTax);
jest.mock('../../services/marginRuleService', () => ({}));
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
  mockUser = { Id: 'u1', permissions: ['*'] };
});

test('CRUD lifecycle and validation on /tax-slabs', async () => {
  mockTax.listTaxSlabs.mockResolvedValue({ data: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 0 } });
  const listRes = await request(app).get(`${api}/tax-slabs?isActive=true`);
  expect(listRes.status).toBe(200);
  expect(mockTax.listTaxSlabs.mock.calls[0][0]).toEqual({ isActive: true, page: 1 });

  expect((await request(app).post(`${api}/tax-slabs`).send({ fromPrice: 0, toPrice: 1000, taxPct: 120 })).status).toBe(400);
  expect((await request(app).post(`${api}/tax-slabs`).send({ fromPrice: -1, toPrice: 1000, taxPct: 5 })).status).toBe(400);

  mockTax.createTaxSlab.mockResolvedValue({ id: 't1', fromPrice: 0, toPrice: 1000, taxPct: 5, isActive: true });
  const createRes = await request(app).post(`${api}/tax-slabs`).send({ name: 'GST 5%', fromPrice: 0, toPrice: 1000, taxPct: 5 });
  expect(createRes.status).toBe(201);
  expect(createRes.body.data).toMatchObject({ id: 't1', taxPct: 5 });
  expect(mockTax.createTaxSlab.mock.calls[0][1]).toBe('u1');

  mockTax.updateTaxSlab.mockResolvedValue({ id: 't1', fromPrice: 0, toPrice: 1000, taxPct: 12, isActive: true });
  const putRes = await request(app).put(`${api}/tax-slabs/t1`).send({ taxPct: 12 });
  expect(putRes.status).toBe(200);
  expect(putRes.body.data.taxPct).toBe(12);

  mockTax.deleteTaxSlab.mockResolvedValue({ success: true });
  const delRes = await request(app).delete(`${api}/tax-slabs/t1`);
  expect(delRes.status).toBe(200);
});

test('permission checks restrict mutations on /tax-slabs', async () => {
  mockUser = { Id: 'u2', permissions: ['sale_cost_margin_view'] };
  mockTax.listTaxSlabs.mockResolvedValue({ data: [], pagination: {} });
  expect((await request(app).get(`${api}/tax-slabs`)).status).toBe(200);
  expect((await request(app).post(`${api}/tax-slabs`).send({ fromPrice: 0, toPrice: 1000, taxPct: 5 })).status).toBe(403);
  expect((await request(app).put(`${api}/tax-slabs/t1`).send({ taxPct: 12 })).status).toBe(403);
  expect((await request(app).delete(`${api}/tax-slabs/t1`)).status).toBe(403);
});
