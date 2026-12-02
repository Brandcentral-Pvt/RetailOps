'use strict';

const express = require('express');
const request = require('supertest');
jest.mock('../../services/tasks/coreService', () => ({}));
jest.mock('../../middleware/auth', () => ({
  auth: (req, res, next) => next(),
  requirePermission: () => (req, res, next) => next(),
}));
const { makeRouter } = require('../../routes/pems/coreRoutes');

const methods = ['status', 'listProfiles', 'validateDefinition', 'listVersions', 'createDraft',
  'updateDraft', 'getVersion', 'bindAlias', 'resolveAlias', 'recordOccurrence',
  'putItem', 'listItems', 'requestHandoff', 'transitionHandoff', 'listHandoffs'];
const core = Object.fromEntries(methods.map(method => [method, jest.fn()]));
let actor;
const auth = (req, res, next) => {
  if (!actor) return res.status(401).json({ success: false });
  req.user = actor;
  next();
};
const requirePermission = name => (req, res, next) => {
  if (!req.user.permissions.includes('*') && !req.user.permissions.includes(name)) {
    return res.status(403).json({ success: false });
  }
  next();
};
const app = express();
app.use(express.json());
app.use('/api/pems/core', makeRouter({ core, auth, requirePermission }));
const prefix = '/api/pems/core';
const definition = { schemaVersion: 1, profileKey: 'TOP_ASIN_MONITORING', name: 'Reviewed draft',
  priority: 'P1', source: null, policy: {} };
const item = { kind: 'CATALOG_ITEM', sellerId: 'seller_1', marketplace: 'amazon.in',
  sourceAccountId: 'source_1', identity: { catalogId: 'catalog_1', signalCode: 'TOP_ASIN' },
  attributes: { asinCode: 'B000000001' } };
const handoff = { itemId: 'item_1', requestedAction: 'Confirm the current observation',
  recipient: { kind: 'INTERNAL', userId: 'recipient_1' }, ownerId: 'worker',
  dueAtUtc: '2026-12-05T10:00:00.000Z', nextAction: 'Record the independent confirmation',
  reason: 'Independent confirmation is required' };
const command = { requestId: 'request_1', expectedRevision: 0 };
const mutations = [
  ['post', '/drafts', 'createDraft', { ...command, definition }],
  ['put', '/templates/template_1/versions/version_1', 'updateDraft', { ...command, definition }],
  ['post', '/templates/template_1/aliases', 'bindAlias', { ...command, alias: {
    namespace: 'WORKBOOK', sourceTaskId: 'DLY-001', variantKey: '', profileKey: 'TOP_ASIN_MONITORING',
    reason: 'Reviewed workbook mapping' } }],
  ['post', '/occurrences', 'recordOccurrence', { ...command, disposition: 'RESERVED',
    occurrence: { templateId: 'template_1', profileKey: 'TOP_ASIN_MONITORING',
      occurrenceKey: 'daily-2026-12-05', groupKey: 'worker', scheduledAtUtc: '2026-12-05T09:00:00.000Z' } }],
  ['post', '/tasks/task_1/items', 'putItem', { ...command, item }],
  ['put', '/tasks/task_1/items/item_1', 'putItem', { ...command, item }],
  ['post', '/tasks/task_1/handoffs', 'requestHandoff', { ...command, handoff }],
  ['post', '/handoffs/handoff_1/transitions', 'transitionHandoff', { ...command, toState: 'ACCEPTED' }],
];

beforeEach(() => {
  jest.resetAllMocks();
  actor = { Id: 'worker', permissions: ['*'] };
  for (const method of methods) core[method].mockResolvedValue({ id: 'result_1' });
});

test('every core route requires an authenticated actor before service execution', async () => {
  actor = null;
  for (const path of ['/status', '/profiles', '/versions', '/templates/template_1/versions/version_1',
    '/aliases/resolve?namespace=WORKBOOK&sourceTaskId=DLY-001', '/tasks/task_1/items', '/tasks/task_1/handoffs']) {
    expect((await request(app).get(prefix + path)).status).toBe(401);
  }
  for (const [method, path, , body] of mutations) expect((await request(app)[method](prefix + path).send(body)).status).toBe(401);
  for (const method of methods) expect(core[method]).not.toHaveBeenCalled();
});

test('governance writes require manage capability and employee writes require execute capability', async () => {
  for (const [method, path, , body] of mutations.slice(0, 4)) {
    actor.permissions = ['tasks_view', 'tasks_execute'];
    expect((await request(app)[method](prefix + path).send(body)).status).toBe(403);
  }
  for (const [method, path, , body] of mutations.slice(4, 7)) {
    actor.permissions = ['tasks_view'];
    expect((await request(app)[method](prefix + path).send(body)).status).toBe(403);
  }
  actor.permissions = ['tasks_execute'];
  expect((await request(app).post(prefix + '/tasks/task_1/items').send(mutations[4][3])).status).toBe(403);
  for (const method of methods) expect(core[method]).not.toHaveBeenCalled();
});

test('handoff transitions admit current scoped operators to the service action-specific authorization', async () => {
  actor.permissions = ['tasks_view', 'tasks_manage'];
  core.transitionHandoff.mockRejectedValue(Object.assign(new Error('The actor cannot accept this handoff.'),
    { status: 403, code: 'TASKS_CORE_FORBIDDEN' }));
  const response = await request(app).post(prefix + '/handoffs/handoff_1/transitions')
    .send({ ...command, toState: 'ACCEPTED' });
  expect(response.status).toBe(403);
  expect(core.transitionHandoff).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'worker',
    handoffId: 'handoff_1', toState: 'ACCEPTED' }));
});

