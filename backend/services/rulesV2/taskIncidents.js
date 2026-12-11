'use strict';

const { incidentGuard, receiptGuard } = require('../../migrations/151_rules_v2_tasks');

const migration = '151_rules_v2_tasks.js';
const taskLinkJoinSql = 'LEFT JOIN dbo.RulesV2TaskIncidents ti ON ti.Id=a.IncidentId';
const taskLinkColumnsSql = `ti.TaskId AS taskId,
  CASE WHEN ti.OpenedByRunId=a.RunId THEN 'CREATED' WHEN ti.Id IS NOT NULL THEN 'REUSED' END AS taskDisposition`;

// Run inside the fenced runStore completion transaction, after inserting every
// verdict. Task creation, episode transitions, receipts and run totals commit together.
const applyTaskIncidentsSql = `
  DECLARE @ruleId varchar(50) = (SELECT RuleId FROM dbo.RulesV2Runs WHERE Id=@id);
  DECLARE @links TABLE(SellerId varchar(50) NOT NULL,CatalogId varchar(50) PRIMARY KEY,TaskId varchar(50) NOT NULL);
  INSERT @links(SellerId,CatalogId,TaskId)
    SELECT sellerId,catalogId,taskId FROM OPENJSON(@newTaskLinks)
      WITH (sellerId nvarchar(max),catalogId nvarchar(max),taskId nvarchar(max));
  IF EXISTS(SELECT 1 FROM @links l LEFT HASH JOIN @itemsToSave i
     ON i.SellerId=l.SellerId AND i.CatalogId=l.CatalogId AND i.Verdict='MATCHED' AND i.ActionKind='CREATE_TASK'
     WHERE i.CatalogId IS NULL)
    THROW 54035, 'Unexpected catalog item in task admission.',1;
  UPDATE ti SET ClosedByRunId=@id
    FROM dbo.RulesV2TaskIncidents ti JOIN @itemsToSave i ON i.CatalogId=ti.CatalogId AND i.SellerId=ti.SellerId
    WHERE ti.RuleId=@ruleId AND ti.ClosedByRunId IS NULL AND i.Verdict='UNMATCHED';
  INSERT dbo.RulesV2TaskIncidents(RuleId,SellerId,CatalogId,TaskId,OpenedByRunId)
    SELECT @ruleId,SellerId,CatalogId,TaskId,@id FROM @links;
  INSERT dbo.RulesV2RunActions(RunId,CatalogId,ActionKind,IncidentId)
    SELECT @id,i.CatalogId,'CREATE_TASK',ti.Id FROM @itemsToSave i JOIN dbo.RulesV2TaskIncidents ti
      ON ti.RuleId=@ruleId AND ti.CatalogId=i.CatalogId AND ti.SellerId=i.SellerId AND ti.ClosedByRunId IS NULL
    WHERE i.Verdict='MATCHED' AND i.ActionKind='CREATE_TASK';
`;

