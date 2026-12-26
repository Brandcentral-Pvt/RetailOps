'use strict';

const express = require('express');
const request = require('supertest');

let mockUser;
const mockQuery = jest.fn();
const mockInputs = [];
const mockTriggerPipeline = jest.fn().mockResolvedValue();

const mockPool = {
  request() {
    const entry = { inputs: [] };
    mockInputs.push(entry);
    const req = {
      input(name, _type, val) {
        entry.inputs.push({ name, val });
        return req;
      },
      query: (...args) => mockQuery(...args),
    };
    return req;
  },
};

jest.mock('../../database/db', () => ({
  sql: {
    VarChar: 'VarChar',
    NVarChar: 'NVarChar',
    Int: 'Int',
    Bit: 'Bit',
    Decimal: () => 'Decimal',
    DateTime: 'DateTime',
    DateTime2: 'DateTime2',
    MAX: -1,
    Transaction: jest.fn(),
  },
  getPool: async () => mockPool,
  generateId: () => 'gen-auto-id',
}));
jest.mock('../../middleware/rateLimiter', () => ({
  createLimiter: () => (_req, _res, next) => next(),
}));
jest.mock('../../services/schedulerService', () => ({
  runEnterprisePipeline: mockTriggerPipeline,
}));
jest.mock('../../services/nimService', () => ({
  isConfigured: () => false,
  chat: jest.fn(),
  cleanJSON: jest.fn(),
}));
jest.mock('../../services/creatorsApiCredentials', () => ({
  credentials: [],
  getStats: () => ([{
    id: 'primary',
    configured: true,
    successCount: 5,
    failCount: 0,
    consecutiveErrors: 0,
    healthy: true,
  }]),
}));
jest.mock('../../services/WebhookService', () => ({ fire: jest.fn() }));
jest.mock('../../controllers/notificationController', () => ({ createNotification: jest.fn() }));
jest.mock('../../services/SystemLogService', () => ({ log: jest.fn().mockResolvedValue({}) }));
jest.mock('../../utils/logger', () => ({
  error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn(),
  service: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../../middleware/auth', () => {
  const allowed = (user, names) => names.some(name => (user.permissions || []).includes('*') || (user.permissions || []).includes(name));
  const authenticate = (req, res, next) => {
    if (!mockUser) return res.sendStatus(401);
    req.user = mockUser;
    req.userId = mockUser.Id;
    next();
  };
  return {
    authenticate,
    auth: authenticate,
    requirePermission: name => (req, res, next) => (allowed(req.user, [name]) ? next() : res.status(403).json({ success: false })),
    requireAnyPermission: names => (req, res, next) => (allowed(req.user, names) ? next() : res.status(403).json({ success: false })),
  };
});

const app = express();
app.use(express.json());
app.use('/api/live-data', require('../../routes/catalog/liveDataRoutes'));
app.use('/api/live-sync-tracker', require('../../routes/catalog/liveSyncTrackerRoutes'));
app.use('/api/scheduled-runs', require('../../routes/scheduledRunRoutes'));
app.use('/api', require('../../routes/alertsRoutes'));
app.use('/api/ai', require('../../routes/aiRoutes'));

beforeEach(() => {
  jest.clearAllMocks();
  mockInputs.length = 0;
  mockUser = { Id: 'u1', FirstName: 'Ada', LastName: 'Lovelace', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: [] };
  mockQuery.mockResolvedValue({ recordset: [], rowsAffected: [1] });
});

describe('Live Data V3, path traversal & creds-stats lockdown', () => {
  test('/v3/* requires authentication and scraping RBAC', async () => {
    mockUser = null;
    expect((await request(app).get('/api/live-data/v3/metrics')).status).toBe(401);
    expect((await request(app).post('/api/live-data/v3/fetch').send({})).status).toBe(401);

    mockUser = { Id: 'u1', permissions: [] };
    expect((await request(app).get('/api/live-data/v3/metrics')).status).toBe(403);
    expect((await request(app).post('/api/live-data/v3/fetch').send({})).status).toBe(403);
  });

  test('jobId traversal payloads return 404 before touching filesystem or Redis', async () => {
    mockUser = { Id: 'u1', permissions: ['scraping_view', 'scraping_manage'] };
    expect((await request(app).get('/api/live-data/v3/progress/v3job_..%2F..%2F.env')).status).toBe(404);
    expect((await request(app).get('/api/live-data/v2/results/..%2F..%2Fsecret')).status).toBe(404);
    expect((await request(app).post('/api/live-data/v2/cancel/job_bad!')).status).toBe(404);
  });

  test('/creds-stats requires apikeys_manage/settings_manage and omits clientId prefix', async () => {
    mockUser = { Id: 'u1', permissions: ['scraping_view'] };
    expect((await request(app).get('/api/live-data/creds-stats')).status).toBe(403);

    mockUser = { Id: 'admin1', permissions: ['apikeys_manage'] };
    const res = await request(app).get('/api/live-data/creds-stats');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.data[0].clientId).toBeUndefined();
    expect(res.body.data[0].configured).toBe(true);
  });
});

describe('Live Sync Tracker RBAC & seller scoping', () => {
  test('enforces scraping_view/scraping_manage and blocks unauthorized seller detail', async () => {
    mockUser = { Id: 'u1', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: [] };
    expect((await request(app).get('/api/live-sync-tracker/overview')).status).toBe(403);
    expect((await request(app).post('/api/live-sync-tracker/trigger').send({})).status).toBe(403);

    mockUser = { Id: 'u1', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['scraping_view'] };
    expect((await request(app).get('/api/live-sync-tracker/seller/s-other')).status).toBe(403);
  });
});

