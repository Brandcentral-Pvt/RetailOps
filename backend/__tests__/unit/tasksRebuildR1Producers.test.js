'use strict';

// Earlier-phase tests exercise their own authorization/transaction contract.
// R15 mode and epoch behavior is exercised separately against its real service.
jest.mock('../../services/legacyTaskAdmission', () => {
  const state={mode:'COMPATIBLE',epoch:0,installed:false};
  return {...jest.requireActual('../../services/legacyTaskAdmission'),
    current:jest.fn(async()=>state),assertAllowed:jest.fn(async()=>state),
    assertWrite:jest.fn(async()=>state),assertDelivery:jest.fn(async()=>state)};
});
// These exercise real producer/consumer functions and the real control policy.
// SQL transaction/trigger concurrency is covered by the separate SQL suite.
let mockState;
const mockProcessors = {};
const mockHandlers = {};
const mockQueries = [];
const mockPool = {
  request() {
    const params = {};
    return {
      input(name, _type, value) { params[name] = value; return this; },
      async query(query) {
        mockQueries.push({ query, params });
        return { recordset: await mockState.query(query, params), rowsAffected: [1] };
      },
    };
  },
};

async function mockTransaction(work) {
  mockState.activeTransactions++;
  try {
    const result = await work(mockPool);
    if (mockState.commitError) throw mockState.commitError;
    mockState.commits++;
    return result;
  } catch (error) {
    mockState.rollbacks++;
    throw error;
  } finally {
    mockState.activeTransactions--;
  }
}