function makeTaskIncidents(sql) {
  async function ready(tx) {
    const result = await tx.request().input('migration', sql.NVarChar(255), migration)
      .input('incidentGuard', sql.NVarChar(128), incidentGuard)
      .input('receiptGuard', sql.NVarChar(128), receiptGuard).query(`
        SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
          AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.RulesV2TaskIncidents')
            AND name=@incidentGuard AND is_disabled=0)
          AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.RulesV2RunActions')
            AND name=@receiptGuard AND is_disabled=0)
          AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.RulesV2RunActions')
            AND name='CK_RulesV2RunActions_KindIncident' AND is_disabled=0 AND is_not_trusted=0)
          AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.RulesV2TaskIncidents')
            AND name='UX_RulesV2TaskIncidents_Open' AND is_unique=1 AND has_filter=1 AND is_disabled=0)
          THEN 1 ELSE 0 END ready;`);
    if (result.recordset[0]?.ready !== 1) throw Object.assign(new Error('Rule task integration migration is unavailable.'), {
      code: 'RULES_TASK_SCHEMA_UNAVAILABLE', status: 503,
    });
  }

  // The caller holds the rule row update lock. Date windows use admission time;
  // a recovered old run must not undo incidents observed by a newer task run.
  async function assertOrdered(tx, ruleId, runId) {
    const result = await tx.request().input('rule', sql.VarChar(50), ruleId)
      .input('id', sql.VarChar(50), runId).query(`
        SELECT TOP(1) 1 superseded FROM dbo.RulesV2Runs currentRun
        JOIN dbo.RulesV2Runs later ON later.RuleId=currentRun.RuleId AND later.CreatedAtUtc>currentRun.CreatedAtUtc
        JOIN dbo.RulesV2Versions v ON v.RuleId=later.RuleId AND v.Version=later.RuleVersion
        WHERE currentRun.Id=@id AND currentRun.RuleId=@rule AND later.Status='SUCCEEDED'
          AND JSON_VALUE(v.ConfigJson,'$.action')='CREATE_TASK';`);
    if (result.recordset.length) throw Object.assign(new Error('A more recently admitted task rule run has already finished.'), {
      status: 409, code: 'RULES_TASK_SUPERSEDED',
    });
  }

  async function existing(tx, ruleId, items, { includeAssignment = false, includeTemplate = false } = {}) {
    const decisive = items.filter(i => i.verdict !== 'UNKNOWN')
      .map(({ sellerId, catalogId, asin, verdict }) => ({ sellerId, catalogId, asin, verdict }));
    if (!decisive.length) return [];
    const result = await tx.request().input('rule', sql.VarChar(50), ruleId)
      .input('decisive', sql.NVarChar(sql.MAX), JSON.stringify(decisive)).query(`
        SELECT i.SellerId sellerId,i.CatalogId catalogId,i.TaskId taskId,i.Id incidentId,
          ${includeAssignment ? 'task.AssignedTo assigneeId,task.ReviewerId reviewerId,' : ''}
          ${includeTemplate ? 'task.ReplacementVersionId templateVersionId,' : ''}
          m.verdict,CAST(CASE WHEN opened.Asin COLLATE Latin1_General_100_BIN2=m.asin THEN 1 ELSE 0 END AS bit) sameAsin
        FROM OPENJSON(@decisive) WITH(sellerId varchar(50),catalogId varchar(50),asin nvarchar(100),verdict varchar(10)) m
        JOIN dbo.RulesV2TaskIncidents i WITH(UPDLOCK,HOLDLOCK)
          ON i.RuleId=@rule AND i.SellerId=m.sellerId AND i.CatalogId=m.catalogId AND i.ClosedByRunId IS NULL
        JOIN dbo.RulesV2RunItems opened ON opened.RunId=i.OpenedByRunId AND opened.CatalogId=i.CatalogId
        ${includeAssignment||includeTemplate ? 'LEFT JOIN dbo.PemsTaskInstances task WITH(HOLDLOCK) ON task.Id=i.TaskId' : ''};`);
    if (result.recordset.some(row => !row.sameAsin)) throw Object.assign(new Error('An open rule task belongs to a different ASIN for this catalog record.'), {
      status: 409, code: 'RULES_TASK_IDENTITY_CHANGED',
    });
    return result.recordset.filter(row => row.verdict === 'MATCHED')
      .map(({ sellerId, catalogId, taskId, incidentId, assigneeId, reviewerId, templateVersionId }) => ({
        sellerId, catalogId, taskId, incidentId, ...(includeAssignment && { assigneeId, reviewerId }),...(includeTemplate&&{templateVersionId}),
      }));
  }

  return { ready, assertOrdered, existing };
}

module.exports = { makeTaskIncidents, applyTaskIncidentsSql, taskLinkJoinSql, taskLinkColumnsSql };
