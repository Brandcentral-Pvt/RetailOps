'use strict';

// Earlier-phase tests exercise their own authorization/transaction contract.
// R15 mode and epoch behavior is exercised separately against its real service.
jest.mock('../../services/legacyTaskAdmission', () => {
  const state={mode:'COMPATIBLE',epoch:0,installed:false};
  return {...jest.requireActual('../../services/legacyTaskAdmission'),
    current:jest.fn(async()=>state),assertAllowed:jest.fn(async()=>state),
    assertWrite:jest.fn(async()=>state),assertDelivery:jest.fn(async()=>state)};
});
const express = require('express');
const request = require('supertest');
let mockActor;
let mockControllerCalls;
let mockCacheCalls;
let mockRevision;
let mockEvidenceError;
const mockOversight = {
  status: jest.fn(async () => ({ enabled: true, decisionsEnabled: false })),
  list: jest.fn(async () => ({ tasks: [], pagination: { total: 0 }, decisionsEnabled: false })),
  detail: jest.fn(async () => ({ task: { id: 'task' }, decisionsEnabled: false })),
  submissionItems: jest.fn(async () => ({ applicable: true, submissionId: 'submitted', items: [], pagination: { total: 0 } })),
  downloadEvidence: jest.fn(async () => {
    if (mockEvidenceError) throw mockEvidenceError;
    return { name: 'proof.pdf', bytes: Buffer.from('%PDF-1.4\nprivate fixture') };
  }),
};
jest.mock('../../database/db', () => ({
  sql: require('../../testUtils/fakePool').FAKE_SQL,
  getPool: async () => { throw new Error('Route contracts must not connect to a database'); },
}));
jest.mock('../../services/pems/replacementOversightService', () => mockOversight);
jest.mock('../../middleware/auth', () => ({
  auth: (req, res, next) => {
    if (!mockActor) return res.status(401).json({ success: false });
    req.user = mockActor; next();
  },
  requirePermission: name => (req, res, next) => {
    if (!req.user?.permissions?.some(p => p === '*' || p === name)) return res.status(403).json({ success: false });
    next();
  },
  requireAnyPermission: names => (req, res, next) => {
    if (!req.user?.permissions?.some(p => p === '*' || names.includes(p))) return res.status(403).json({ success: false });
    next();
  },
}));
jest.mock('../../middleware/pemsAccess', () => new Proxy({}, { get: () => (req, res, next) => next() }));
jest.mock('../../middleware/cache', () => ({
  cacheRoute: () => (req, res, next) => { mockCacheCalls++; next(); },
  invalidateCache: () => (req, res, next) => next(),
}));
jest.mock('../../controllers/pems/pemsController', () => new Proxy({}, { get: (target, name) => (req, res) => {
  mockControllerCalls.push(name); res.json({ success: true, revision: mockRevision });
} }));
jest.mock('../../controllers/pems/dashboardController', () => new Proxy({}, { get: () => (req, res) => res.json({ success: true }) }));
const router = require('../../routes/pems/pemsRoutes');
const app = express();
app.use(express.json());
app.use('/api/pems', router);

beforeEach(() => {
  mockActor = { Id: 'manager', permissions: ['tasks_view', 'tasks_manage', 'tasks_approve'] };
  mockControllerCalls = []; mockCacheCalls = 0; mockRevision = 1; mockEvidenceError = null;
  jest.clearAllMocks();
});

test.each(['/templates', '/templates/filters', '/templates/summary', '/templates/t1', '/templates/t1/detail'])(
  '%s uses fresh private responses after Studio publication', async path => {
    const first = await request(app).get('/api/pems' + path);
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('private, no-store');
    mockRevision = 2;
    const second = await request(app).get('/api/pems' + path);
    expect(second.body.revision).toBe(2);
    expect(mockCacheCalls).toBe(0);
  });

test('template read permissions are rechecked before returning library, summary or detail', async () => {
  await request(app).get('/api/pems/templates/t1');
  mockActor.permissions = ['tasks_view'];
  for (const path of ['/templates/summary', '/templates/t1', '/templates/t1/detail']) {
    const response = await request(app).get('/api/pems' + path);
    expect(response.status).toBe(403);
  }
  expect(mockControllerCalls).toEqual(['getTemplateById']);
  expect((await request(app).get('/api/pems/templates')).status).toBe(200);
  mockActor.permissions = [];
  expect((await request(app).get('/api/pems/templates')).status).toBe(403);
  expect((await request(app).get('/api/pems/templates/filters')).status).toBe(403);
});

test('review statistics require reviewer permission', async () => {
  mockActor.permissions = ['tasks_view'];
  expect((await request(app).get('/api/pems/reviews/stats')).status).toBe(403);
  expect(mockControllerCalls).toEqual([]);
  mockActor.permissions.push('tasks_approve');
  expect((await request(app).get('/api/pems/reviews/stats')).status).toBe(200);
});

test('legacy template managers retain library reads without employee execution permissions', async () => {
  mockActor.permissions = ['tasks_manage'];
  for (const path of ['/templates', '/templates/filters', '/templates/summary', '/templates/t1', '/templates/t1/detail']) {
    expect((await request(app).get('/api/pems' + path)).status).toBe(200);
  }
  expect((await request(app).get('/api/pems/replacement/oversight/tasks?mode=operations')).status).toBe(403);
  expect(mockOversight.list).not.toHaveBeenCalled();
});

test('oversight passes authenticated identity and query to the current-scope service without caching', async () => {
  const response = await request(app).get('/api/pems/replacement/oversight/tasks?mode=reviews&sellerId=s1&page=2');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockOversight.list).toHaveBeenCalledWith({ actorId: 'manager', query: { mode: 'reviews', sellerId: 's1', page: '2' } });
  expect(mockCacheCalls).toBe(0);
  mockActor = null;
  expect((await request(app).get('/api/pems/replacement/oversight/tasks')).status).toBe(401);
  expect(mockOversight.list).toHaveBeenCalledTimes(1);
});

test('oversight evidence is a private authenticated attachment and internal failures stay generic', async () => {
  const response = await request(app).get('/api/pems/replacement/oversight/tasks/task/evidence/proof?mode=reviews');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.headers['content-disposition']).toBe('attachment; filename="proof.pdf"');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(mockOversight.downloadEvidence).toHaveBeenCalledWith({ actorId: 'manager', taskId: 'task', evidenceId: 'proof', mode: 'reviews' });
  mockEvidenceError = new Error('private SQL details');
  const failure = await request(app).get('/api/pems/replacement/oversight/tasks/task/evidence/proof?mode=reviews');
  expect(failure.status).toBe(500);
  expect(failure.body.error).toBe('Task oversight is unavailable.');
  expect(JSON.stringify(failure.body)).not.toContain('SQL');
});

test('submission item route uses authenticated identity and retains bounded query inputs', async () => {
  const response = await request(app).get('/api/pems/replacement/oversight/tasks/task/submission-items?mode=reviews&page=2&limit=1');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockOversight.submissionItems).toHaveBeenCalledWith({ actorId: 'manager', taskId: 'task', query: { mode: 'reviews', page: '2', limit: '1' } });
});

test('oversight provides no task mutation endpoint', async () => {
  expect((await request(app).post('/api/pems/replacement/oversight/tasks/task/commands').send({ command: 'APPROVE' })).status).toBe(404);
});
