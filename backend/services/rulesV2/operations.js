'use strict';

const {pagination}=require('../tasks/corePersistence');
const {canManageRuleTasks}=require('./ruleTasks');
const {marketplaceSql}=require('../sellerSecurity');
const {invalid}=require('./contract');
const {attention:occurrenceAttention}=require('./dispatchStore');
const {partial}=require('./failureManagement');

const FILTERS=['ALL','APPROVED','ATTENTION','MANUAL','STOPPED','ACTIVE','PAUSED','SCHEDULED','POST_SYNC','RUNNING','DUE','FAILED','ISSUES'];
const attention="(automationState IN('APPROVAL_REQUIRED','DISPATCH_DISABLED','PLANNING_ERROR') OR lastRunStatus='FAILED' OR lastLeaseExpired=1 OR failureOccurrenceId IS NOT NULL)";
const running="(lastRunStatus='RUNNING' AND lastLeaseExpired=0)";
const due="(automationState='APPROVED' AND nextAttemptAtUtc<=@nowText)";
const matching=`(@state='ALL' OR automationState=@state OR (@state='ATTENTION' AND ${attention})
  OR (@state IN('ACTIVE','PAUSED') AND ruleState=@state)
  OR (@state='SCHEDULED' AND automationState='APPROVED' AND triggerKind='SCHEDULE')
  OR (@state='POST_SYNC' AND automationState='APPROVED' AND triggerKind='POST_SYNC')
  OR (@state='RUNNING' AND ${running}) OR (@state='DUE' AND ${due})
  OR (@state='FAILED' AND lastRunStatus='FAILED') OR (@state='ISSUES' AND failureOccurrenceId IS NOT NULL))
  AND (@search=N'' OR CHARINDEX(@search,name)>0)`;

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
  return async function operations({actorId,page=1,limit=25,state='ALL',search=''}) {
    const {skip}=pagination(page,limit);
    if(!FILTERS.includes(state))throw invalid('Unsupported automation filter.');
    if(typeof search!=='string'||search.length>100)throw invalid('Invalid automation search.');
    return db.transaction(async tx=>{
      const user=await authorize(tx,actorId,true);
      const enabled=dispatchEnabled();
      const result=await tx.request().input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(allowedSources(user)))
        .input('allowTasks',sql.Bit,canManageRuleTasks(user)).input('dispatch',sql.Bit,enabled)
        .input('state',sql.VarChar(12),state).input('search',sql.NVarChar(100),search.trim())
        .input('skip',sql.Int,skip).input('take',sql.Int,limit).query(`
        DECLARE @nowText varchar(24)=CONVERT(varchar(23),SYSUTCDATETIME(),126)+'Z';
        SELECT r.Id id,COALESCE(p.Name,v.Name) name,r.State ruleState,r.PublishedVersion version,r.Revision revision,r.DraftVersion draftVersion,
          COALESCE(JSON_VALUE(p.ConfigJson,'$.source'),JSON_VALUE(v.ConfigJson,'$.source')) source,
          COALESCE(JSON_VALUE(p.ConfigJson,'$.action'),JSON_VALUE(v.ConfigJson,'$.action')) action,
          CASE WHEN b.Id IS NULL THEN 'MANUAL'
            WHEN b.RuleVersion<>ISNULL(r.PublishedVersion,0) THEN 'APPROVAL_REQUIRED'
            WHEN b.Enabled=0 THEN 'STOPPED'
            WHEN r.State<>'ACTIVE' OR b.ActivationRevision<>ISNULL(act.revision,0) THEN 'APPROVAL_REQUIRED'
            WHEN @dispatch=0 THEN 'DISPATCH_DISABLED'
            WHEN b.PlanFailureCode IS NOT NULL THEN 'PLANNING_ERROR' ELSE 'APPROVED' END automationState,
          CASE WHEN b.RuleVersion=r.PublishedVersion THEN b.Kind END triggerKind,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Enabled=1 THEN b.Generation END stopGeneration,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Kind='SCHEDULE' THEN JSON_VALUE(b.ConfigJson,'$.frequency') END cadence,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Kind='SCHEDULE' THEN JSON_VALUE(b.ConfigJson,'$.localTime') END localTime,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Kind='SCHEDULE' THEN JSON_VALUE(b.ConfigJson,'$.endDate') END legacyEndDate,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Enabled=1 AND r.State='ACTIVE' AND b.ActivationRevision=act.revision
            AND @dispatch=1 AND b.PlanFailureCode IS NULL
            THEN CONVERT(varchar(23),occ.nextAt,126)+'Z' END nextAtUtc,
          CASE WHEN b.RuleVersion=r.PublishedVersion AND b.Enabled=1 AND r.State='ACTIVE' AND b.ActivationRevision=act.revision
            AND @dispatch=1 AND b.PlanFailureCode IS NULL
            THEN CONVERT(varchar(23),occ.nextAttemptAt,126)+'Z' END nextAttemptAtUtc,
          CASE WHEN b.RuleVersion=r.PublishedVersion THEN b.PlanFailureCode END planningFailureCode,
          issue.id failureOccurrenceId,issue.status failureOccurrenceStatus,issue.code failureOccurrenceCode,
          issue.attempts failureOccurrenceAttempts,issue.atUtc failureOccurrenceAtUtc,issue.availableAtUtc failureOccurrenceRetryAtUtc,
           lr.Id lastRunId,lr.Status lastRunStatus,lr.FailureCode lastFailureCode,lr.Attempts lastAttempts,lr.Retryable lastRetryable,
           CASE WHEN CHARINDEX('.',lr.RequestId)>0 THEN 'AUTOMATIC' ELSE 'MANUAL' END lastOrigin,
          CAST(CASE WHEN lr.Status='RUNNING' AND lr.LeaseUntilUtc<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) lastLeaseExpired,
          CONVERT(varchar(23),lr.CreatedAtUtc,126)+'Z' lastRunAtUtc,
          CASE WHEN lr.Status='SUCCEEDED' THEN lr.Matched END lastMatched,
          CASE WHEN lr.Status='SUCCEEDED' THEN JSON_VALUE(lr.MetadataJson,'$.alert.status') END lastAlertStatus,
          CASE WHEN lr.Status='SUCCEEDED' THEN JSON_VALUE(lr.MetadataJson,'$.alert.severity') END lastAlertSeverity,
          CASE WHEN lr.Status='SUCCEEDED' AND JSON_VALUE(p.ConfigJson,'$.action')='CREATE_TASK' THEN taskCounts.created END lastCreatedTasks,
          CASE WHEN lr.Status='SUCCEEDED' AND JSON_VALUE(p.ConfigJson,'$.action')='CREATE_TASK' THEN taskCounts.reused END lastReusedTasks
        INTO #RulesOps
        FROM dbo.RulesV2Rules r
        JOIN dbo.RulesV2Versions v ON v.RuleId=r.Id AND v.Version=r.DraftVersion
        LEFT JOIN dbo.RulesV2Versions p ON p.RuleId=r.Id AND p.Version=r.PublishedVersion
        LEFT JOIN dbo.RulesV2Bindings b ON b.RuleId=r.Id
        OUTER APPLY(SELECT MAX(a.Revision) revision FROM dbo.RulesV2Audit a WHERE a.RuleId=r.Id AND a.Event='ACTIVATE') act
        OUTER APPLY(SELECT MIN(o.AtUtc) nextAt,MIN(CASE WHEN o.AvailableAtUtc>o.AtUtc THEN o.AvailableAtUtc ELSE o.AtUtc END) nextAttemptAt FROM dbo.RulesV2Occurrences o
          WHERE o.BindingId=b.Id AND o.Generation=b.Generation AND o.Status='PENDING') occ
        OUTER APPLY(SELECT TOP(1) o.Id id,CASE WHEN ${partial('o')} THEN 'PARTIAL' ELSE o.Status END status,CASE WHEN ${partial('o')} THEN 'RULES_SELLER_COVERAGE_EXCEPTIONS' ELSE o.FailureCode END code,o.Attempts attempts,
          CONVERT(varchar(23),o.AtUtc,126)+'Z' atUtc,CONVERT(varchar(23),o.AvailableAtUtc,126)+'Z' availableAtUtc
          FROM dbo.RulesV2Occurrences o WHERE o.BindingId=b.Id AND o.Generation=b.Generation
            AND b.RuleVersion=r.PublishedVersion AND ${occurrenceAttention}
          ORDER BY CASE WHEN o.Status='PENDING' THEN 0 ELSE 1 END,o.AtUtc DESC,o.Id) issue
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
          COUNT_BIG(CASE WHEN ${attention} THEN 1 END) attention,
          COUNT_BIG(CASE WHEN automationState='MANUAL' THEN 1 END) manual,
          COUNT_BIG(CASE WHEN automationState='STOPPED' THEN 1 END) stopped,
          COUNT_BIG(CASE WHEN ruleState='ACTIVE' THEN 1 END) active,
          COUNT_BIG(CASE WHEN ruleState='PAUSED' THEN 1 END) paused,
          COUNT_BIG(CASE WHEN automationState='APPROVED' AND triggerKind='SCHEDULE' THEN 1 END) scheduled,
          COUNT_BIG(CASE WHEN automationState='APPROVED' AND triggerKind='POST_SYNC' THEN 1 END) postSync,
          COUNT_BIG(CASE WHEN ${running} THEN 1 END) running,
          COUNT_BIG(CASE WHEN ${due} THEN 1 END) due,
          COUNT_BIG(CASE WHEN lastRunStatus='FAILED' THEN 1 END) failed,
          COUNT_BIG(CASE WHEN failureOccurrenceId IS NOT NULL THEN 1 END) occurrenceIssues
        FROM #RulesOps;
        SELECT COUNT_BIG(*) total FROM #RulesOps WHERE ${matching};
        SELECT * FROM #RulesOps WHERE ${matching}
          ORDER BY CASE WHEN ${attention} THEN 0 WHEN ${due} THEN 1 WHEN ${running} THEN 2 ELSE 3 END,
          name,id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;
        DROP TABLE #RulesOps;`);
      const summary=Object.fromEntries(Object.entries(result.recordsets[0][0]).map(([key,value])=>[key,Number(value)]));
      return {contractVersion:3,summary,dispatchEnabled:enabled,rules:result.recordsets[2],pagination:{page,limit,total:Number(result.recordsets[1][0].total)}};
    });
  };
}
module.exports={makeOperations,permitted};
