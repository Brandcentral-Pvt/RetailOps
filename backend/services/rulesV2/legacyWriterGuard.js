'use strict';

const { randomUUID } = require('node:crypto');

const retiredMessage = 'This ASIN rule has moved to the Rulesets workspace. Its execution history is available here.';
const conflict = message => Object.assign(new Error(message), { status: 409 });
const missing = () => Object.assign(new Error('Ruleset not found.'), { status: 404 });

// Both cutover and legacy admission lock the real SQL row, so case aliases of an
// existing ID cannot acquire independent locks under a case-insensitive collation.
async function lockLegacyRule(tx, sql, id) {
  if (typeof id !== 'string' || !id.length || id.length > 50) throw missing();
  const { recordset } = await tx.request().input('id', sql.VarChar(50), id)
    .query('SELECT Id FROM dbo.Rulesets WITH (UPDLOCK,HOLDLOCK) WHERE Id=@id');
  if (!recordset[0]) throw missing();
  return recordset[0].Id;
}

async function lockWritableLegacyRule(tx, sql, id) {
  const canonicalId = await lockLegacyRule(tx, sql, id);
  const { recordset } = await tx.request().input('id', sql.VarChar(50), canonicalId)
    .query('SELECT LegacyRuleId FROM dbo.RulesV2LegacyCutovers WHERE LegacyRuleId=@id');
  if (recordset.length) throw conflict(retiredMessage);
  return canonicalId;
}

async function assertLegacyIdle(tx, sql, id) {
  const { recordset } = await tx.request().input('id', sql.VarChar(50), id).query(
    'SELECT TOP (1) RunId FROM dbo.RulesV2LegacyActiveRuns WITH (UPDLOCK,HOLDLOCK) WHERE LegacyRuleId=@id');
  if (recordset.length) throw conflict('A legacy execution is outstanding. Wait for it to finish before moving this rule.');
}

async function withLegacyExecution({ pool, sql, withTransaction }, id, work) {
  const runId = randomUUID();
  const canonicalId = await withTransaction(async tx => {
    const lockedId = await lockWritableLegacyRule(tx, sql, id);
    await tx.request().input('runId', sql.UniqueIdentifier, runId).input('id', sql.VarChar(50), lockedId)
      .query('INSERT dbo.RulesV2LegacyActiveRuns (RunId,LegacyRuleId) VALUES (@runId,@id)');
    return lockedId;
  });
  // The old engine can write on several separate connections. A committed
  // reservation covers all of them without monopolizing a pool connection.
  try {
    return await work(canonicalId);
  } finally {
    await pool.request().input('runId', sql.UniqueIdentifier, runId)
      .query('DELETE FROM dbo.RulesV2LegacyActiveRuns WHERE RunId=@runId');
  }
}

function legacyWriteFailure(res, error) {
  // SQL Server may wrap the trigger's THROW in the transaction-aborted error.
  const numbers = [error, ...(error.precedingErrors || []), error.originalError?.info].map(e => e?.number);
  if (numbers.includes(54080)) return res.status(409).json({ success: false, message: retiredMessage });
  const status = [400,403,404,409,503].includes(error.status) ? error.status : 500;
  return res.status(status).json({ success: false, message: error.message });
}

module.exports = { lockLegacyRule, lockWritableLegacyRule, assertLegacyIdle, withLegacyExecution, legacyWriteFailure };
