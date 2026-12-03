'use strict';

// R1 is a module-wide operational fence, not a new task engine or an
// authorization grant. All callers must retain their existing scope checks.
const MODES = Object.freeze(['OPEN', 'DRAINING', 'RETIRED']);
const OPERATIONS = Object.freeze(['admit', 'write', 'deliver']);
const enabled = () => process.env.TASKS_RUNTIME_CONTROL_ENABLED === 'true';
const error = (code, message, status) => Object.assign(new Error(message), { code, status });
const SQL_ERRORS = Object.freeze({
  53701: ['TASKS_LEGACY_ADMISSION_PAUSED','Legacy task admission is paused.',409],
  53702: ['TASKS_LEGACY_TRANSITION_CONFLICT','Legacy cutover transition conflicts with recorded evidence.',409],
  53703: ['TASKS_LEGACY_CONTROL_UNAVAILABLE','Legacy cutover control unavailable.',503],
  53704: ['TASKS_LEGACY_OPEN_WORK','Unresolved legacy work blocks archival.',409],
  53705: ['TASKS_LEGACY_ARCHIVED','Legacy task history is read-only.',410],
  52001: ['TASKS_ADMISSION_PAUSED', 'New task admission is paused.', 409],
  52002: ['TASKS_RETIRED', 'Task writes are retired. Historical records remain available.', 410],
  52003: ['TASKS_CONTROL_UNAVAILABLE', 'Task runtime controls are unavailable.', 503],
  52004: ['TASKS_JOB_STALE', 'Task control revision changed. Refresh before retrying.', 409],
});

function normalizeError(err) {
  if (String(err?.code || '').startsWith('TASKS_')) return err;
  const candidates = [err, ...(err?.precedingErrors || []), err?.originalError?.info];
  for (const candidate of candidates) {
    const spec = SQL_ERRORS[candidate?.number];
    if (spec) return Object.assign(error(...spec), { cause: err });
  }
  return err;
}

function isControlError(err) {
  return ['TASKS_ADMISSION_PAUSED', 'TASKS_RETIRED', 'TASKS_JOB_STALE',
    'TASKS_CONTROL_UNAVAILABLE','TASKS_LEGACY_ADMISSION_PAUSED','TASKS_LEGACY_TRANSITION_CONFLICT','TASKS_LEGACY_CONTROL_UNAVAILABLE','TASKS_LEGACY_OPEN_WORK','TASKS_LEGACY_ARCHIVED'].includes(normalizeError(err)?.code);
}

function validateEpoch(epoch, code = 'TASKS_JOB_STALE') {
  if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch > 2147483647) {
    throw error(code, 'A nonnegative task control revision is required.', 409);
  }
}

function assertState(state, operation, options = {}) {
  if (!OPERATIONS.includes(operation)) throw new TypeError('Unsupported task control operation.');
  if (!state || !MODES.includes(state.mode) || !Number.isSafeInteger(state.epoch) || state.epoch < 0) {
    throw error('TASKS_CONTROL_UNAVAILABLE', 'Task runtime controls are unavailable.', 503);
  }
  const { expectedEpoch, requireEpoch = false } = options;
  if (expectedEpoch !== undefined && expectedEpoch !== null) {
    validateEpoch(expectedEpoch);
    if (expectedEpoch !== state.epoch) {
      throw error('TASKS_JOB_STALE', 'Task work belongs to an obsolete control revision.', 409);
    }
  } else if (requireEpoch && !(state.mode === 'OPEN' && state.epoch === 0)) {
    // Only pre-R1 work in the initial state may omit an epoch. Reopening must
    // never revive an old queue entry that was admitted before retirement.
    throw error('TASKS_JOB_STALE', 'Unversioned task work cannot run after a control transition.', 409);
  }
  if (state.mode === 'RETIRED') {
    throw error('TASKS_RETIRED', 'Task writes are retired. Historical records remain available.', 410);
  }
  if (operation === 'admit' && state.mode !== 'OPEN') {
    throw error('TASKS_ADMISSION_PAUSED', 'New task admission is paused.', 409);
  }
  return state;
}

