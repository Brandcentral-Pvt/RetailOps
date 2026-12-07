'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const startup = require('../services/taskRuntimeStartup');
const { TABLES: canonicalTables } = require('../migrations/121_tasks_canonical_contracts');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let index = 0; index < 8; index++) await Promise.resolve(); };
function logger() {
  const messages = [];
  const result = { messages, info: (...args) => messages.push(args), error: (...args) => messages.push(args), warn: (...args) => messages.push(args) };
  result.service = () => result;
  return result;
}

test('task registration waits for event-store creation and migrations while shared startup remains independent', async () => {
  const events = ['shared-queues', 'shared-schedules'];
  const eventStore = deferred(), migrations = deferred();
  const process = startup.initialize({
    ensureEventStore: async () => { events.push('event-store'); await eventStore.promise; },
    runMigrations: async () => { events.push('migrations'); return migrations.promise; },
    inspect: async () => { events.push('inspect'); return { ready: true, mode: 'OPEN', epoch: 0 }; },
    onReady: () => events.push('task-workers'), logger: logger(),
  });
  await flush();
  assert.deepEqual(events, ['shared-queues', 'shared-schedules', 'event-store']);
  eventStore.resolve();
  await flush();
  assert.equal(events.at(-1), 'migrations');
  assert.ok(!events.includes('task-workers'));
  migrations.resolve({ applied: 1 });
  assert.deepEqual(await process.migrationStartup, { applied: 1 });
  assert.deepEqual(await process.taskStartup, { ready: true, mode: 'OPEN', epoch: 0 });
  assert.deepEqual(events.slice(-3), ['migrations', 'inspect', 'task-workers']);
});

test('event-store failure still attempts unrelated migrations and leaves unready task queues dormant', async () => {
  let migrated = false, started = false;
  const process = startup.initialize({
    ensureEventStore: async () => { throw new Error('unavailable'); },
    runMigrations: async () => { migrated = true; return { failed: 1 }; },
    inspect: async () => ({ ready: false, code: 'TASKS_CONTROL_UNAVAILABLE', missing: ['PemsTaskEvents'] }),
    onReady: () => { started = true; }, logger: logger(),
  });
  assert.deepEqual(await process.migrationStartup, { failed: 1 });
  assert.equal((await process.taskStartup).ready, false);
  assert.equal(migrated, true);
  assert.equal(started, false);
});

test('an uncaught migration failure cannot register task consumers', async () => {
  let started = false, inspected = false;
  const process = startup.initialize({
    ensureEventStore: async () => {},
    runMigrations: async () => { throw new Error('database unavailable'); },
    inspect: async () => { inspected = true; return { ready: true }; },
    onReady: () => { started = true; }, logger: logger(),
  });
  await assert.rejects(process.migrationStartup, /database unavailable/);
  assert.deepEqual(await process.taskStartup, { ready: false, code: 'TASKS_CONTROL_UNAVAILABLE' });
  assert.equal(inspected, false);
  assert.equal(started, false);
});

function readinessFixture() {
  const tableNames = [...new Set([...startup.REQUIRED_TABLES, ...startup.GUARDED_TABLES, 'SchemaMigrations'])];
  const rows = tableNames.map(Name => ({ Kind: 'table', Name }));
  for (const ParentName of startup.GUARDED_TABLES) rows.push({ Kind: 'trigger', ParentName, Name: `TR_TasksControl_${ParentName}`, Disabled: false });
  rows.push({ Kind: 'trigger', ParentName: 'TasksRuntimeControl', Name: 'TR_TasksRuntimeControl_Transition', Disabled: false });
  rows.push({ Kind: 'trigger', ParentName: 'TasksRuntimeControlAudit', Name: 'TR_TasksRuntimeControlAudit_Immutable', Disabled: false });
  const fixture = { rows, receipt: true, stateReads: 0, state: { mode: 'OPEN', epoch: 3 } };
  fixture.database = {
    sql: { NVarChar: size => size },
    getPool: async () => ({ request() { return {
      input(name, _type, value) { assert.equal(name, 'migration'); assert.equal(value, startup.CONTROL_MIGRATION); return this; },
      async query(statement) { return { recordset: statement.includes('FROM dbo.SchemaMigrations') ? (fixture.receipt ? [{ Name: startup.CONTROL_MIGRATION }] : []) : fixture.rows }; },
    }; } }),
  };
  fixture.controls = { currentState: async options => {
    assert.deepEqual(options, { force: true });
    fixture.stateReads++;
    if (fixture.stateFailure) throw new Error('control unavailable');
    return fixture.state;
  } };
  return fixture;
}

