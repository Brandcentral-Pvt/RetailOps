'use strict';

const contracts = require('./canonicalContracts');
const runtime = require('../taskRuntimeControl');
const { TABLES, INTEGRITY_TRIGGERS } = require('../../migrations/121_tasks_canonical_contracts');
const { TABLES: STUDIO_TABLES, INTEGRITY_TRIGGERS: STUDIO_INTEGRITY_TRIGGERS } = require('../../migrations/122_tasks_workbook_import');

const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const conflict = message => error('TASKS_CORE_CONFLICT', message);
const invalid = message => error('TASKS_CONTRACT_INVALID', message, 400);
const forbidden = () => error('TASKS_CORE_FORBIDDEN', 'Task operation is not authorized.', 403);
const missing = message => error('TASKS_CORE_NOT_FOUND', message, 404);
const MIGRATION = '121_tasks_canonical_contracts.js';

function pagination(page = 1, limit = 25) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw invalid('Use a bounded page and a page size between 1 and 100.');
  }
  return { page, limit, skip: (page - 1) * limit };
}
function boundedText(value, label, { min = 5, max = 1000, optional = false } = {}) {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value !== 'string' || value.trim().length < min || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw invalid(`Invalid ${label}.`);
  }
  return value.trim();
}
function sqlErrorNumbers(err){return [err,...(Array.isArray(err?.precedingErrors)?err.precedingErrors:[]),err?.originalError?.info].map(x=>x?.number);}
function normalizeError(err) {
  const controlled = runtime.normalizeError(err);
  if (controlled !== err || String(err?.code || '').startsWith('TASK')) return controlled;
  const numbers = sqlErrorNumbers(err);
  if (numbers.includes(1222)) return Object.assign(error('TASKS_READ_BUSY','Task data is busy with another operation. Please refresh shortly.',503),{cause:err});
  if (numbers.some(n => [2601, 2627, 1205].includes(n))) return Object.assign(conflict('The resource changed or its business identity already exists. Refresh before retrying.'),{cause:err,number:numbers.find(n=>[2601,2627,1205].includes(n))});
  if (numbers.some(n => (n >= 52100 && n <= 52199) || (n >= 52300 && n <= 53599) || n === 53901)) return Object.assign(conflict('The requested change violates a canonical task integrity rule.'),{cause:err,number:numbers.find(n=>(n>=52100&&n<=52199)||(n>=52300&&n<=53599)||n===53901)});
  if (['ETIMEOUT','ESOCKET','ECONNCLOSED','ENOTOPEN','ECONNRESET','ECONNREFUSED','ELOGIN','EINSTLOOKUP'].includes(err?.code)) return Object.assign(error('TASKS_DATABASE_UNAVAILABLE','Task database is temporarily unavailable.',503),{cause:err});
  return err;
}