jest.mock('../../database/db', () => ({
  sql: require('../../testUtils/fakePool').FAKE_SQL,
  getPool: async () => mockPool,
  generateId: () => `generated-${mockQueries.length}`,
  withTransaction: mockTransaction,
}));
jest.mock('../../services/taskRuntimeControl', () => {
  const real = jest.requireActual('../../services/taskRuntimeControl');
  return {
    ...real,
    enabled: () => true,
    assertAllowed: jest.fn(async (operation, options = {}) => real.assertState(mockState.control, operation, options)),
    withControl: jest.fn(async (operation, work, options = {}) => {
      const execute = tx => work(tx, real.assertState(mockState.control, operation, options));
      return options.transaction ? execute(options.transaction) : mockTransaction(execute);
    }),
  };
});
jest.mock('../../services/pems/pemsService', () => ({
  resolveAssigneeForSeller: jest.fn(async () => ({ id: 'employee', name: 'Employee' })),
  createInstance: jest.fn(async () => {
    if (mockState.createError) throw mockState.createError;
    return { id: 'pems-created', instanceCode: 'TASK-1' };
  }),
  createNotification: jest.fn(async () => ({ id: 'notification' })),
  checkEscalations: jest.fn(async options => {
    await require('../../services/taskRuntimeControl').assertAllowed('write', options);
    return { escalated: 1 };
  }),
}));
jest.mock('../../services/queueService', () => ({
  get: name => ({ process: handler => { mockProcessors[name] = handler; } }),
  add: jest.fn(async () => ({ id: 'queued' })),
}));
jest.mock('../../services/eventBus', () => ({
  EVENTS: { TASK_TRANSITIONED: 'transition', TASK_APPROVED: 'approved', SLA_BREACHED: 'sla', PIPELINE_COMPLETED: 'pipeline', USER_LOGIN: 'login', PERMISSION_DENIED: 'denied' },
  on: (name, handler) => { mockHandlers[name] = handler; },
}));
jest.mock('../../services/cacheService', () => ({ invalidateNamespace: jest.fn(async () => {}) }));
jest.mock('../../services/socketService', () => ({ getIo: jest.fn(() => null), emitToUser: jest.fn() }));
jest.mock('../../services/emailService', () => ({ send: jest.fn(async () => {}), sendOverdueReminder: jest.fn(async () => {}) }));
jest.mock('../../services/passwordExpiryNotificationService', () => ({}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../emails', () => Object.fromEntries(['taskAssigned', 'taskSubmitted', 'taskApproved', 'taskRejected', 'slaBreach', 'taskEscalated'].map(name => [name, () => '<p>Task update</p>'])));

const controls = require('../../services/taskRuntimeControl');
const pems = require('../../services/pems/pemsService');
const rules = require('../../services/rulesetEngineService');
const recurrence = require('../../services/pems/recurrenceService');
const legacyRecurrence = require('../../services/recurringTaskScheduler');
const email = require('../../services/emailService');
const sockets = require('../../services/socketService');
const notifications = require('../../services/pems/emailNotificationService');
const queue = require('../../services/queueService');
const { QUEUES } = require('../../jobs/queueDefinitions');
const { registerProcessors, registerTaskProcessors } = require('../../jobs/processors');
const { registerEventHandlers, registerTaskEventHandlers } = require('../../jobs/eventHandlers');
const originalEmailEnabled = process.env.PEMS_EMAIL_ENABLED;

function ruleQuery(actionType) {
  const rule = { name: 'Price discrepancy', isActive: true, conditions: [{ attribute: 'currentPrice', operator: '>', value: '1' }], action: { actionType } };
  return async query => {
    if (query.includes('FROM dbo.Rulesets WITH (UPDLOCK,HOLDLOCK)')) return [{ Id: 'ruleset' }];
    if (query.includes('FROM Rulesets WHERE')) return [{ Id: 'ruleset', Name: 'Price rules', Type: 'ASIN', SellerId: 'seller', CreatedBy: 'manager', IsActive: true, Rules: [rule] }];
    if (query.includes('FROM Asins a')) return [{ Id: 'asin', AsinCode: 'B000000001', SellerId: 'seller', CurrentPrice: 100, Title: 'Product', StockLevel: 2 }];
    if (query.includes('SELECT Id, Name FROM Sellers')) return [{ Id: 'seller', Name: 'Seller' }];
    return [];
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQueries.length = 0;
  mockState = { control: { mode: 'OPEN', epoch: 0 }, createError: null, query: async () => [], activeTransactions: 0, commits: 0, rollbacks: 0 };
  sockets.getIo.mockReturnValue(null);
  registerProcessors();
  registerTaskProcessors();
  registerEventHandlers();
  registerTaskEventHandlers();
});

afterEach(() => {
  if (originalEmailEnabled === undefined) delete process.env.PEMS_EMAIL_ENABLED;
  else process.env.PEMS_EMAIL_ENABLED = originalEmailEnabled;
});

describe('ruleset task controls', () => {
  test('legacy SQL connectors accept existing casing and whitespace', () => {
    const first = { attribute: 'stockLevel', operator: '>', value: '2' };
    const filter = logicalOp => rules.buildSqlFilter([{ isActive: true, conditions: [first, { ...first, logicalOp }] }]);
    expect(filter(' and ')).toEqual(filter('AND'));
    expect(filter('or')).toEqual(filter('OR'));
    expect(() => filter('XOR')).toThrow('Choose AND or OR');
  });

  test.each(['create_task', 'create_task_high', 'create_group_task'])('%s reports blocked and never falls back when admission is paused', async actionType => {
    mockState.control = { mode: 'DRAINING', epoch: 1 };
    mockState.query = ruleQuery(actionType);
    const result = await rules.evaluateRuleset('ruleset');
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ status: 'blocked', controlCode: 'TASKS_ADMISSION_PAUSED' });
    expect(result.summary).toMatchObject({ totalActioned: 0, totalBlocked: 1 });
    expect(pems.createInstance).not.toHaveBeenCalled();
    expect(mockQueries.some(item => /INSERT INTO Actions/.test(item.query))).toBe(false);
  });

  test.each(['create_task', 'create_group_task'])('%s recognizes raw SQL retirement errors without Actions fallback', async actionType => {
    mockState.query = ruleQuery(actionType);
    mockState.createError = Object.assign(new Error('SQL trigger rejected write'), { number: 52002 });
    const result = await rules.evaluateRuleset('ruleset');
    expect(result.entries[0]).toMatchObject({ status: 'blocked', controlCode: 'TASKS_RETIRED' });
    expect(mockQueries.some(item => /INSERT INTO Actions/.test(item.query))).toBe(false);
  });

  test.each(['create_task', 'create_group_task'])('%s cannot fall back if admission pauses after an ordinary PEMS failure', async actionType => {
    mockState.query = ruleQuery(actionType);
    pems.createInstance.mockImplementationOnce(async () => {
      mockState.control = { mode: 'DRAINING', epoch: 1 };
      throw new Error('Ordinary PEMS persistence failure');
    });
    const result = await rules.evaluateRuleset('ruleset');
    expect(result.entries[0]).toMatchObject({ status: 'blocked', controlCode: 'TASKS_ADMISSION_PAUSED' });
    expect(mockQueries.some(item => /INSERT INTO Actions/.test(item.query))).toBe(false);
  });

  test('non-task rule actions continue while Tasks is retired', async () => {
    mockState.control = { mode: 'RETIRED', epoch: 2 };
    mockState.query = ruleQuery('send_notification');
    const result = await rules.evaluateRuleset('ruleset');
    expect(result.summary.totalActioned).toBe(1);
    expect(mockQueries.some(item => /INSERT INTO Notifications/.test(item.query))).toBe(true);
    expect(controls.assertAllowed).not.toHaveBeenCalled();
  });

  test('open grouped rules create PEMS work without the former undefined rule/taskId fallback', async () => {
    mockState.query = ruleQuery('create_group_task');
    const result = await rules.evaluateRuleset('ruleset');
    expect(result.summary.totalActioned).toBe(1);
    expect(pems.createInstance).toHaveBeenCalledWith(expect.objectContaining({ sourceRef: 'Price discrepancy' }));
    expect(mockQueries.some(item => /INSERT INTO Actions/.test(item.query))).toBe(false);
  });

  test('dry-run grouped rules remain read-only even while retired', async () => {
    mockState.control = { mode: 'RETIRED', epoch: 2 };
    mockState.query = ruleQuery('create_group_task');
    const result = await rules.evaluateRuleset('ruleset', { dryRun: true });
    expect(result.entries[0].status).toBe('dry_run');
    expect(result.summary.totalActioned).toBe(0);
    expect(pems.createInstance).not.toHaveBeenCalled();
    expect(mockQueries.some(item => /INSERT|UPDATE/.test(item.query))).toBe(false);
  });
});