test('readiness verifies the receipt, live guards and forced control state even after reopening or retirement', async () => {
  const fixture = readinessFixture();
  assert.deepEqual(await startup.inspectReadiness(fixture), { ready: true, mode: 'OPEN', epoch: 3 });
  fixture.state = { mode: 'RETIRED', epoch: 4 };
  assert.deepEqual(await startup.inspectReadiness(fixture), { ready: true, mode: 'RETIRED', epoch: 4 });
  assert.equal(fixture.stateReads, 2);
});

test('the deployed task runtime remains ready when additive canonical tables are absent', async () => {
  const fixture = readinessFixture();
  fixture.rows = fixture.rows.filter(row => !canonicalTables.includes(row.Name) && !canonicalTables.includes(row.ParentName));
  assert.deepEqual(await startup.inspectReadiness(fixture), { ready: true, mode: 'OPEN', epoch: 3 });
  assert.equal(fixture.stateReads, 1);
});

test('every present canonical table requires its enabled runtime guard', async () => {
  for (const table of canonicalTables) {
    const fixture = readinessFixture();
    fixture.rows.find(row => row.Name === `TR_TasksControl_${table}`).Disabled = true;
    assert.deepEqual(await startup.inspectReadiness(fixture), {
      ready: false, code: 'TASKS_CONTROL_UNAVAILABLE', missing: [`TR_TasksControl_${table}`],
    });
    assert.equal(fixture.stateReads, 0);
  }
});

test('missing event table, disabled/misattached guards and absent receipt keep task workers unready', async () => {
  const mutations = [
    fixture => { fixture.rows = fixture.rows.filter(row => !(row.Kind === 'table' && row.Name === 'PemsTaskEvents')); },
    fixture => { fixture.rows.find(row => row.Name === 'TR_TasksControl_PemsTaskEvents').Disabled = true; },
    fixture => { fixture.rows.find(row => row.Name === 'TR_TasksControl_Actions').ParentName = 'OtherTable'; },
    fixture => { fixture.rows = fixture.rows.filter(row => row.Name !== 'TR_TasksRuntimeControlAudit_Immutable'); },
    fixture => { fixture.receipt = false; },
    fixture => { fixture.rows = fixture.rows.filter(row => row.Name !== 'SchemaMigrations'); },
  ];
  for (const mutate of mutations) {
    const fixture = readinessFixture();
    mutate(fixture);
    const result = await startup.inspectReadiness(fixture);
    assert.equal(result.ready, false);
    assert.equal(result.code, 'TASKS_CONTROL_UNAVAILABLE');
    assert.ok(result.missing.length);
    assert.equal(fixture.stateReads, 0);
  }
});

test('a missing control singleton or failed database cannot become ready', async () => {
  const fixture = readinessFixture();
  fixture.stateFailure = true;
  assert.deepEqual(await startup.inspectReadiness(fixture), { ready: false, code: 'TASKS_CONTROL_UNAVAILABLE' });
  fixture.database.getPool = async () => { throw new Error('private connection detail'); };
  assert.deepEqual(await startup.inspectReadiness(fixture), { ready: false, code: 'TASKS_CONTROL_UNAVAILABLE' });
});

function load(relative, stubs) {
  const filename = path.resolve(__dirname, relative);
  const entry = new Module(filename);
  entry.require = name => {
    assert.ok(Object.hasOwn(stubs, name), `Unexpected dependency ${name}`);
    return stubs[name];
  };
  entry._compile(fs.readFileSync(filename, 'utf8'), filename);
  return entry.exports;
}

