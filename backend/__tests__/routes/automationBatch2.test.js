'use strict';

const mockQuery = jest.fn();
const mockSend = jest.fn().mockResolvedValue({ messageId: 'rem-1' });
const mockReschedule = jest.fn().mockResolvedValue();
const mockPool = {
  request() {
    const req = {
      input() { return req; },
      query: (...args) => mockQuery(...args),
    };
    return req;
  },
};

jest.mock('../../database/db', () => ({
  sql: { VarChar: 'VarChar', NVarChar: 'NVarChar', Int: 'Int', Bit: 'Bit', MAX: -1 },
  getPool: async () => mockPool,
  generateId: () => 'gen-b2-id',
  withTransaction: async (fn) => fn(mockPool),
}));
jest.mock('../../services/emailService', () => ({ send: mockSend }));
jest.mock('../../services/schedulerService', () => ({ reschedule: mockReschedule }));
jest.mock('../../services/legacyTaskAdmission', () => ({
  assertDelivery: jest.fn().mockResolvedValue({ epoch: 1 }),
}));
jest.mock('../../services/passwordExpiryNotificationService', () => ({
  checkAndNotifyExpiringPasswords: jest.fn().mockResolvedValue(),
}));
jest.mock('../../services/taskRuntimeControl', () => ({
  assertAllowed: jest.fn().mockResolvedValue({ epoch: 1 }),
  isControlError: () => false,
  normalizeError: (e) => e,
}));

const recurringScheduler = require('../../services/recurringTaskScheduler');
const { evaluateCondition } = require('../../services/rulesetEngineService');

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue({ recordset: [], rowsAffected: [1] });
});

describe('recurringTaskScheduler Batch 2 fixes', () => {
  test('calculateNextOccurrence does not mutate daysOfWeek, handles Sunday (0), and clamps month-end', () => {
    const days = [5, 0];
    const nextSun = recurringScheduler.calculateNextOccurrence({
      enabled: true,
      frequency: 'WEEKLY',
      daysOfWeek: days,
      nextOccurrence: '2026-12-26T09:00:00Z', // Saturday (6)
    });
    expect(days).toEqual([5, 0]);
    expect(nextSun).toBeInstanceOf(Date);
    expect(nextSun.getDay()).toBe(0);

    const nextMonth = recurringScheduler.calculateNextOccurrence({
      enabled: true,
      frequency: 'MONTHLY',
      nextOccurrence: '2026-01-31T09:00:00Z',
    });
    expect(nextMonth.getMonth()).toBe(1); // February (never overflows to March)
    expect(nextMonth.getDate()).toBe(28);
  });

  test('checkAndNotifyOverdueTasks falls back to emailService.send without crashing', async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [{
        Id: 'act-1',
        Title: 'Fix <Listing>',
        GoalId: 'goal-1',
        FirstName: 'Sam',
        LastName: 'Lee',
        Email: 'sam@example.com',
      }],
    });
    const summary = await recurringScheduler.checkAndNotifyOverdueTasks();
    expect(summary.sent).toBe(1);
    expect(summary.failed).toBe(0);
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'sam@example.com' }));
    expect(mockSend.mock.calls[0][0].html).toContain('&lt;Listing&gt;');
  });
});

describe('rulesetEngineService Batch 2 numeric 0/1 fix', () => {
  test('evaluates numeric comparisons on 0 and 1 instead of treating them as booleans', () => {
    expect(evaluateCondition({ attribute: 'stockLevel', operator: '<', value: 1 }, { stockLevel: 0 })).toBe(true);
    expect(evaluateCondition({ attribute: 'rating', operator: '>=', value: 1 }, { rating: 1 })).toBe(true);
    expect(evaluateCondition({ attribute: 'hasAplus', operator: '=', value: 'true' }, { hasAplus: 1 })).toBe(true);
    expect(evaluateCondition({ attribute: 'hasAplus', operator: '≠', value: 'true' }, { hasAplus: false })).toBe(true);
  });
});

describe('systemSettingController primary-worker reschedule guard', () => {
  const settingsCtrl = require('../../controllers/systemSettingController');
  const makeRes = () => {
    const res = { statusCode: 200 };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (body) => { res.body = body; return res; };
    return res;
  };

  test('skips reschedule on secondary PM2 workers and triggers on worker 0', async () => {
    const orig = process.env.NODE_APP_INSTANCE;
    try {
      process.env.NODE_APP_INSTANCE = '2';
      await settingsCtrl.updateSettings({ body: { settings: { LIVE_SYNC_ENABLED: 'true' } }, user: { Id: 'u1' } }, makeRes());
      expect(mockReschedule).not.toHaveBeenCalled();

      process.env.NODE_APP_INSTANCE = '0';
      await settingsCtrl.updateSettings({ body: { settings: { LIVE_SYNC_ENABLED: 'true' } }, user: { Id: 'u1' } }, makeRes());
      expect(mockReschedule).toHaveBeenCalledTimes(1);
    } finally {
      if (orig === undefined) delete process.env.NODE_APP_INSTANCE;
      else process.env.NODE_APP_INSTANCE = orig;
    }
  });
});