describe('Scheduled Runs RBAC, seller scoping & trigger validation', () => {
  test('enforces scraping_view on reads and global+scraping_manage on trigger', async () => {
    expect((await request(app).get('/api/scheduled-runs')).status).toBe(403);
    expect((await request(app).post('/api/scheduled-runs/trigger').send({ marketplace: 'amazon' })).status).toBe(403);

    mockUser = { Id: 'bm1', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['scraping_view', 'scraping_manage'] };
    expect((await request(app).get('/api/scheduled-runs/seller-logs/s-other')).status).toBe(403);
    expect((await request(app).post('/api/scheduled-runs/trigger').send({ marketplace: 'amazon' })).status).toBe(403);

    mockUser = { Id: 'adm1', role: { name: 'admin' }, assignedSellers: [], permissions: ['scraping_view', 'scraping_manage'] };
    expect((await request(app).post('/api/scheduled-runs/trigger').send({ marketplace: 'invalid' })).status).toBe(400);
    expect((await request(app).post('/api/scheduled-runs/trigger').send({ marketplace: ['amazon'] })).status).toBe(400);
    const okRes = await request(app).post('/api/scheduled-runs/trigger').send({ marketplace: 'ajio' });
    expect(okRes.status).toBe(202);
    expect(mockTriggerPipeline).toHaveBeenCalledWith('ajio');
  });

  test('getScheduledRuns scopes totals to assigned sellers for non-global users', async () => {
    mockUser = { Id: 'bm1', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['scraping_view'] };
    mockQuery.mockResolvedValueOnce({
      recordset: [{
        Id: 'run1',
        Status: 'COMPLETED',
        Details: JSON.stringify([
          { sellerId: 's1', count: 10, asinsCount: 12 },
          { sellerId: 's2', count: 99, asinsCount: 100 },
        ]),
      }],
    });
    const res = await request(app).get('/api/scheduled-runs');
    expect(res.status).toBe(200);
    expect(res.body.data[0].totalInserted).toBe(10);
    expect(res.body.data[0].totalExpected).toBe(12);
  });
});

describe('Alert Rules IDOR, route shadowing & audit spoofing', () => {
  test('PATCH /api/alerts/acknowledge-all is NOT shadowed by /:id and ignores client acknowledgedBy', async () => {
    mockUser = { Id: 'bm1', FirstName: 'Ada', LastName: 'Lovelace', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['dashboard_view'] };
    mockQuery.mockResolvedValueOnce({ rowsAffected: [2] });
    const allRes = await request(app).patch('/api/alerts/acknowledge-all').send({ acknowledgedBy: 'Evil Spoofer' });
    expect(allRes.status).toBe(200);
    expect(allRes.body.count).toBe(2);
    expect(mockInputs[0].inputs.find(i => i.name === 'ackBy')?.val).toBe('Ada Lovelace');

    mockQuery
      .mockResolvedValueOnce({ recordset: [{ SellerId: 's1' }] })
      .mockResolvedValueOnce({ rowsAffected: [1] });
    const oneRes = await request(app).patch('/api/alerts/alert-1').send({ acknowledgedBy: 'Evil Spoofer' });
    expect(oneRes.status).toBe(200);
    expect(mockInputs[2].inputs.find(i => i.name === 'ackBy')?.val).toBe('Ada Lovelace');
  });

  test('Alert rule CRUD blocks cross-seller create/update/delete for non-global users', async () => {
    mockUser = { Id: 'bm1', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['rules_view', 'rules_manage'] };

    expect((await request(app).post('/api/alert-rules').send({ name: 'R', type: 'PRICE', sellerId: 's-other' })).status).toBe(403);
    expect((await request(app).post('/api/alert-rules').send({ name: 'R', type: 'PRICE', sellerId: null })).status).toBe(403);

    mockQuery.mockResolvedValueOnce({ recordset: [{ Id: 'ar-other', SellerId: 's-other' }] });
    expect((await request(app).put('/api/alert-rules/ar-other').send({ name: 'Hack' })).status).toBe(403);

    mockQuery.mockResolvedValueOnce({ recordset: [{ Id: 'ar-other', SellerId: 's-other' }] });
    expect((await request(app).delete('/api/alert-rules/ar-other')).status).toBe(403);
  });

  test('getAlertRules handles malformed JSON without 500 and omits dead NOT LIKE clause', async () => {
    mockUser = { Id: 'bm1', role: { name: 'brand_manager' }, assignedSellers: ['s1'], permissions: ['rules_view'] };
    mockQuery.mockResolvedValueOnce({
      recordset: [{ Id: 'ar1', Condition: '{broken', Actions: '{bad' }],
    });
    const res = await request(app).get('/api/alert-rules');
    expect(res.status).toBe(200);
    expect(res.body.data[0].condition).toEqual({});
    expect(res.body.data[0].actions).toEqual([]);
    expect(mockQuery.mock.calls[0][0]).not.toMatch(/NOT LIKE '%'/);
  });
});

describe('AI Rules payload size cap', () => {
  test('explainRules rejects oversized rules payload over 16 KB', async () => {
    mockUser = { Id: 'u1', permissions: ['rules_view'] };
    const big = [{ name: 'x'.repeat(20000) }];
    const res = await request(app).post('/api/ai/rules/explain').send({ rules: big });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/too large/i);
  });
});