// Dependency injection keeps the contract tests independent of live credentials.
// Production dependencies are loaded only when a database operation is needed.
function makeControl(dependencies = {}) {
  const isEnabled = dependencies.isEnabled || enabled;
  const database = () => dependencies.getPool && dependencies.sql
    ? dependencies : require('../database/db');

  async function currentState(options = {}) {
    if (!options.force && !isEnabled()) return { mode: 'OPEN', epoch: 0 };
    try {
      const connection = options.transaction || await database().getPool();
      const result = await connection.request().query(`
        SELECT Mode, Epoch FROM dbo.TasksRuntimeControl WITH (HOLDLOCK)
        WHERE ControlId = 1;
      `);
      const row = result.recordset?.[0];
      const state = { mode: row?.Mode, epoch: row?.Epoch };
      if (!MODES.includes(state.mode) || !Number.isSafeInteger(state.epoch) || state.epoch < 0) {
        throw error('TASKS_CONTROL_UNAVAILABLE', 'Task runtime controls are unavailable.', 503);
      }
      return state;
    } catch (err) {
      if (isControlError(err)) throw normalizeError(err);
      // Missing migration, missing singleton and database failure all fail
      // closed. Never silently invent OPEN after durable controls were requested.
      throw Object.assign(error('TASKS_CONTROL_UNAVAILABLE', 'Task runtime controls are unavailable.', 503), { cause: err });
    }
  }

  async function assertAllowed(operation = 'write', options = {}) {
    return assertState(await currentState(options), operation, options);
  }

  async function withControl(operation, callback, options = {}) {
    if (typeof callback !== 'function') throw new TypeError('Task control callback is required.');
    if (options.transaction) {
      const token = await assertAllowed(operation, options);
      return callback(options.transaction, token);
    }
    const { sql, getPool } = database();
    const tx = new sql.Transaction(await getPool());
    await tx.begin();
    try {
      const token = await assertAllowed(operation, { ...options, transaction: tx });
      const result = await callback(tx, token);
      await tx.commit();
      return result;
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw normalizeError(err);
    }
  }

  async function transition({ mode, expectedEpoch, actor, reason } = {}) {
    if (!MODES.includes(mode)) throw new TypeError('Mode must be OPEN, DRAINING or RETIRED.');
    validateEpoch(expectedEpoch);
    if (typeof actor !== 'string' || !actor.trim() || actor.length > 200) {
      throw new TypeError('An operator identity of 1 to 200 characters is required.');
    }
    if (typeof reason !== 'string' || reason.trim().length < 5 || reason.length > 1000) {
      throw new TypeError('A reason of 5 to 1000 characters is required.');
    }
    const { sql, getPool } = database();
    const tx = new sql.Transaction(await getPool());
    await tx.begin();
    try {
      const result = await tx.request()
        .input('mode', sql.VarChar(12), mode)
        .input('epoch', sql.Int, expectedEpoch)
        .input('actor', sql.NVarChar(200), actor.trim())
        .input('reason', sql.NVarChar(1000), reason.trim())
        .query(`
          DECLARE @currentMode varchar(12), @currentEpoch int;
          SELECT @currentMode = Mode, @currentEpoch = Epoch
          FROM dbo.TasksRuntimeControl WITH (UPDLOCK, HOLDLOCK) WHERE ControlId = 1;
          IF @currentMode IS NULL THROW 52003, 'Task runtime controls are unavailable.', 1;
          IF @currentEpoch <> @epoch THROW 52004, 'Task control revision changed.', 1;
          IF @currentMode <> @mode BEGIN
            IF @currentEpoch = 2147483647 THROW 52003, 'Task control revision exhausted.', 1;
            UPDATE dbo.TasksRuntimeControl SET Mode = @mode, Epoch = Epoch + 1,
              UpdatedBy = @actor, Reason = @reason, UpdatedAtUtc = SYSUTCDATETIME()
            WHERE ControlId = 1;
          END;
          SELECT Mode, Epoch FROM dbo.TasksRuntimeControl WHERE ControlId = 1;
        `);
      const row = result.recordset?.[0];
      if (!row) throw error('TASKS_CONTROL_UNAVAILABLE', 'Task runtime controls are unavailable.', 503);
      await tx.commit();
      return { mode: row.Mode, epoch: row.Epoch };
    } catch (err) {
      await tx.rollback().catch(() => {});
      const normalized = normalizeError(err);
      if (isControlError(normalized)) throw normalized;
      throw Object.assign(error('TASKS_CONTROL_UNAVAILABLE', 'Task control transition could not commit.', 503), { cause: err });
    }
  }

  return { currentState, assertAllowed, withControl, transition };
}

module.exports = { MODES, OPERATIONS, enabled, makeControl, assertState,
  normalizeError, isControlError, ...makeControl() };