test('shared queues and event handlers register without consuming task work', () => {
  const names = ['MARKET_SYNC', 'KEEPA_SYNC', 'PIPELINE_RUN', 'AUTO_TAG', 'SLA_ESCALATION', 'PEMS_NOTIFICATION', 'WEBHOOK_DELIVERY'];
  const QUEUES = Object.fromEntries(names.map(name => [name, name]));
  const registered = [];
  const processors = load('../jobs/processors.js', {
    '../services/queueService': { get: name => ({ process: () => registered.push(name) }) },
    './queueDefinitions': { QUEUES }, '../utils/logger': logger(), '../services/taskRuntimeControl': {},
  });
  processors.registerProcessors();
  assert.deepEqual(registered.sort(), ['AUTO_TAG', 'KEEPA_SYNC', 'MARKET_SYNC', 'PIPELINE_RUN', 'WEBHOOK_DELIVERY']);
  processors.registerTaskProcessors();
  assert.deepEqual(registered.slice(-2), ['SLA_ESCALATION', 'PEMS_NOTIFICATION']);

  const events = ['TASK_TRANSITIONED', 'TASK_APPROVED', 'SLA_BREACHED', 'PIPELINE_COMPLETED', 'USER_LOGIN', 'PERMISSION_DENIED'];
  const listeners = [];
  const handlers = load('../jobs/eventHandlers.js', {
    '../services/eventBus': { EVENTS: Object.fromEntries(events.map(name => [name, name])), on: name => listeners.push(name) },
    '../services/queueService': {}, './queueDefinitions': { QUEUES }, '../utils/logger': logger(),
    '../services/cacheService': {}, '../services/taskRuntimeControl': {},
  });
  handlers.registerEventHandlers();
  assert.deepEqual(listeners, ['PIPELINE_COMPLETED', 'USER_LOGIN', 'PERMISSION_DENIED']);
  handlers.registerTaskEventHandlers();
  assert.deepEqual(listeners.slice(-3), ['TASK_TRANSITIONED', 'TASK_APPROVED', 'SLA_BREACHED']);
});

test('shared schedules start before readiness; task timers require explicit enable and reschedule without duplication', async () => {
  const timers = [];
  let retired = false;
  const pool = { request: () => ({ query: async () => ({ recordset: [] }) }) };
  const scheduler = load('../services/schedulerService.js', {
    'node-cron': { schedule(expression, callback, options) { const timer = { expression, callback, options, stopped: false, stop() { this.stopped = true; } }; timers.push(timer); return timer; } },
    '../database/db': { getPool: async () => pool, sql: {}, generateId() {}, executeWithRetry() {} },
    './sellerScrapeAdmission': {}, '../controllers/sellerAsinTrackerController': {}, './autoTagService': {},
    './sellerSecurity': { marketplaceSql: alias => alias+'.Marketplace' },
    '../utils/logger': logger(), './WebhookService': {}, './queueService': {}, './creatorsApiRateGate': {},
    '../jobs/queueDefinitions': { QUEUES: {} }, './taskRuntimeControl': {}, './syncTracker': {},
    './tasks/r20Retirement': { enabled: () => retired },
  });
  await scheduler.scheduleJobs();
  assert.ok(scheduler.jobs.ageTagRefresh);
  assert.ok(scheduler.jobs.playwrightScraperSync);
  assert.equal(scheduler.jobs.pemsRecurrence, undefined);
  assert.equal(scheduler.jobs.pemsSlaEscalation, undefined);
  await scheduler.reschedule();
  assert.equal(scheduler.jobs.pemsRecurrence, undefined);
  scheduler.enableTaskSchedules();
  const original = [scheduler.jobs.pemsRecurrence, scheduler.jobs.pemsSlaEscalation];
  assert.deepEqual(original.map(timer => timer.expression), ['0 * * * *', '*/30 * * * *']);
  await scheduler.reschedule();
  assert.ok(original.every(timer => timer.stopped));
  assert.notEqual(scheduler.jobs.pemsRecurrence, original[0]);
  assert.notEqual(scheduler.jobs.pemsSlaEscalation, original[1]);
  assert.equal(timers.filter(timer => !timer.stopped && ['0 * * * *', '*/30 * * * *'].includes(timer.expression)).length, 2);
  const retiring = [scheduler.jobs.pemsRecurrence, scheduler.jobs.pemsSlaEscalation];
  retired = true;
  await scheduler.reschedule();
  assert.ok(retiring.every(timer => timer.stopped));
  assert.equal(scheduler.jobs.pemsRecurrence, undefined);
  assert.equal(scheduler.jobs.pemsSlaEscalation, undefined);
  assert.ok(scheduler.jobs.ageTagRefresh);
  assert.ok(scheduler.jobs.playwrightScraperSync);
  scheduler.enableTaskSchedules();
  assert.equal(scheduler.jobs.pemsRecurrence, undefined);
  assert.equal(scheduler.jobs.pemsSlaEscalation, undefined);
});
