'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');

let mockUser;
const mockQuery = jest.fn();
const mockInputs = [];
const mockEmailSend = jest.fn().mockResolvedValue({ messageId: 'smtp-test-1' });
const mockReschedule = jest.fn().mockResolvedValue();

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
    DateTime2: 'DateTime2',
    Transaction: jest.fn(),
  },
  getPool: async () => mockPool,
  generateId: () => 'gen-b3-id',
}));
jest.mock('../../services/emailService', () => ({ send: mockEmailSend }));
jest.mock('../../services/schedulerService', () => ({ reschedule: mockReschedule }));
jest.mock('../../services/socketService', () => ({ getIo: () => null }));
jest.mock('../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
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

const systemLogController = require('../../controllers/systemLogController');
const SystemLogService = require('../../services/SystemLogService');
const WebhookService = require('../../services/WebhookService');
const { readBackupMonitor } = require('../../services/backupMonitor');

const app = express();
app.use(express.json());
app.get('/api/logs', systemLogController.getLogs);
app.use('/api/teams', require('../../routes/teamRoutes'));
app.use('/api/settings', require('../../routes/systemSettingRoutes'));

beforeEach(() => {
  jest.clearAllMocks();
  mockInputs.length = 0;
  mockUser = { Id: 'u-admin', Email: 'admin@example.com', permissions: ['*'] };
  mockQuery.mockResolvedValue({ recordset: [], rowsAffected: [1] });
});

describe('ActivityLog / SystemLogService Batch 3 fixes', () => {
  test('systemLogController clamps negative page/limit, ignores invalid dates, and lets explicit severity win', async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ total: 0 }] })
      .mockResolvedValueOnce({ recordset: [] });

    const res = await request(app).get('/api/logs?page=-4&limit=9999&severity=high&startDate=not-a-date&hideNoise=true');
    expect(res.status).toBe(200);
    expect(res.body.pagination).toMatchObject({ page: 1, limit: 500, total: 0 });
    expect(mockQuery.mock.calls[0][0]).toMatch(/l\.Severity = @sev0/);
    const bound = mockInputs[0].inputs;
    expect(bound.find(i => i.name === 'sev0')?.val).toBe('HIGH');
    expect(bound.find(i => i.name === 'sd0')).toBeUndefined();
  });

  test('SystemLogService.log infers and inserts Severity', async () => {
    await SystemLogService.log({
      type: 'SYSTEM_ERROR',
      entityType: 'SYSTEM',
      description: 'boom',
      user: { Id: 'u1' },
    });
    expect(mockQuery.mock.calls[0][0]).toMatch(/Severity/);
    expect(mockInputs[0].inputs.find(i => i.name === 'Severity')?.val).toBe('HIGH');
  });
});

describe('Team Management Batch 3 fixes', () => {
  test('createTeam and updateTeam reject blank names', async () => {
    expect((await request(app).post('/api/teams').send({ name: '   ' })).status).toBe(400);
    expect((await request(app).put('/api/teams/t1').send({ name: '' })).status).toBe(400);
  });

  test('getTeams handles malformed ResourceAccess JSON and returns _memberCount/sellerCount', async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ Id: 't1', Name: 'Alpha', ManagerId: 'u-admin' }] })
      .mockResolvedValueOnce({
        recordset: [{
          UserId: 'u1', FirstName: 'A', LastName: 'B', Email: 'a@b.com',
          Role: 'member', ResourceAccess: '{bad-json',
        }],
      })
      .mockResolvedValueOnce({ recordset: [{ memberCount: 1, onlineCount: 0, sellerCount: 3 }] });

    const res = await request(app).get('/api/teams');
    expect(res.status).toBe(200);
    expect(res.body.data[0]._memberCount).toBe(1);
    expect(res.body.data[0].sellerCount).toBe(3);
    expect(res.body.data[0].members[0].resourceAccess).toEqual([]);
  });

  test('addMember allows teams_manage actor even when not ManagerId and returns 404 for missing team', async () => {
    mockUser = { Id: 'ops-1', permissions: ['teams_manage'] };
    mockQuery.mockResolvedValueOnce({ recordset: [] });
    expect((await request(app).post('/api/teams/t-missing/members').send({ userId: 'u2' })).status).toBe(404);

    mockQuery
      .mockResolvedValueOnce({ recordset: [{ Id: 't1', ManagerId: 'other-owner' }] })
      .mockResolvedValueOnce({ recordset: [] });
    expect((await request(app).post('/api/teams/t1/members').send({ userId: 'u2' })).status).toBe(200);
  });
});

describe('Settings / Scheduler / SMTP Batch 3 fixes', () => {
  test('updateSettings writes UpdatedBy and reschedules on LIVE_SYNC changes', async () => {
    const res = await request(app).post('/api/settings/update').send({
      settings: { LIVE_SYNC_ENABLED: true, LIVE_SYNC_SCHEDULE_TIME: '05:30' },
    });
    expect(res.status).toBe(200);
    expect(mockQuery.mock.calls[0][0]).toMatch(/UpdatedBy = @updatedBy/);
    expect(mockReschedule).toHaveBeenCalled();
  });

  test('testEmail sends real email via emailService and rejects invalid addresses', async () => {
    expect((await request(app).post('/api/settings/test-email').send({ to: 'bad-email' })).status).toBe(400);
    const okRes = await request(app).post('/api/settings/test-email').send({ to: 'ops@example.com' });
    expect(okRes.status).toBe(200);
    expect(mockEmailSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@example.com' }));
  });
});

describe('WebhookService.deliver Batch 3 fix', () => {
  test('WebhookService exports deliver() and returns inactive/not-found cleanly', async () => {
    expect(typeof WebhookService.deliver).toBe('function');
    mockQuery.mockResolvedValueOnce({ recordset: [] });
    const res = await WebhookService.deliver('wh-missing', 'task.created', { id: '1' });
    expect(res.success).toBe(false);
    expect(res.message).toMatch(/not found|inactive/i);
  });
});

describe('backupMonitor Batch 3 resilience fix', () => {
  test('skips corrupt run JSON instead of failing entire monitor read', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bm-corrupt-'));
    try {
      await fs.writeFile(path.join(dir, 'host.json'), JSON.stringify({
        trackingSince: '2026-12-01T00:00:00Z',
        checkedAt: '2026-12-13T02:15:00Z',
        driveCheckedAt: '2026-12-13T02:15:00Z',
        cronActive: true,
        scheduleInstalled: true,
        probeOk: true,
        driveCount: 1,
        driveFiles: [],
      }));
      await fs.writeFile(path.join(dir, `run-${'a'.repeat(32)}.json`), '{corrupt');
      await fs.writeFile(path.join(dir, `run-${'b'.repeat(32)}.json`), JSON.stringify({
        file: 'retailops_full_20261213T020000Z.bak',
        trigger: 'scheduled',
        stage: 'done',
        status: 'succeeded',
        startedAt: '2026-12-13T02:00:00Z',
        updatedAt: '2026-12-13T02:05:00Z',
        endedAt: '2026-12-13T02:05:00Z',
        bytes: 100,
      }));
      const result = await readBackupMonitor(dir, Date.parse('2026-12-13T02:20:00Z'));
      expect(result.counts.succeeded).toBe(1);
      expect(result.counts.corrupt).toBe(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
