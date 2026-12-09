'use strict';

const {pagination}=require('../tasks/corePersistence');
const {canManageRuleTasks}=require('./ruleTasks');
const {marketplaceSql}=require('../sellerSecurity');
const {invalid}=require('./contract');

// Only current authorized draft/publication definitions and their current
// binding generation can contribute counts. Old-version triggers are shown
// as needing approval, without disclosing the old configuration or history.
const sellerScope = config => `
  (JSON_VALUE(${config},'$.sellerScope')='ALL_ASSIGNED' OR
   (EXISTS(SELECT 1 FROM OPENJSON(${config},'$.sellerIds')) AND
    NOT EXISTS(SELECT 1 FROM OPENJSON(${config},'$.sellerIds') j WHERE NOT EXISTS(
      SELECT 1 FROM dbo.Sellers s WHERE s.Id=j.value COLLATE DATABASE_DEFAULT AND ${marketplaceSql('s')}='amazon.in'))))`;
const permitted = config => `
  JSON_VALUE(${config},'$.source') IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@allowed))
  AND (@allowTasks=1 OR JSON_VALUE(${config},'$.action') IN ('REPORT','SEND_ALERT'))
  AND ${sellerScope(config)}`;

function makeOperations({sql,db,authorize,allowedSources,dispatchEnabled}) {
  return async function operations({actorId,page=1,limit=25,state='ALL'}) {
    const {skip}=pagination(page,limit);
    if(!['ALL','APPROVED','ATTENTION','MANUAL','STOPPED'].includes(state))throw invalid('Unsupported automation filter.');
    return db.transaction(async tx=>{
      const user=await authorize(tx,actorId,true);
      const enabled=dispatchEnabled();
      const result=await tx.request().input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(allowedSources(user)))
        .input('allowTasks',sql.Bit,canManageRuleTasks(user)).input('dispatch',sql.Bit,enabled)
        .input('state',sql.VarChar(12),state).input('skip',sql.Int,skip).input('take',sql.Int,limit).query(`
        SELECT r.Id id,v.Name name,r.State ruleState,r.PublishedVersion version,
          COALESCE(JSON_VALUE(p.ConfigJson,'$.source'),JSON_VALUE(v.ConfigJson,'$.source')) source,
          COALESCE(JSON_VALUE(p.ConfigJson,'$.action'),JSON_VALUE(v.ConfigJson,'$.action')) action,
          CASE WHEN b.Id IS NULL THEN 'MANUAL'
            WHEN b.RuleVersion<>ISNULL(r.PublishedVersion,0) THEN 'APPROVAL_REQUIRED'
            WHEN b.Enabled=0 THEN 'STOPPED'
            WHEN r.State<>'ACTIVE' OR b.ActivationRevision<>ISNULL(act.revision,0) THEN 'APPROVAL_REQUIRED'
            WHEN @dispatch=0 THEN 'DISPATCH_DISABLED'
            WHEN b.PlanFailureCode IS NOT NULL THEN 'PLANNING_ERROR' ELSE 'APPROVED' END automationState,
          CASE WHEN b.RuleVersion=r.PublishedVersion THEN b.Kind END triggerKind,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Enabled=1 AND r.State='ACTIVE' AND b.ActivationRevision=act.revision
            AND @dispatch=1 AND b.PlanFailureCode IS NULL
            THEN CONVERT(varchar(23),occ.nextAt,126)+'Z' END nextAtUtc,
          CASE WHEN b.RuleVersion=r.PublishedVersion THEN b.PlanFailureCode END planningFailureCode,
           lr.Id lastRunId,lr.Status lastRunStatus,lr.FailureCode lastFailureCode,lr.Attempts lastAttempts,lr.Retryable lastRetryable,
           CASE WHEN CHARINDEX('.',lr.RequestId)>0 THEN 'AUTOMATIC' ELSE 'MANUAL' END lastOrigin,
          CAST(CASE WHEN lr.Status='RUNNING' AND lr.LeaseUntilUtc<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) lastLeaseExpired,
          CONVERT(varchar(23),lr.CreatedAtUtc,126)+'Z' lastRunAtUtc,
          CASE WHEN lr.Status='SUCCEEDED' THEN lr.Matched END lastMatched,
          CASE WHEN lr.Status='SUCCEEDED' AND JSON_VALUE(p.ConfigJson,'$.action')='CREATE_TASK' THEN taskCounts.created END lastCreatedTasks,
          CASE WHEN lr.Status='SUCCEEDED' AND JSON_VALUE(p.ConfigJson,'$.action')='CREATE_TASK' THEN taskCounts.reused END lastReusedTasks
        INTO #RulesOps
        FROM dbo.RulesV2Rules r
        JOIN dbo.RulesV2Versions v ON v.RuleId=r.Id AND v.Version=r.DraftVersion
        LEFT JOIN dbo.RulesV2Versions p ON p.RuleId=r.Id AND p.Version=r.PublishedVersion
        LEFT JOIN dbo.RulesV2Bindings b ON b.RuleId=r.Id
        OUTER APPLY(SELECT MAX(a.Revision) revision FROM dbo.RulesV2Audit a WHERE a.RuleId=r.Id AND a.Event='ACTIVATE') act
        OUTER APPLY(SELECT MIN(o.AtUtc) nextAt FROM dbo.RulesV2Occurrences o
          WHERE o.BindingId=b.Id AND o.Generation=b.Generation AND o.Status='PENDING') occ
        OUTER APPLY(SELECT TOP(1) rr.* FROM dbo.RulesV2Runs rr
          WHERE rr.RuleId=r.Id AND rr.RuleVersion=r.PublishedVersion
          AND (JSON_VALUE(p.ConfigJson,'$.sellerScope')<>'ALL_ASSIGNED' OR JSON_VALUE(p.ConfigJson,'$.sellerScope') IS NULL
            OR rr.Status<>'SUCCEEDED' OR (JSON_QUERY(rr.MetadataJson,'$.scopeSellerIds') IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM OPENJSON(rr.MetadataJson,'$.scopeSellerIds') j WHERE NOT EXISTS(
                SELECT 1 FROM dbo.Sellers s WHERE s.Id=j.value COLLATE DATABASE_DEFAULT AND ${marketplaceSql('s')}='amazon.in'))))
          ORDER BY rr.CreatedAtUtc DESC,rr.Id) lr
         OUTER APPLY(SELECT COUNT(DISTINCT CASE WHEN ti.OpenedByRunId=a.RunId THEN ti.TaskId END) created,
           COUNT(DISTINCT CASE WHEN ti.OpenedByRunId<>a.RunId THEN ti.TaskId END) reused
          FROM dbo.RulesV2RunActions a JOIN dbo.RulesV2TaskIncidents ti ON ti.Id=a.IncidentId
          WHERE a.RunId=lr.Id AND a.ActionKind='CREATE_TASK') taskCounts
        WHERE ${permitted('v.ConfigJson')} AND (r.PublishedVersion IS NULL OR (${permitted('p.ConfigJson')}));
        SELECT COUNT_BIG(*) total,
          COUNT_BIG(CASE WHEN automationState='APPROVED' THEN 1 END) approved,
          COUNT_BIG(CASE WHEN automationState IN('APPROVAL_REQUIRED','DISPATCH_DISABLED','PLANNING_ERROR') OR lastRunStatus='FAILED' OR lastLeaseExpired=1 THEN 1 END) attention,
          COUNT_BIG(CASE WHEN automationState='MANUAL' THEN 1 END) manual,
          COUNT_BIG(CASE WHEN automationState='STOPPED' THEN 1 END) stopped
        FROM #RulesOps;
        SELECT COUNT_BIG(*) total FROM #RulesOps WHERE @state='ALL' OR automationState=@state OR
          (@state='ATTENTION' AND (automationState IN('APPROVAL_REQUIRED','DISPATCH_DISABLED','PLANNING_ERROR') OR lastRunStatus='FAILED' OR lastLeaseExpired=1));
        SELECT * FROM #RulesOps WHERE @state='ALL' OR automationState=@state OR
          (@state='ATTENTION' AND (automationState IN('APPROVAL_REQUIRED','DISPATCH_DISABLED','PLANNING_ERROR') OR lastRunStatus='FAILED' OR lastLeaseExpired=1))
          ORDER BY CASE WHEN automationState IN('APPROVAL_REQUIRED','DISPATCH_DISABLED','PLANNING_ERROR') OR lastRunStatus='FAILED' OR lastLeaseExpired=1 THEN 0 ELSE 1 END,
          name,id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;
        DROP TABLE #RulesOps;`);
      const summary=Object.fromEntries(Object.entries(result.recordsets[0][0]).map(([key,value])=>[key,Number(value)]));
      return {summary,dispatchEnabled:enabled,rules:result.recordsets[2],pagination:{page,limit,total:Number(result.recordsets[1][0].total)}};
    });
  };
}
module.exports={makeOperations,permitted};
