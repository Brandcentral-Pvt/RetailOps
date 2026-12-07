'use strict';

const express = require('express');
const request = require('supertest');
const mockActor = { value: null };

jest.mock('../../middleware/auth', () => ({
  auth(req, res, next) {
    if (!mockActor.value) return res.sendStatus(401);
    req.user = mockActor.value;
    next();
  },
  requirePermission: key => (req, res, next) => req.user.permissions.includes(key) ? next() : res.sendStatus(403),
}));
jest.mock('../../services/tasks/taskDetailService', () => ({dailyInventory: jest.fn()}));
const details = require('../../services/tasks/taskDetailService');
const router = require('../../routes/inventoryTaskContextRoutes');
const app = express();
app.use('/api/inventory/task-context', router);
const endpoint = '/api/inventory/task-context/task1';

beforeEach(() => { jest.clearAllMocks(); mockActor.value = null; });

test('requires current task viewing permission', async () => {
  await request(app).get(endpoint).expect(401);
  mockActor.value = { Id: 'viewer', permissions: ['inventory_manage'] };
  await request(app).get(endpoint).expect(403);
  expect(details.dailyInventory).not.toHaveBeenCalled();
});

test('task employee uses their actual actor and the canonical detail scope, without inventory upload permission', async () => {
  mockActor.value = { Id: 'viewer', permissions: ['tasks_view'] };
  details.dailyInventory.mockResolvedValue({ snapshot: null, rows: [], page: 1 });
  const res = await request(app).get(endpoint).query({ mode: 'employee', sellerId: 's1' }).expect(200);
  expect(res.headers['cache-control']).toMatch(/no-store/);
  expect(details.dailyInventory).toHaveBeenCalledWith({ actorId: 'viewer', taskId: 'task1', query: { mode: 'employee', sellerId: 's1' } });
  expect(res.body.data.rows).toEqual([]);
});

test('revoked access does not expose inventory or seller data', async () => {
  mockActor.value = { Id: 'viewer', permissions: ['tasks_view'] };
  details.dailyInventory.mockRejectedValue(Object.assign(Error('Task operation is not authorized.'), {code:'TASKS_CORE_FORBIDDEN',status:403}));
  const res = await request(app).get(endpoint).query({ mode: 'review', sellerId: 'other' }).expect(403);
  expect(res.body).not.toHaveProperty('data');
});
