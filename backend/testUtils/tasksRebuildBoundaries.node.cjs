'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const actualControl = require('../services/taskRuntimeControl');

function load(relative, stubs = {}) {
  const filename = path.resolve(__dirname, relative);
  const entry = new Module(filename);
  const realRequire = Module.createRequire(filename);
  // These pre-R15 contract tests isolate the shared runtime gate; the real
  // independent legacy gate is exercised by the R15 SQL and policy suites.
  const compatibility={mode:'COMPATIBLE',epoch:0,installed:false};
  const legacy={assertAllowed:async()=>compatibility,assertWrite:async()=>compatibility,assertDelivery:async()=>compatibility,current:async()=>compatibility};
  entry.require = name => Object.hasOwn(stubs, name) ? stubs[name] : /(?:^|\/)legacyTaskAdmission$/.test(name) ? legacy : realRequire(name);
  entry._compile(fs.readFileSync(filename, 'utf8'), filename);
  return entry.exports;
}
const type = () => ({});
const sql = new Proxy({}, { get: () => type });
function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function control(mode = 'OPEN', epoch = 0) {
  const calls = [];
  return { ...actualControl, calls, enabled: () => true,
    async assertAllowed(operation, options = {}) {
      calls.push({ operation, options });
      return actualControl.assertState({ mode, epoch }, operation, options);
    } };
}
function requestPool(onQuery) {
  const queries = [];
  return { queries, request() {
    const inputs = {};
    return { input(key, kind, value) { inputs[key] = value; return this; }, async query(query) {
      queries.push({ query, inputs });
      return onQuery(query, inputs);
    } };
  } };
}
const silent = { error() {}, warn() {}, info() {}, debug() {} };
const req = body => ({ body, params: { id: 'task-1', sellerId: 'seller-1' }, query: {}, user: { id: 'admin-1', role: 'admin', assignedSellers: [] } });

function controller(relative, db, gate, extras = {}) {
  return load(relative, {
    '../services/taskRuntimeControl': gate,
    '../database/db': { sql, generateId: () => 'new-task', ...db },
    '../utils/taskAnalyzer': { analyzeMultiple: async () => ({ tasks: [{ title: 'Check stock', asinCode: 'B000000001', sellerId: 'seller-1' }], summary: { analyzed: 1 } }) },
    ...extras,
  });
}