function makePersistence({ sql, getPool, generateId, maxAttempts = 3, observe = (_name,work)=>work() }) {
  async function transaction(work) {
    let pool;
    try { pool=await observe('poolConnect',()=>getPool()); } catch(err) { throw normalizeError(err); }
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const tx = new sql.Transaction(pool);
      let stage='begin';
      try {
        await observe('acquireAndBegin',()=>tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE));
        stage='work';
        const result=await work(tx);
        stage='commit';
        await observe('commit',()=>tx.commit());
        return result;
      } catch (err) {
        if(stage!=='begin')await tx.rollback().catch(() => {});
        // Retry only confirmed pre-commit deadlocks. An ambiguous commit
        // acknowledgement must be reconciled with the exact command receipt.
        if(stage==='work'&&sqlErrorNumbers(err).includes(1205)&&attempt<maxAttempts-1)continue;
        if(stage==='commit')throw Object.assign(error('TASKS_COMMIT_OUTCOME_UNKNOWN','Commit outcome is not confirmed. Retry with the original request identity.',503),{cause:err});
        throw normalizeError(err);
      }
    }
  }
  async function schemaReady(tx) {
    try {
      const guards = [
        ...[...TABLES, 'PemsTaskTemplates', 'PemsTaskTemplateVersions', 'PemsTaskInstances', 'PemsReplacementOutbox']
          .map(table => ({ table, trigger: 'TR_TasksControl_' + table })),
        { table: 'PemsTaskTemplateVersions', trigger: 'TR_PemsVersion_Immutable' },
        ...INTEGRITY_TRIGGERS.map(([table, trigger]) => ({ table, trigger })),
      ];
      const studioGuards = [...STUDIO_TABLES.map(table => ({ table, trigger: 'TR_TasksControl_' + table })),
        ...STUDIO_INTEGRITY_TRIGGERS.map(([table, trigger]) => ({ table, trigger }))];
      const exists = (await tx.request().input('migration', sql.NVarChar(255), MIGRATION)
        .input('tables', sql.NVarChar(sql.MAX), JSON.stringify(TABLES))
        .input('guards', sql.NVarChar(sql.MAX), JSON.stringify(guards))
        .input('studioMigration', sql.NVarChar(255), '122_tasks_workbook_import.js')
        .input('studioTables', sql.NVarChar(sql.MAX), JSON.stringify(STUDIO_TABLES))
        .input('studioGuards', sql.NVarChar(sql.MAX), JSON.stringify(studioGuards)).query(`
        IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready;
        ELSE SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
          AND NOT EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL)
          AND NOT EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g
            LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U')
            WHERE tr.object_id IS NULL OR tr.is_disabled=1)
          AND COL_LENGTH('dbo.PemsTaskTemplateVersions','ContractSchemaVersion') IS NOT NULL
          AND ((NOT EXISTS(SELECT 1 FROM OPENJSON(@studioTables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NOT NULL)
              AND NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@studioMigration))
            OR (EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@studioMigration)
              AND NOT EXISTS(SELECT 1 FROM OPENJSON(@studioTables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL)
              AND NOT EXISTS(SELECT 1 FROM OPENJSON(@studioGuards) WITH([table] sysname,[trigger] sysname) g
                LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U')
                WHERE tr.object_id IS NULL OR tr.is_disabled=1)))
          THEN 1 ELSE 0 END ready;`)).recordset?.[0]?.ready;
      if (exists !== 1) throw new Error('Missing migration receipt.');
    } catch (cause) {
      const normalized=normalizeError(cause);
      if(['TASKS_READ_BUSY','TASKS_DATABASE_UNAVAILABLE'].includes(normalized?.code))throw normalized;
      throw Object.assign(error('TASKS_CORE_SCHEMA_UNAVAILABLE', 'Canonical task migration is unavailable.', 503), { cause });
    }
  }
  function receiptRequest(tx, kind, resourceId, requestId) {
    return tx.request().input('kind', sql.VarChar(30), kind).input('resource', sql.VarChar(50), resourceId)
      .input('request', sql.VarChar(50), requestId);
  }
  async function receipt(tx, kind, resourceId, actorId, command, payload) {
    const payloadHash = contracts.hash({ ...payload, expectedRevision: command.expectedRevision });
    const row = (await receiptRequest(tx, kind, resourceId, command.requestId).query(`
      SELECT ActorId,PayloadHash,ResultJson FROM dbo.PemsTaskCoreCommandReceipts WITH(UPDLOCK,HOLDLOCK)
      WHERE ResourceKind=@kind AND ResourceId=@resource AND RequestId=@request;`)).recordset[0];
    if (row && (row.ActorId !== actorId || row.PayloadHash !== payloadHash)) throw conflict('Request ID already belongs to a different actor or command.');
    return { payloadHash, replay: row ? { ...JSON.parse(row.ResultJson), replayed: true } : null };
  }
  async function putReceipt(tx, kind, resourceId, actorId, command, payloadHash, result) {
    await receiptRequest(tx, kind, resourceId, command.requestId).input('actor', sql.VarChar(50), actorId)
      .input('hash', sql.Char(64), payloadHash).input('result', sql.NVarChar(sql.MAX), JSON.stringify(result)).query(`
      INSERT dbo.PemsTaskCoreCommandReceipts(ResourceKind,ResourceId,RequestId,ActorId,PayloadHash,ResultJson)
      VALUES(@kind,@resource,@request,@actor,@hash,@result);`);
    return result;
  }
  async function audit(tx, { kind, resourceId, taskId = null, actorId, action, details }) {
    await tx.request().input('id', sql.VarChar(50), generateId()).input('kind', sql.VarChar(30), kind)
      .input('resource', sql.VarChar(50), resourceId).input('task', sql.VarChar(50), taskId)
      .input('actor', sql.VarChar(50), actorId).input('action', sql.VarChar(50), action)
      .input('details', sql.NVarChar(sql.MAX), JSON.stringify(contracts.canonical(details))).query(`
      INSERT dbo.PemsTaskCoreAudit(Id,ResourceKind,ResourceId,TaskInstanceId,ActorId,Action,DetailsJson)
      VALUES(@id,@kind,@resource,@task,@actor,@action,@details);`);
  }
  return { transaction, schemaReady, receipt, putReceipt, audit };
}

// All task read operations continue to use the exact same serializable
// transaction and authorization checks. Lock timeout is only applied to a
// dedicated read pool, never a connection used for writes or rule execution.
function makeTaskReadPersistence({sql,getPool,getTaskWorkspaceReadPool,generateId}) {
  const db=makePersistence({sql,getPool:getTaskWorkspaceReadPool||getPool,generateId,maxAttempts:1});
  if(!getTaskWorkspaceReadPool)return db;
  return {...db,transaction:work=>db.transaction(async tx=>{
    await tx.request().query('SET LOCK_TIMEOUT 4000;');
    return work(tx);
  })};
}

module.exports = { MIGRATION, error, conflict, invalid, forbidden, missing, pagination, boundedText, normalizeError, makePersistence, makeTaskReadPersistence };
