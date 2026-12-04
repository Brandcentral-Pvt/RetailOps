'use strict';

const express = require('express');
const request = require('supertest');
let mockActor;
let mockLegacyRows;
// Exercise real cutover middleware with deterministic SQL responses.
jest.mock('../../database/db', () => ({
  getPool: async () => ({ request: () => ({ query: async sql => {
    if (/OBJECT_ID\('dbo\.TasksLegacyAdmission'/.test(sql)) return { recordset: mockLegacyRows };
    throw new Error('Unexpected database query in review route fixture');
  } }) }),
}));
const mockOversight = {
  reviewDecision: jest.fn(), events: jest.fn(), reviewHistory: jest.fn(),
};
const mockFoundation = {
  employeeEvents: jest.fn(), employeeReviewHistory: jest.fn(),
};
jest.mock('../../services/pems/replacementOversightService', () => mockOversight);
jest.mock('../../services/pems/replacementFoundation', () => mockFoundation);
jest.mock('../../middleware/auth', () => ({
  auth: (req, res, next) => {
    if (!mockActor) return res.status(401).json({ success: false });
    req.user = mockActor; next();
  },
  requirePermission: name => (req, res, next) => {
    if (!req.user?.permissions?.includes(name)) return res.status(403).json({ success: false });
    next();
  },
}));

const app = express();
app.use(express.json());
app.use('/api/pems/replacement/employee', require('../../routes/pems/replacementEmployeeRoutes'));
app.use('/api/pems/replacement/oversight', require('../../routes/pems/replacementOversightRoutes'));
const reviewUrl = '/api/pems/replacement/oversight/tasks/task_1/decisions';
const command = { requestId: 'receipt_1', expectedRevision: 8, submissionId: 'sealed_1', submissionRevision: 7, decision: 'REWORK', feedback: 'Attach the current inventory evidence.' };

beforeEach(() => {
  jest.resetAllMocks();
  mockLegacyRows = [{ mode: 'COMPATIBLE', epoch: 0 }];
  mockActor = { Id: 'reviewer', permissions: ['tasks_view', 'tasks_approve'] };
  mockOversight.reviewDecision.mockResolvedValue({ taskId: 'task_1', status: 'REWORK', revision: 9 });
  mockOversight.events.mockResolvedValue({ events: [], cursor: '9007199254740993', hasMore: false });
  mockOversight.reviewHistory.mockResolvedValue({ history: [], pagination: { page: 2, limit: 25, total: 30 } });
  mockFoundation.employeeEvents.mockResolvedValue({ events: [], cursor: '9007199254740993', hasMore: false });
  mockFoundation.employeeReviewHistory.mockResolvedValue({ history: [], pagination: { page: 2, limit: 25, total: 30 } });
});

test('review writes require both view and approve capability before service execution', async () => {
  for (const permissions of [[], ['tasks_view'], ['tasks_approve'], ['tasks_view', 'tasks_execute']]) {
    mockActor.permissions = permissions;
    expect((await request(app).post(reviewUrl).send(command)).status).toBe(403);
  }
  mockActor = null;
  expect((await request(app).post(reviewUrl).send(command)).status).toBe(401);
  expect(mockOversight.reviewDecision).not.toHaveBeenCalled();
});

test('review mutation uses authenticated identity, preserves the retry command, and returns private responses', async () => {
  const response = await request(app).post(reviewUrl + '?actorId=another-user&mode=operations').send(command);
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockOversight.reviewDecision).toHaveBeenCalledWith({ actorId: 'reviewer', taskId: 'task_1', command });
  expect(response.body).toEqual({ success: true, data: { taskId: 'task_1', status: 'REWORK', revision: 9 } });
});

