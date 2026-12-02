'use strict';

const { WRITE_TABLES } = require('../migrations/120_tasks_runtime_control');
const { WRITE_TABLES: CANONICAL_WRITE_TABLES } = require('../migrations/121_tasks_canonical_contracts');
const { WRITE_TABLES: STUDIO_WRITE_TABLES } = require('../migrations/122_tasks_workbook_import');

const CONTROL_MIGRATION = '120_tasks_runtime_control.js';
const REQUIRED_TABLES = Object.freeze([
  'PemsTaskInstances', 'PemsTaskTemplates', 'PemsTaskEvents',
  'TasksRuntimeControl', 'TasksRuntimeControlAudit',
]);
const GUARDED_TABLES = Object.freeze([...new Set([
  ...WRITE_TABLES, ...CANONICAL_WRITE_TABLES, ...STUDIO_WRITE_TABLES, 'PemsTaskInstances', 'PemsTaskTemplates',
  'PemsRecurrenceLog', 'PemsNotifications', 'Tasks', 'Actions',
])]);

// The migration receipt alone cannot prove that a runtime-created table has
// its guard. Inspect the live parent/trigger relationship before consuming any
// queued task work. Optional canonical tables must be guarded when present;
// their absence does not disable the already deployed task runtime. New core
// APIs separately require their complete schema and migration receipt.
// Shared queues and schedules do not depend on this check.
async function inspectReadiness(dependencies = {}) {
  try {
    const database = dependencies.database || require('../database/db');
    const controls = dependencies.controls || require('./taskRuntimeControl');
    const pool = await database.getPool();
    const catalog = await pool.request().query(`
      SELECT 'table' AS Kind, t.name AS Name, CAST(NULL AS nvarchar(128)) AS ParentName,
        CAST(0 AS bit) AS Disabled
      FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name='dbo'
      UNION ALL
      SELECT 'trigger', tr.name, t.name, tr.is_disabled
      FROM sys.triggers tr JOIN sys.tables t ON t.object_id=tr.parent_id
      JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name='dbo';
    `);
    const tables = new Set(catalog.recordset.filter(row => row.Kind === 'table').map(row => row.Name));
    const triggers = new Set(catalog.recordset
      .filter(row => row.Kind === 'trigger' && !row.Disabled)
      .map(row => `${row.ParentName}:${row.Name}`));
    const missing = REQUIRED_TABLES.filter(table => !tables.has(table));
    for (const table of GUARDED_TABLES) {
      if (tables.has(table) && !triggers.has(`${table}:TR_TasksControl_${table}`)) {
        missing.push(`TR_TasksControl_${table}`);
      }
    }
    for (const [table, trigger] of [
      ['TasksRuntimeControl', 'TR_TasksRuntimeControl_Transition'],
      ['TasksRuntimeControlAudit', 'TR_TasksRuntimeControlAudit_Immutable'],
    ]) {
      if (!triggers.has(`${table}:${trigger}`)) missing.push(trigger);
    }
    if (!tables.has('SchemaMigrations')) missing.push(CONTROL_MIGRATION);
    else {
      const receipt = await pool.request()
        .input('migration', database.sql.NVarChar(200), CONTROL_MIGRATION)
        .query('SELECT Name FROM dbo.SchemaMigrations WHERE Name=@migration;');
      if (!receipt.recordset.length) missing.push(CONTROL_MIGRATION);
    }
    if (missing.length) return { ready: false, code: 'TASKS_CONTROL_UNAVAILABLE', missing };
    const state = await controls.currentState({ force: true });
    return { ready: true, mode: state.mode, epoch: state.epoch };
  } catch (_) {
    return { ready: false, code: 'TASKS_CONTROL_UNAVAILABLE' };
  }
}

function initialize({ ensureEventStore, runMigrations, onReady, inspect = inspectReadiness, logger } = {}) {
  if (![ensureEventStore, runMigrations, onReady, inspect].every(fn => typeof fn === 'function')) {
    throw new TypeError('Task startup requires event-store, migration, readiness and registration callbacks.');
  }
  const log = logger || require('../utils/logger');
  // A failed event-store check must not stop unrelated migrations. Readiness
  // below still verifies its table and guard before starting task consumers.
  const migrationStartup = Promise.resolve().then(ensureEventStore).catch(() => {
    log.error('Task event-store startup check failed; task workers require verified readiness.');
  }).then(runMigrations);
  const taskStartup = migrationStartup.then(() => inspect()).then(async state => {
    if (!state.ready) {
      log.error('Task workers not started; runtime control schema is not ready.', state);
      return state;
    }
    await onReady();
    log.info('Task runtime schema verified; task workers started.', { mode: state.mode, epoch: state.epoch });
    return state;
  }).catch(() => {
    const state = { ready: false, code: 'TASKS_CONTROL_UNAVAILABLE' };
    log.error('Task workers not started; runtime startup failed.', state);
    return state;
  });
  return { migrationStartup, taskStartup };
}

module.exports = { CONTROL_MIGRATION, REQUIRED_TABLES, GUARDED_TABLES, inspectReadiness, initialize };