describe('routine and standalone Actions recurrence', () => {
  test('direct routine generation cannot bypass paused admission or advance a cursor', async () => {
    mockState.control = { mode: 'DRAINING', epoch: 1 };
    await expect(recurrence.generateRoutineOccurrences(new Date())).rejects.toMatchObject({ code: 'TASKS_ADMISSION_PAUSED' });
    expect(mockQueries).toHaveLength(0);
    expect(pems.createInstance).not.toHaveBeenCalled();
  });

  test('control change during routine discovery prevents receipts and schedule advancement', async () => {
    mockState.query = async query => {
      if (query.includes('FROM PemsTaskTemplates')) {
        mockState.control = { mode: 'DRAINING', epoch: 1 };
        return [{ Id: 'template', RunDays: '1,2,3,4,5,6,0', DueTime: '18:00' }];
      }
      return [];
    };
    await expect(recurrence.generateRoutineOccurrences(new Date())).rejects.toMatchObject({ code: 'TASKS_ADMISSION_PAUSED' });
    expect(mockQueries.some(item => /INSERT|UPDATE/.test(item.query))).toBe(false);
  });

  test('objective recurrence retains its ownership while standalone tasks are paused', async () => {
    mockState.control = { mode: 'DRAINING', epoch: 1 };
    const base = { Status: 'COMPLETED', Title: 'Recurring work', Recurring: JSON.stringify({ enabled: true, nextOccurrence: '2020-01-01T00:00:00Z', frequency: 'DAILY' }) };
    const rows = [{ ...base, Id: 'standalone', KeyResultId: null }, { ...base, Id: 'objective', KeyResultId: 'kr-1', GoalId: 'goal-1' }];
    mockState.query = async (query, params) => query.includes('SELECT * FROM Actions') ? (params.id ? rows.filter(row => row.Id === params.id) : rows) : [];
    const result = await legacyRecurrence.processRecurringTasks();
    expect(result).toMatchObject({ created: 1, blocked: 1 });
    const inserts = mockQueries.filter(item => /INSERT INTO Actions/.test(item.query));
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params).toMatchObject({ KeyResultId: 'kr-1', GoalId: 'goal-1' });
    expect(inserts[0].query).not.toContain('ObjectiveId');
    expect(mockQueries.filter(item => /UPDATE Actions/.test(item.query)).map(item => item.params.id)).toEqual(['objective']);
  });

  test('overdue sends hold no SQL transaction and retain the scan epoch across a cutover', async () => {
    const rows = [
      { Id: 'first', Email: 'first@example.invalid' },
      { Id: 'second', Email: 'second@example.invalid' },
      { Id: 'objective', Email: 'objective@example.invalid', ObjectiveId: 'objective-1' },
    ];
    mockState.query = async () => rows;
    email.sendOverdueReminder.mockImplementationOnce(async () => {
      expect(mockState.activeTransactions).toBe(0);
      mockState.control = { mode: 'OPEN', epoch: 2 };
    });
    const result = await legacyRecurrence.checkAndNotifyOverdueTasks();
    expect(result).toEqual({ sent: 2, blocked: 1, failed: 0 });
    expect(email.sendOverdueReminder.mock.calls.map(call => call[1].Id)).toEqual(['first', 'objective']);
    expect(controls.withControl).not.toHaveBeenCalled();
    expect(controls.assertAllowed).toHaveBeenCalledWith('deliver', { force: true, expectedEpoch: 0, requireEpoch: true });
  });

  test('retired standalone reminders do not prevent Objective reminders', async () => {
    mockState.control = { mode: 'RETIRED', epoch: 1 };
    mockState.query = async () => [
      { Id: 'task', Email: 'task@example.invalid' },
      { Id: 'objective', Email: 'objective@example.invalid', KeyResultId: 'kr-1' },
    ];
    await expect(legacyRecurrence.checkAndNotifyOverdueTasks()).resolves.toEqual({ sent: 1, blocked: 1, failed: 0 });
    expect(email.sendOverdueReminder).toHaveBeenCalledTimes(1);
    expect(email.sendOverdueReminder.mock.calls[0][1].Id).toBe('objective');
  });
});