test('paused legacy generation rejects before analysis or any database call', async () => {
  let analysis = 0, reads = 0;
  const svc = controller('../controllers/taskController.js', { getPool: async () => { reads++; } }, control('DRAINING'), {
    '../utils/taskAnalyzer': { analyzeMultiple: async () => { analysis++; } },
  });
  const res = response();
  await svc.generateTasks(req({ asinIds: ['asin-1'] }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'TASKS_ADMISSION_PAUSED');
  assert.equal(analysis, 0);
  assert.equal(reads, 0);
});

test('legacy Tasks and Actions creation rolls back as one unit on the second write', async () => {
  let committed = [], rolledBack = false;
  const pool = requestPool(async query => ({ recordset: /FROM Asins/.test(query) ? [{ Id: 'asin-1' }] : [] }));
  const db = { getPool: async () => pool, withTransaction: async callback => {
    const pending = [];
    const tx = requestPool(async query => {
      if (/INSERT INTO Actions/.test(query)) throw Object.assign(new Error('paused at persistence boundary'), { number: 52001 });
      if (/INSERT INTO Tasks/.test(query)) pending.push('Tasks');
      return { recordset: [], rowsAffected: [1] };
    });
    try { const result = await callback(tx); committed.push(...pending); return result; }
    catch (error) { rolledBack = true; throw error; }
  } };
  const svc = controller('../controllers/taskController.js', db, control());
  const res = response();
  await svc.generateTasks(req({ asinIds: ['asin-1'] }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'TASKS_ADMISSION_PAUSED');
  assert.equal(rolledBack, true);
  assert.deepEqual(committed, []);
});

test('seller task dual writes also roll back without logging success on control denial', async () => {
  const pool = requestPool(async () => ({ recordset: [{ Name: 'Seller' }] }));
  let committed = [], logs = 0;
  const svc = controller('../controllers/sellerAsinTrackerController.js', {
    getPool: async () => pool, withTransaction: async callback => {
      const pending = [];
      const tx = requestPool(async query => {
        if (/INSERT INTO Actions/.test(query)) throw Object.assign(new Error('retired'), { number: 52002 });
        if (/INSERT INTO Tasks/.test(query)) pending.push('Tasks');
        return { recordset: [] };
      });
      const result = await callback(tx); committed.push(...pending); return result;
    },
  }, control(), {
    '../services/systemLogService': { log: async () => { logs++; } },
    '../services/SystemLogService': { log: async () => { logs++; } },
    '../services/keepaService': {},
    '../services/marketDataSyncService': {},
  });
  const res = response();
  await svc.createSellerTask(req({ title: 'Inspect inventory' }), res);
  assert.equal(res.statusCode, 410);
  assert.deepEqual(committed, []);
  assert.equal(logs, 0);
});

test('retired legacy history remains readable but assignment and status writes are denied', async () => {
  const gate = control('RETIRED', 3);
  const pool = requestPool(async query => ({ recordset: /COUNT\(\*\) as total/.test(query) ? [{ total: 0 }] : [] }));
  const svc = controller('../controllers/taskController.js', { getPool: async () => pool }, gate);
  const history = response(); await svc.getTasks(req({}), history);
  assert.equal(history.statusCode, 200);
  assert.equal(history.body.success, true);
  const before = pool.queries.length;
  for (const name of ['updateTaskStatus', 'assignTask', 'deleteTask']) {
    const res = response(); await svc[name](req({ status: 'Completed', userId: 'worker' }), res);
    assert.equal(res.statusCode, 410);
    assert.equal(res.body.code, 'TASKS_RETIRED');
  }
  assert.equal(pool.queries.length, before);
});

test('DRAINING permits an existing task status update', async () => {
  const pool = requestPool(async () => ({ recordset: [], rowsAffected: [1] }));
  const svc = controller('../controllers/taskController.js', { getPool: async () => pool }, control('DRAINING', 1));
  const res = response(); await svc.updateTaskStatus(req({ status: 'In Progress' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(pool.queries.filter(row => /UPDATE Tasks/.test(row.query)).length, 1);
});

test('standalone AI task admission is denied before model generation', async () => {
  let modelCalls = 0;
  const svc = controller('../controllers/aiTaskController.js', { getPool: async () => { throw new Error('unexpected database access'); } }, control('RETIRED', 1), {
    '../services/aiTaskService': { generateEnrichedTask: async () => { modelCalls++; } },
  });
  const res = response(); await svc.createEnrichedTask(req({ intent: 'Inspect listing' }), res);
  assert.equal(res.statusCode, 410);
  assert.equal(modelCalls, 0);
});

test('objective-linked AI work remains outside the Tasks control boundary', async () => {
  const pool = requestPool(async () => ({ recordset: [] }));
  const svc = controller('../controllers/aiTaskController.js', { getPool: async () => pool }, control('RETIRED', 1), {
    '../services/aiTaskService': { generateEnrichedTask: async () => ({ title: 'Objective action', description: 'A real goal step', type: 'EXECUTION', priority: 'MEDIUM' }) },
    '../services/GoalProgressService': { calculateGoalProgress: async () => ({ Title: 'Goal', TargetValue: 10, CurrentValue: 2 }) },
  });
  const res = response(); await svc.createEnrichedTask(req({ intent: 'Improve goal', goalId: 'kr-1' }), res);
  assert.equal(res.statusCode, 201);
  assert.equal(pool.queries[0].inputs.KeyResultId, 'kr-1');
});

function pems(gate, database, extras = {}) {
  return load('../services/pems/pemsService.js', {
    '../taskRuntimeControl': gate,
    '../../database/db': { sql, generateId: () => 'new-task', ...database },
    '../../utils/logger': silent,
    '../eventBus': { EVENTS: {}, emit() {} },
    './eventStore': { EVENT_TYPES: {}, append: async () => {} },
    ...extras,
  });
}

test('canonical PEMS admission is checked inside the caller transaction before any insert', async () => {
  const gate = control('DRAINING', 1);
  const tx = requestPool(async () => { throw new Error('unexpected query'); });
  const svc = pems(gate, { getPool: async () => tx });
  await assert.rejects(svc.createInstance({ title: 'Task' }, { transaction: tx }), { code: 'TASKS_ADMISSION_PAUSED' });
  assert.equal(gate.calls[0].options.transaction, tx);
  assert.equal(tx.queries.length, 0);
});

test('retirement blocks direct exported PEMS writers even outside HTTP routes', async () => {
  const svc = pems(control('RETIRED', 2), { getPool: async () => { throw new Error('unexpected query'); } });
  for (const [name, args] of [['createTemplate', [{}]], ['updateTemplate', ['template', {}]], ['uploadEvidence', [{}]], ['completeActivity', ['activity', 'actor']], ['submitReview', [{}]], ['addComment', ['task', 'text', 'actor']], ['upsertAssignmentRules', ['template', {}]]]) {
    await assert.rejects(svc[name](...args), { code: 'TASKS_RETIRED' }, name);
  }
});

test('transition event carries the durable epoch read in its write transaction even with preflight disabled', async () => {
  const gate = control('OPEN', 8); gate.enabled = () => false;
  const tx = requestPool(async query => ({ recordset: /SELECT Status, AssignedTo/.test(query) ? [{ Status: 'ASSIGNED', AssignedTo: 'worker', SLAHours: 24, Title: 'Work' }] : [], rowsAffected: [1] }));
  const emitted = [];
  const svc = pems(gate, { getPool: async () => tx, withTransaction: async callback => callback(tx) }, {
    '../eventBus': { EVENTS: { TASK_TRANSITIONED: 'changed' }, emit: (name, payload) => emitted.push({ name, payload }) },
  });
  await svc.transitionStatus('task-1', 'ACCEPTED', 'worker', 'Worker', 'brand_manager');
  assert.equal(emitted[0].payload.taskControlEpoch, 8);
  const check = gate.calls.find(call => call.options.force);
  assert.equal(check.options.transaction, tx);
});

test('old queued SLA work is rejected before querying or updating tasks', async () => {
  const svc = pems(control('OPEN', 4), { getPool: async () => { throw new Error('unexpected database access'); } });
  await assert.rejects(svc.checkEscalations({ expectedEpoch: 1, requireEpoch: true, force: true }), { code: 'TASKS_JOB_STALE' });
});

function transitionHarness(options = {}) {
  const order = [], emitted = [], eventCalls = [], committedEvents = [];
  let committedStatus = options.initialStatus || 'ASSIGNED';
  let pendingStatus, pendingEvents;
  const tx = requestPool(async (query, inputs) => {
    if (/SELECT Status, AssignedTo/.test(query)) return { recordset: [{
      Status: pendingStatus, AssignedTo: 'worker', AssigneeName: 'Worker',
      ReviewerId: 'reviewer', ReviewerName: 'Reviewer', SellerId: null,
      SLAHours: 24, Title: 'Work', ViewDefinitionSnapshot: null,
    }] };
    if (/UPDATE PemsTaskInstances SET/.test(query) && inputs.status) pendingStatus = inputs.status;
    return { recordset: [], rowsAffected: [1] };
  });
  const svc = pems(control('OPEN', 8), {
    getPool: async () => tx,
    withTransaction: async callback => {
      pendingStatus = committedStatus;
      pendingEvents = [];
      order.push('begin');
      try {
        const result = await callback(tx);
        if (options.beforeCommit) await options.beforeCommit();
        if (options.failCommit) throw new Error('commit acknowledgement failed');
        committedStatus = pendingStatus;
        committedEvents.push(...pendingEvents);
        order.push('commit');
        return result;
      } catch (error) {
        pendingEvents = [];
        pendingStatus = committedStatus;
        order.push('rollback');
        throw error;
      }
    },
  }, {
    '../eventBus': { EVENTS: { TASK_TRANSITIONED: 'changed' }, emit(name, payload) {
      order.push(`emit:${payload.toStatus}`);
      emitted.push({ name, payload });
    } },
    './eventStore': { EVENT_TYPES: { TASK_UPDATED: 'updated' }, async append(...args) {
      eventCalls.push(args);
      assert.equal(args[4], tx, 'The durable event must share the business transaction.');
      if (options.failAppendAt === eventCalls.length) throw new Error('durable event write failed');
      pendingEvents.push(args);
    } },
  });
  return { svc, tx, order, emitted, eventCalls, committedEvents, status: () => committedStatus };
}

test('task transition dispatch waits until the owner commits the task and durable event', async () => {
  let releaseCommit, reachedCommit;
  const commitGate = new Promise(resolve => { releaseCommit = resolve; });
  const atCommit = new Promise(resolve => { reachedCommit = resolve; });
  const harness = transitionHarness({ beforeCommit: async () => { reachedCommit(); await commitGate; } });
  const pending = harness.svc.transitionStatus('task-1', 'ACCEPTED', 'worker', 'Worker', 'brand_manager');
  await atCommit;
  assert.equal(harness.status(), 'ASSIGNED');
  assert.equal(harness.committedEvents.length, 0);
  assert.equal(harness.emitted.length, 0, 'No queue/socket transition may escape before commit.');
  assert.equal(harness.eventCalls[0][2].taskControlEpoch, 8);
  releaseCommit();
  await pending;
  assert.equal(harness.status(), 'ACCEPTED');
  assert.equal(harness.committedEvents.length, 1);
  assert.deepEqual(harness.order, ['begin', 'commit', 'emit:ACCEPTED']);
});

test('failed commit discards deferred transition effects and a retry emits only its own committed event', async () => {
  const options = { failCommit: true };
  const harness = transitionHarness(options);
  await assert.rejects(() => harness.svc.transitionStatus('task-1', 'ACCEPTED', 'worker', 'Worker', 'brand_manager'), /commit acknowledgement failed/);
  assert.equal(harness.status(), 'ASSIGNED');
  assert.equal(harness.committedEvents.length, 0);
  assert.equal(harness.emitted.length, 0);
  options.failCommit = false;
  await harness.svc.transitionStatus('task-1', 'ACCEPTED', 'worker', 'Worker', 'brand_manager');
  assert.deepEqual(harness.order, ['begin', 'rollback', 'begin', 'commit', 'emit:ACCEPTED']);
  assert.equal(harness.emitted.length, 1);
});

test('durable transition append failure rolls back the task and prevents external dispatch', async () => {
  const harness = transitionHarness({ failAppendAt: 1 });
  await assert.rejects(() => harness.svc.transitionStatus('task-1', 'ACCEPTED', 'worker', 'Worker', 'brand_manager'), /durable event write failed/);
  assert.equal(harness.status(), 'ASSIGNED');
  assert.equal(harness.committedEvents.length, 0);
  assert.equal(harness.emitted.length, 0);
  assert.deepEqual(harness.order, ['begin', 'rollback']);
});

test('two-step review rolls back its first transition event if the final decision event fails', async () => {
  const harness = transitionHarness({ initialStatus: 'SUBMITTED', failAppendAt: 2 });
  await assert.rejects(() => harness.svc.submitReviewAndTransition({
    taskInstanceId: 'task-1', decision: 'REJECT', feedback: 'Correct the missing evidence',
  }, { id: 'reviewer', name: 'Reviewer', role: 'admin', user: { Id: 'reviewer', role: { name: 'admin' } } }), /durable event write failed/);
  assert.equal(harness.eventCalls.length, 2);
  assert.equal(harness.status(), 'SUBMITTED');
  assert.equal(harness.committedEvents.length, 0);
  assert.equal(harness.emitted.length, 0, 'UNDER_REVIEW must not escape when the enclosing review rolls back.');
  assert.deepEqual(harness.order, ['begin', 'rollback']);
});

test('caller-owned transition records its event in the supplied transaction without premature dispatch', async () => {
  const tx = requestPool(async query => ({ recordset: /SELECT Status, AssignedTo/.test(query)
    ? [{ Status: 'ASSIGNED', AssignedTo: 'worker', SLAHours: 24, Title: 'Work' }] : [], rowsAffected: [1] }));
  const emitted = [], durableEvents = [];
  const svc = pems(control('OPEN', 2), {
    getPool: async () => tx,
    withTransaction: async () => assert.fail('A caller transaction must not be nested or independently committed.'),
  }, {
    '../eventBus': { EVENTS: { TASK_TRANSITIONED: 'changed' }, emit: (...args) => emitted.push(args) },
    './eventStore': { EVENT_TYPES: {}, append: async (...args) => durableEvents.push(args) },
  });
  await svc.transitionStatus('task-1', 'ACCEPTED', 'worker', 'Worker', 'brand_manager', undefined, tx);
  assert.equal(durableEvents.length, 1);
  assert.equal(durableEvents[0][4], tx);
  assert.equal(emitted.length, 0);
});

test('eventStore append uses the caller transaction and never retries a duplicate in a separate transaction', async () => {
  let ownTransactions = 0, failInsert = false, insertAttempts = 0;
  const tx = requestPool(async query => {
    if (/MAX\(Version\)/.test(query)) return { recordset: [{ nextVersion: 4 }] };
    insertAttempts++;
    if (failInsert) throw Object.assign(new Error('duplicate event'), { number: 2627 });
    return { rowsAffected: [1] };
  });
  const store = load('../services/pems/eventStore.js', {
    '../../database/db': { sql, generateId: () => 'event-1', getPool: async () => tx,
      withTransaction: async callback => { ownTransactions++; return callback(tx); } },
    '../eventBus': {}, '../../utils/logger': silent,
    '../cacheService': { key: (...parts) => parts.join(':'), del: async () => {} },
  });
  assert.deepEqual(await store.append('TASK_ACCEPTED', 'task-1', {}, 0, tx), { id: 'event-1', version: 4 });
  assert.equal(ownTransactions, 0);
  failInsert = true;
  await assert.rejects(() => store.append('TASK_ACCEPTED', 'task-1', {}, 0, tx), { number: 2627 });
  assert.equal(insertAttempts, 2);
  assert.equal(ownTransactions, 0);
});

test('SLA event persistence failure rolls back the status change before any notification or dedup marker', async () => {
  const task = { Id: 'task-1', AssignedTo: 'worker', DueDate: '2020-01-01T00:00:00Z',
    SLAHours: 24, SLAStatus: 'WITHIN_SLA', Status: 'IN_PROGRESS', Title: 'Overdue work' };
  const pool = requestPool(async (_query, inputs) => ({ recordset: inputs.offset === 0 ? [task] : [] }));
  const gate = control('OPEN', 3);
  const writes = [], committed = [];
  let rolledBack = false, appendTransaction;
  const tx = requestPool(async query => { writes.push(query); return { rowsAffected: [1] }; });
  gate.withControl = async (operation, callback, options) => {
    await gate.assertAllowed(operation, options);
    try {
      const result = await callback(tx, { mode: 'OPEN', epoch: 3 });
      committed.push(...writes);
      return result;
    } catch (error) { rolledBack = true; throw error; }
  };
  const svc = pems(gate, { getPool: async () => pool }, {
    './eventStore': { EVENT_TYPES: { SLA_UPDATED: 'sla' }, async append(_type, _task, _data, _attempt, transaction) {
      appendTransaction = transaction;
      throw new Error('SLA durable event unavailable');
    } },
  });
  await assert.rejects(() => svc.checkEscalations({ expectedEpoch: 3, requireEpoch: true }), /SLA durable event unavailable/);
  assert.equal(appendTransaction, tx);
  assert.equal(rolledBack, true);
  assert.equal(committed.length, 0);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /SET SLAStatus/);
  assert.ok(!writes.some(query => /PemsNotifications|LastSlaWarningAt|LastSlaBreachAt/.test(query)));
});