test.each(mutations)('%s %s preserves the command and uses authenticated identity', async (method, path, serviceMethod, body) => {
  const response = await request(app)[method](prefix + path).send(body);
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).toEqual({ success: true, data: { id: 'result_1' } });
  expect(core[serviceMethod]).toHaveBeenCalledTimes(1);
  expect(core[serviceMethod].mock.calls[0][0]).toMatchObject({ actorId: 'worker', requestId: 'request_1', expectedRevision: 0 });
  if (path.includes('/templates/')) expect(core[serviceMethod].mock.calls[0][0].templateId).toBe('template_1');
  if (serviceMethod === 'updateDraft') expect(core[serviceMethod].mock.calls[0][0].versionId).toBe('version_1');
  if (serviceMethod === 'putItem') {
    expect(core[serviceMethod].mock.calls[0][0]).toMatchObject({ taskId: 'task_1', item });
    if (method === 'put') expect(core[serviceMethod].mock.calls[0][0].itemId).toBe('item_1');
  }
  if (serviceMethod === 'requestHandoff') expect(core[serviceMethod].mock.calls[0][0].handoff).toEqual({ ...handoff, taskId: 'task_1' });
  if (serviceMethod === 'transitionHandoff') expect(core[serviceMethod].mock.calls[0][0].handoffId).toBe('handoff_1');
});

test('client identity fields and unknown body fields are rejected instead of reaching core commands', async () => {
  for (const [method, path, , body] of mutations) {
    for (const extra of [{ actorId: 'another-user' }, { actor: { permissions: ['*'] } }, { bypassControl: true }]) {
      const response = await request(app)[method](prefix + path).send({ ...body, ...extra });
      expect(response.status).toBe(400);
      expect(response.body.data).toBeUndefined();
    }
  }
  for (const method of methods) expect(core[method]).not.toHaveBeenCalled();
});

test('path-owned template, version, task and handoff identities cannot be overridden in the body', async () => {
  for (const [method, path, serviceMethod, body] of mutations.filter(([, path]) => path.includes('/tasks/') || path.includes('/templates/') || path.includes('/handoffs/'))) {
    const injected = path.includes('/templates/') ? { templateId: 'other-template', versionId: 'other-version' }
      : path.includes('/tasks/') ? { taskId: 'other-task', itemId: 'other-item' } : { handoffId: 'other-handoff' };
    expect((await request(app)[method](prefix + path).send({ ...body, ...injected })).status).toBe(400);
    expect(core[serviceMethod]).not.toHaveBeenCalled();
  }
  expect((await request(app).post(prefix + '/tasks/task_1/handoffs')
    .send({ ...command, handoff: { ...handoff, taskId: 'other-task' } })).status).toBe(400);
  expect(core.requestHandoff).not.toHaveBeenCalled();
});

test('private reads retain exact scoped identities and bounded pagination inputs', async () => {
  const response = await request(app).get(prefix + '/tasks/task_1/items?page=2&limit=25');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(core.listItems).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'worker', taskId: 'task_1' }));
  expect(String(core.listItems.mock.calls[0][0].page)).toBe('2');
  expect(String(core.listItems.mock.calls[0][0].limit)).toBe('25');
  const version = await request(app).get(prefix + '/templates/template_1/versions/version_1');
  expect(version.status).toBe(200);
  expect(core.getVersion).toHaveBeenCalledWith({ actorId: 'worker', templateId: 'template_1', versionId: 'version_1' });
  for (const path of ['/status?actorId=another-user', '/profiles?override=true',
    '/tasks/task_1/items?sellerId=other-seller', '/tasks/task_1/handoffs?actorId=other-user']) {
    expect((await request(app).get(prefix + path)).status).toBe(400);
  }
});

test.each([
  [400, 'TASKS_CONTRACT_INVALID'],
  [403, 'TASKS_CORE_FORBIDDEN'],
  [403, 'TASK_FOUNDATION_FORBIDDEN'],
  [404, 'TASKS_CORE_NOT_FOUND'],
  [409, 'TASKS_CORE_CONFLICT'],
  [409, 'TASKS_CORE_DISABLED'],
  [409, 'TASKS_ADMISSION_PAUSED'],
  [410, 'TASKS_RETIRED'],
  [503, 'TASKS_CORE_SCHEMA_UNAVAILABLE'],
])('trusted core failures preserve safe status %i and code %s', async (status, code) => {
  core.createDraft.mockRejectedValue(Object.assign(new Error('The task command is unavailable.'), { status, code }));
  const response = await request(app).post(prefix + '/drafts').send(mutations[0][3]);
  expect(response.status).toBe(status);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).toMatchObject({ success: false, error: 'The task command is unavailable.', code });
  expect(response.body.data).toBeUndefined();
});

test('unexpected infrastructure failures do not expose SQL, credentials or a successful result', async () => {
  core.createDraft.mockRejectedValue(Object.assign(new Error('Private SQL connection and credentials'), { status: 403, code: 'SQL_ACCESS' }));
  const response = await request(app).post(prefix + '/drafts').send(mutations[0][3]);
  expect(response.status).toBe(500);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body.success).toBe(false);
  expect(response.body.error).not.toMatch(/SQL|credentials|connection/);
  expect(response.body.code).toBeUndefined();
  expect(response.body.data).toBeUndefined();
});