test.each([400, 403, 404, 409])('review conflict/access errors retain safe status %i without private result data', async status => {
  mockOversight.reviewDecision.mockRejectedValue(Object.assign(new Error('Review is no longer available.'), { status, code: 'TASK_REVIEW_CONFLICT' }));
  const response = await request(app).post(reviewUrl).send(command);
  expect(response.status).toBe(status);
  expect(response.body).toEqual({ success: false, error: 'Review is no longer available.', code: 'TASK_REVIEW_CONFLICT' });
  expect(response.headers['cache-control']).toBe('private, no-store');
});

test('unexpected database failures remain generic and cannot claim a committed decision', async () => {
  mockOversight.reviewDecision.mockRejectedValue(new Error('Private SQL and connection details'));
  const response = await request(app).post(reviewUrl).send(command);
  expect(response.status).toBe(500);
  expect(response.body).toEqual({ success: false, error: 'Task oversight is unavailable.' });
});

test('oversight invalidation cursor stays an exact string and identity is server-owned', async () => {
  const response = await request(app).get('/api/pems/replacement/oversight/events?mode=reviews&cursor=9007199254740993&limit=50&actorId=foreign');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockOversight.events).toHaveBeenCalledWith({ actorId: 'reviewer', mode: 'reviews', cursor: '9007199254740993', limit: '50' });
  expect(response.body.data.cursor).toBe('9007199254740993');
});

test('employee feed requires current execution permissions and passes only the authenticated identity', async () => {
  const path = '/api/pems/replacement/employee/events?cursor=19&limit=25&actorId=foreign';
  expect((await request(app).get(path)).status).toBe(403);
  expect(mockFoundation.employeeEvents).not.toHaveBeenCalled();
  mockActor = { Id: 'worker', permissions: ['tasks_view', 'tasks_execute'] };
  const response = await request(app).get(path);
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockFoundation.employeeEvents).toHaveBeenCalledWith({ actorId: 'worker', cursor: '19', limit: '25' });
});

test('revoked feed access returns no historical payload', async () => {
  mockOversight.events.mockRejectedValue(Object.assign(new Error('Task oversight is not authorized.'), { status: 403, code: 'TASK_OVERSIGHT_FORBIDDEN' }));
  const response = await request(app).get('/api/pems/replacement/oversight/events?mode=reviews&cursor=0');
  expect(response.status).toBe(403);
  expect(response.body.data).toBeUndefined();
  expect(response.headers['cache-control']).toBe('private, no-store');
});

test('review history uses current task scope and bounded service pagination in each view', async () => {
  let response = await request(app).get('/api/pems/replacement/oversight/tasks/task_1/review-history?mode=reviews&page=2&limit=25');
  expect(response.status).toBe(200);
  expect(mockOversight.reviewHistory).toHaveBeenCalledWith({ actorId: 'reviewer', taskId: 'task_1', mode: 'reviews', query: { page: '2', limit: '25' } });
  mockActor = { Id: 'worker', permissions: ['tasks_view', 'tasks_execute'] };
  response = await request(app).get('/api/pems/replacement/employee/tasks/task_1/review-history?page=2&limit=25');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockFoundation.employeeReviewHistory).toHaveBeenCalledWith({ actorId: 'worker', taskId: 'task_1', page: '2', limit: '25' });
});

test.each([['ARCHIVED', 410, 'TASKS_LEGACY_ARCHIVED'], ['MISSING', 503, 'TASKS_LEGACY_CONTROL_UNAVAILABLE']])('review route fails closed for %s', async (mode, status, code) => {
  mockLegacyRows = [{ mode, epoch: 2 }];
  const response = await request(app).post(reviewUrl).send(command);
  expect(response.status).toBe(status);
  expect(response.body.code).toBe(code);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(mockOversight.reviewDecision).not.toHaveBeenCalled();
});
test('paused admission still permits reviewing existing work', async () => {
  mockLegacyRows = [{ mode: 'PAUSED', epoch: 1 }];
  expect((await request(app).post(reviewUrl).send(command)).status).toBe(200);
  expect(mockOversight.reviewDecision).toHaveBeenCalledTimes(1);
});