describe('task queue epochs and delivery', () => {
  test('shared startup does not start task consumers or task event delivery', () => {
    for (const key of Object.keys(mockProcessors)) delete mockProcessors[key];
    for (const key of Object.keys(mockHandlers)) delete mockHandlers[key];
    registerProcessors();
    registerEventHandlers();
    expect(mockProcessors[QUEUES.MARKET_SYNC]).toEqual(expect.any(Function));
    expect(mockProcessors[QUEUES.SLA_ESCALATION]).toBeUndefined();
    expect(mockProcessors[QUEUES.PEMS_NOTIFICATION]).toBeUndefined();
    expect(mockHandlers.login).toEqual(expect.any(Function));
    expect(mockHandlers.transition).toBeUndefined();
    registerTaskProcessors();
    registerTaskEventHandlers();
    expect(mockProcessors[QUEUES.SLA_ESCALATION]).toEqual(expect.any(Function));
    expect(mockHandlers.transition).toEqual(expect.any(Function));
  });

  test('missing control state fails a queued job for retry instead of marking it discarded', async () => {
    mockState.control = null;
    await expect(mockProcessors[QUEUES.PEMS_NOTIFICATION]({ data: { taskControlEpoch: 0 } })).rejects.toMatchObject({ code: 'TASKS_CONTROL_UNAVAILABLE' });
    expect(pems.createNotification).not.toHaveBeenCalled();
  });

  test('queued notification from an older epoch cannot insert or send after reopening', async () => {
    mockState.control = { mode: 'OPEN', epoch: 2 };
    const result = await mockProcessors[QUEUES.PEMS_NOTIFICATION]({ data: { taskControlEpoch: 0, taskInstanceId: 'task', userId: 'employee', type: 'TASK_ASSIGNED' } });
    expect(result).toEqual({ ok: false, blocked: true, code: 'TASKS_JOB_STALE' });
    expect(pems.createNotification).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  test('unversioned notification is allowed only in initial OPEN epoch zero', async () => {
    const data = { taskInstanceId: 'task', userId: 'employee', type: 'TASK_ASSIGNED' };
    await expect(mockProcessors[QUEUES.PEMS_NOTIFICATION]({ data })).resolves.toEqual({ ok: true });
    mockState.control = { mode: 'OPEN', epoch: 2 };
    await expect(mockProcessors[QUEUES.PEMS_NOTIFICATION]({ data })).resolves.toMatchObject({ blocked: true, code: 'TASKS_JOB_STALE' });
    expect(pems.createNotification).toHaveBeenCalledTimes(1);
    expect(pems.createNotification.mock.calls[0][1]).toBe(mockPool);
  });

  test('SLA consumer forwards the original epoch to the per-task transaction service', async () => {
    mockState.control = { mode: 'OPEN', epoch: 2 };
    await expect(mockProcessors[QUEUES.SLA_ESCALATION]({ data: { taskControlEpoch: 0 } })).resolves.toMatchObject({ blocked: true, code: 'TASKS_JOB_STALE' });
    expect(pems.checkEscalations).toHaveBeenCalledWith({ force: true, expectedEpoch: 0, requireEpoch: true });
  });

  test('new event epoch is retained and an old event is never given a fresh epoch', async () => {
    mockState.control = { mode: 'OPEN', epoch: 2 };
    await mockHandlers.transition({ taskInstanceId: 'task', toStatus: 'ASSIGNED', fromStatus: 'DRAFT', userId: 'employee', taskControlEpoch: 2 });
    expect(queue.add).toHaveBeenCalledWith(QUEUES.PEMS_NOTIFICATION, expect.objectContaining({ taskControlEpoch: 2 }));
    await mockHandlers.transition({ taskInstanceId: 'task', toStatus: 'ASSIGNED', fromStatus: 'DRAFT', userId: 'employee' });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  test.each(['RETIRED', 'OPEN'])('a %s transition during notification enqueue prevents the old socket event', async mode => {
    const emit = jest.fn();
    sockets.getIo.mockReturnValue({ to: () => ({ emit }) });
    queue.add.mockImplementationOnce(async () => {
      mockState.control = { mode, epoch: mode === 'RETIRED' ? 1 : 2 };
      return { id: 'queued' };
    });
    await mockHandlers.transition({ taskInstanceId: 'task', toStatus: 'ASSIGNED', fromStatus: 'DRAFT', userId: 'employee', taskControlEpoch: 0 });
    expect(queue.add).toHaveBeenCalledWith(QUEUES.PEMS_NOTIFICATION, expect.objectContaining({ taskControlEpoch: 0 }));
    expect(emit).not.toHaveBeenCalled();
    expect(sockets.getIo).not.toHaveBeenCalled();
    expect(controls.assertAllowed).toHaveBeenLastCalledWith('deliver', { force: true, expectedEpoch: 0, requireEpoch: true });
  });

  test('delivery waits for the provider promise and checks the same epoch immediately before send', async () => {
    mockState.query = async query => query.includes('FROM Users') ? [{ Email: 'test@example.invalid', FirstName: 'Employee' }] : [];
    let release;
    email.send.mockImplementationOnce(() => {
      expect(mockState.activeTransactions).toBe(0);
      expect(mockState.commits).toBe(1);
      return new Promise(resolve => { release = resolve; });
    });
    let settled = false;
    const sending = notifications.triggerNotification('TASK_ASSIGNED', { Id: 'task', Title: 'Task' }, 'employee', {}, { taskControlEpoch: 0 }).then(result => { settled = true; return result; });
    for (let index = 0; index < 30 && !release; index++) await Promise.resolve();
    expect(release).toBeDefined();
    expect(settled).toBe(false);
    expect(controls.assertAllowed).toHaveBeenCalledWith('deliver', expect.objectContaining({ force: true, expectedEpoch: 0, requireEpoch: true }));
    release();
    await expect(sending).resolves.toEqual({ success: true });
    expect(sockets.emitToUser).toHaveBeenCalledWith('employee', 'pems-notification', expect.objectContaining({ taskId: 'task' }));
    expect(controls.assertAllowed.mock.calls.every(call => !call[1]?.transaction)).toBe(true);
  });

  test('queued notification commits before email without retaining its outer transaction', async () => {
    process.env.PEMS_EMAIL_ENABLED = 'true';
    mockState.query = async query => {
      if (query.includes('FROM PemsTaskInstances')) return [{ Id: 'task', Title: 'Task' }];
      if (query.includes('FROM Users')) return [{ Email: 'test@example.invalid' }];
      return [];
    };
    email.send.mockImplementationOnce(async () => {
      expect(mockState.activeTransactions).toBe(0);
      expect(mockState.commits).toBe(1);
      expect(pems.createNotification).toHaveBeenCalledTimes(1);
    });
    await expect(mockProcessors[QUEUES.PEMS_NOTIFICATION]({ data: { taskControlEpoch: 0, taskInstanceId: 'task', userId: 'employee', type: 'TASK_ASSIGNED' } })).resolves.toEqual({ ok: true });
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(sockets.emitToUser).toHaveBeenCalledTimes(1);
    expect(controls.withControl).toHaveBeenCalledTimes(1);
  });

  test.each(['RETIRED', 'OPEN'])('a %s transition after notification commit blocks the original pre-send epoch', async mode => {
    mockState.query = async query => {
      if (query.includes('FROM Users')) {
        mockState.control = { mode, epoch: mode === 'RETIRED' ? 1 : 2 };
        return [{ Email: 'test@example.invalid' }];
      }
      return [];
    };
    await expect(notifications.triggerNotification('TASK_ASSIGNED', { Id: 'task' }, 'employee', {}, { taskControlEpoch: 0 })).rejects.toMatchObject({ code: 'TASKS_JOB_STALE' });
    expect(mockState.commits).toBe(1);
    expect(mockState.activeTransactions).toBe(0);
    expect(email.send).not.toHaveBeenCalled();
    expect(sockets.emitToUser).not.toHaveBeenCalled();
  });

  test('notification rollback never triggers email or socket delivery', async () => {
    mockState.commitError = new Error('Notification transaction did not commit');
    mockState.query = async query => query.includes('FROM Users') ? [{ Email: 'test@example.invalid' }] : [];
    await expect(notifications.triggerNotification('TASK_ASSIGNED', { Id: 'task' }, 'employee', {}, { taskControlEpoch: 0 })).resolves.toMatchObject({ success: false });
    expect(mockState).toMatchObject({ commits: 0, rollbacks: 1, activeTransactions: 0 });
    expect(email.send).not.toHaveBeenCalled();
    expect(sockets.emitToUser).not.toHaveBeenCalled();
    expect(mockQueries.some(item => /FROM Users/.test(item.query))).toBe(false);
  });

  test('queued notification rollback never triggers email or socket delivery', async () => {
    process.env.PEMS_EMAIL_ENABLED = 'true';
    mockState.commitError = new Error('Notification transaction did not commit');
    await expect(mockProcessors[QUEUES.PEMS_NOTIFICATION]({ data: { taskControlEpoch: 0, taskInstanceId: 'task', userId: 'employee', type: 'TASK_ASSIGNED' } })).rejects.toThrow('Notification transaction did not commit');
    expect(mockState).toMatchObject({ commits: 0, rollbacks: 1, activeTransactions: 0 });
    expect(email.send).not.toHaveBeenCalled();
    expect(sockets.emitToUser).not.toHaveBeenCalled();
    expect(mockQueries).toHaveLength(0);
  });

  test('direct retired delivery propagates the control failure and does not send', async () => {
    mockState.control = { mode: 'RETIRED', epoch: 1 };
    await expect(notifications.triggerNotification('TASK_ASSIGNED', { Id: 'task' }, 'employee', {}, { taskControlEpoch: 1 })).rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    expect(email.send).not.toHaveBeenCalled();
    expect(sockets.emitToUser).not.toHaveBeenCalled();
    expect(mockQueries).toHaveLength(0);
  });
});
