'use strict';
// RS23 read projection. No execution, assignment, notification or audit writes.
const {pagination}=require('../tasks/corePersistence');
const {grant}=require('../tasks/currentAccess');
const {canManageRuleTasks}=require('./ruleTasks');
const {permitted}=require('./operations');
const {marketplaceSql}=require('../sellerSecurity');
const {invalid}=require('./contract');
const {partial,ready:failureReady}=require('./failureManagement');
const {eligibleProfiles}=require('../tasks/portfolioScheduleFailures');
const {ready:nativeReady}=require('../tasks/portfolioScheduleService');
const {ready:resolutionReady}=require('../tasks/portfolioScheduleResolution');
const {ready:escalationReady}=require('../tasks/portfolioScheduleEscalations');
const forbidden=()=>Object.assign(Error('Automation monitoring access denied.'),{status:403,code:'RULES_MONITORING_FORBIDDEN'});
const unavailable=()=>Object.assign(Error('Recurring workflow monitoring storage unavailable.'),{status:503,code:'RULES_MONITORING_UNAVAILABLE'});
const ENGINES=['PRODUCT','NATIVE'];
const SECTIONS=['RULES','RUNS','SELLERS','TEAM','UPCOMING','AUDIT'];
function filters({engine='PRODUCT',section='RULES',days=7,page=1,limit=25,search=''}={}){
 const bounds=pagination(page,limit);
 if(!ENGINES.includes(engine)||!SECTIONS.includes(section)||![7,30,90].includes(days)||typeof search!=='string'||search.length>100)throw invalid('Invalid monitoring filter.');
 return {...bounds,engine,section,days,search:search.trim()};
}
const visibleSeller=alias=>`EXISTS(SELECT 1 FROM dbo.Sellers s WHERE s.Id=${alias} AND ${marketplaceSql('s')}='amazon.in')`;
const historicalRun=alias=>`(${alias}.Id IS NULL OR ${alias}.Status<>'SUCCEEDED' OR JSON_VALUE(p.ConfigJson,'$.sellerScope')<>'ALL_ASSIGNED'
 OR JSON_VALUE(p.ConfigJson,'$.sellerScope') IS NULL OR (JSON_QUERY(${alias}.MetadataJson,'$.scopeSellerIds') IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM OPENJSON(${alias}.MetadataJson,'$.scopeSellerIds') j WHERE NOT ${visibleSeller('j.value COLLATE DATABASE_DEFAULT')})))`;
const productRules=`
 SELECT r.Id id,p.Name name,JSON_VALUE(p.ConfigJson,'$.source') source,r.State state,
 b.Id bindingId,b.Generation generation,r.PublishedVersion version,b.Kind kind,
 CAST(CASE WHEN b.Enabled=1 AND r.State='ACTIVE' AND b.RuleVersion=r.PublishedVersion AND b.ActivationRevision=act.revision AND b.PlanFailureCode IS NULL AND @enabled=1 AND
 (b.Kind<>'SCHEDULE' OR EXISTS(SELECT 1 FROM dbo.PemsTaskBusinessCalendars c WHERE c.Id=JSON_VALUE(b.ConfigJson,'$.calendarId') COLLATE DATABASE_DEFAULT AND c.Revision=TRY_CONVERT(int,JSON_VALUE(b.ConfigJson,'$.calendarRevision'))))
 THEN 1 ELSE 0 END AS bit) ready
 INTO #MRules FROM dbo.RulesV2Rules r
 JOIN dbo.RulesV2Versions v ON v.RuleId=r.Id AND v.Version=r.DraftVersion
 JOIN dbo.RulesV2Versions p ON p.RuleId=r.Id AND p.Version=r.PublishedVersion
 JOIN dbo.RulesV2Bindings b ON b.RuleId=r.Id AND b.RuleVersion=r.PublishedVersion
 OUTER APPLY(SELECT MAX(a.Revision) revision FROM dbo.RulesV2Audit a WHERE a.RuleId=r.Id AND a.Event='ACTIVATE') act
 WHERE ${permitted('v.ConfigJson')} AND ${permitted('p.ConfigJson')};
 SELECT CONVERT(varchar(50),o.Id) occurrenceId,m.id ruleId,o.RunId runId,o.AtUtc atUtc,
 CASE WHEN ${partial('o')} THEN 'PARTIAL' ELSE o.Status END outcome,
 o.Attempts attempts,CAST(CASE WHEN o.Status='SUCCEEDED' THEN COALESCE(rr.Evaluated,0) ELSE 0 END AS bigint) evaluated,CAST(CASE WHEN o.Status='SUCCEEDED' THEN COALESCE(rr.Matched,0) ELSE 0 END AS bigint) matched,
 CAST(CASE WHEN o.Status='SUCCEEDED' THEN COALESCE(rr.UnknownCount,0) ELSE 0 END AS bigint) [unknown]
 INTO #MRuns FROM #MRules m JOIN dbo.RulesV2Occurrences o ON o.BindingId=m.bindingId AND o.Generation=m.generation
 JOIN dbo.RulesV2Versions p ON p.RuleId=m.id AND p.Version=m.version
 LEFT JOIN dbo.RulesV2Runs rr ON rr.Id=o.RunId
 WHERE o.AtUtc>=@from AND o.AtUtc<=@now AND ${historicalRun('rr')};
 SELECT m.id ruleId,m.name,m.source,m.state,m.ready,m.kind,
 CONVERT(varchar(50),o.Id) occurrenceId,CONVERT(varchar(23),o.AtUtc,126)+'Z' atUtc,
 CONVERT(varchar(23),o.AvailableAtUtc,126)+'Z' nextAttemptAtUtc,o.Attempts attempts
 INTO #MUpcoming FROM #MRules m CROSS APPLY(SELECT TOP(1) o.* FROM dbo.RulesV2Occurrences o
 WHERE o.BindingId=m.bindingId AND o.Generation=m.generation AND o.Status='PENDING'
 AND (o.RunId IS NOT NULL OR o.DeadlineUtc IS NULL OR o.DeadlineUtc>=@now)
 ORDER BY o.AvailableAtUtc,o.AtUtc,o.Id) o WHERE m.ready=1;
`;
function nativeRules(performance){
 return `
 SELECT p.Id id,COALESCE(JSON_VALUE(p.ConfigJson,'$.taskRule.name'),p.ProfileKey) name,p.ProfileKey source,p.State state,
 p.NextAtUtc nextAtUtc,CAST(CASE WHEN p.State='ACTIVE' AND @enabled=1 AND p.RuntimeEpoch=ctl.Epoch AND ctl.Mode='OPEN'
 AND p.Diagnostic IS NULL AND c.Revision=p.CalendarRevision THEN 1 ELSE 0 END AS bit) ready
 INTO #MRules FROM dbo.PemsR18PortfolioRules p
 LEFT JOIN dbo.TasksRuntimeControl ctl ON ctl.ControlId=1
 LEFT JOIN dbo.PemsTaskBusinessCalendars c ON c.Id=p.CalendarId
 ${performance?'LEFT JOIN dbo.PemsR12PerformancePolicies pp ON pp.VersionId=p.VersionId':''}
 WHERE p.ProfileKey IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@profiles))
 AND (p.ProfileKey NOT IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') OR ${performance?"(pp.VersionId IS NOT NULL AND ISJSON(pp.ConfigJson)=1 AND (@ads=1 OR JSON_VALUE(pp.ConfigJson,'$.includeAds')='false') AND (@targets=1 OR JSON_VALUE(pp.ConfigJson,'$.includeTargets')='false'))":"1=0"});
 SELECT r.Id occurrenceId,r.RuleId ruleId,r.Id runId,r.AtUtc atUtc,
 CASE r.State WHEN 'COMPLETE' THEN CASE WHEN EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioWork x WHERE x.RunId=r.Id AND x.State='BLOCKED') THEN 'PARTIAL' ELSE 'SUCCEEDED' END
 WHEN 'BLOCKED' THEN 'FAILED' WHEN 'STOPPED' THEN 'SKIPPED' ELSE r.State END outcome,
 CAST(NULL AS int) attempts,CAST(0 AS bigint) evaluated,CAST(0 AS bigint) matched,CAST(0 AS bigint) [unknown]
 INTO #MRuns FROM dbo.PemsR18PortfolioRuns r JOIN #MRules m ON m.id=r.RuleId
 WHERE r.AtUtc>=@from AND r.AtUtc<=@now AND NOT EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioWork x WHERE x.RunId=r.Id AND NOT ${visibleSeller('x.SellerId')});
 SELECT id ruleId,name,source,state,ready,'SCHEDULE' kind,CAST(NULL AS varchar(50)) occurrenceId,
 CONVERT(varchar(23),nextAtUtc,126)+'Z' atUtc,CONVERT(varchar(23),nextAtUtc,126)+'Z' nextAttemptAtUtc,CAST(NULL AS int) attempts
 INTO #MUpcoming FROM #MRules WHERE ready=1;
 `;
}
const productSeller=`
 SELECT r.runId,r.ruleId,i.SellerId sellerId,COUNT_BIG(*) evaluated,
 COUNT_BIG(CASE WHEN i.Verdict='MATCHED' THEN 1 END) matched,COUNT_BIG(CASE WHEN i.Verdict='UNKNOWN' THEN 1 END) [unknown],
 CAST(0 AS bigint) blocked,CAST(0 AS bigint) assigned,CAST(0 AS bigint) deferred,CAST(0 AS bigint) pending
 INTO #MSeller FROM #MRuns r JOIN dbo.RulesV2RunItems i ON i.RunId=r.runId
 WHERE r.outcome IN('SUCCEEDED','PARTIAL') AND ${visibleSeller('i.SellerId')}
 GROUP BY r.runId,r.ruleId,i.SellerId;
 INSERT #MSeller SELECT r.runId,r.ruleId,j.sellerId,0,0,0,1,0,0,0
 FROM #MRuns r JOIN dbo.RulesV2Runs rr ON rr.Id=r.runId
 CROSS APPLY OPENJSON(rr.MetadataJson,'$.taskRouting.skippedSellers') WITH(sellerId varchar(50)) j
 WHERE r.outcome='PARTIAL' AND ${visibleSeller('j.sellerId COLLATE DATABASE_DEFAULT')};
`;
const nativeSeller=`
 SELECT r.runId,r.ruleId,x.SellerId sellerId,CAST(0 AS bigint) evaluated,CAST(0 AS bigint) matched,CAST(0 AS bigint) [unknown],
 CAST(CASE WHEN x.State='BLOCKED' THEN 1 ELSE 0 END AS bigint) blocked,
 CAST(CASE WHEN x.State='ASSIGNED' THEN 1 ELSE 0 END AS bigint) assigned,
 CAST(CASE WHEN x.State='DEFERRED' THEN 1 ELSE 0 END AS bigint) deferred,
 CAST(CASE WHEN x.State='PENDING' THEN 1 ELSE 0 END AS bigint) pending
 INTO #MSeller FROM #MRuns r JOIN dbo.PemsR18PortfolioWork x ON x.RunId=r.runId;
`;
function taskSql(engine,recovery){
 const links=engine==='PRODUCT'?`SELECT DISTINCT i.TaskId taskId,r.ruleId FROM #MRuns r JOIN dbo.RulesV2TaskIncidents i ON i.OpenedByRunId=r.runId AND i.RuleId=r.ruleId WHERE r.outcome IN('SUCCEEDED','PARTIAL')`:
 `SELECT x.TaskId taskId,r.ruleId FROM #MRuns r JOIN dbo.PemsR18PortfolioWork x ON x.RunId=r.runId WHERE x.State='ASSIGNED'${recovery?` UNION SELECT a.TaskId,r.ruleId FROM #MRuns r JOIN dbo.PemsR18FailureActions a ON a.RunId=r.runId AND a.Action='RECOVERED'`:''}`;
 return `
 SELECT DISTINCT link.taskId,link.ruleId INTO #MTaskLinks FROM (${links}) link
 WHERE EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=link.taskId)
 AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=link.taskId AND (ISNULL(b.MarketplaceSnapshot,'')<>'amazon.in' OR NOT ${visibleSeller('b.SellerId')}));
 SELECT DISTINCT t.Id taskId,t.AssignedTo assigneeId,t.ReviewerId reviewerId,t.Status status,
 CAST(CASE WHEN t.DueDate<@now AND t.Status NOT IN('APPROVED','COMPLETED','CANCELLED','RETIRED') THEN 1 ELSE 0 END AS bit) overdue
 INTO #MTasks FROM #MTaskLinks l JOIN dbo.PemsTaskInstances t ON t.Id=l.taskId;
 `;
}
const emptyTasks=`
 SELECT CAST(NULL AS varchar(50)) COLLATE DATABASE_DEFAULT taskId,CAST(NULL AS varchar(50)) COLLATE DATABASE_DEFAULT ruleId INTO #MTaskLinks WHERE 1=0;
 SELECT CAST(NULL AS varchar(50)) COLLATE DATABASE_DEFAULT taskId,CAST(NULL AS varchar(50)) COLLATE DATABASE_DEFAULT assigneeId,
 CAST(NULL AS varchar(50)) COLLATE DATABASE_DEFAULT reviewerId,CAST(NULL AS varchar(30)) status,CAST(NULL AS bit) overdue INTO #MTasks WHERE 1=0;
`;
const counts=`COUNT_BIG(*) total,COUNT_BIG(CASE WHEN outcome='SUCCEEDED' THEN 1 END) succeeded,
 COUNT_BIG(CASE WHEN outcome='PARTIAL' THEN 1 END) partial,COUNT_BIG(CASE WHEN outcome='FAILED' THEN 1 END) failed,
 COUNT_BIG(CASE WHEN outcome='MISSED' THEN 1 END) missed,COUNT_BIG(CASE WHEN outcome='SKIPPED' THEN 1 END) skipped,
 COUNT_BIG(CASE WHEN outcome='RUNNING' THEN 1 END) running,COUNT_BIG(CASE WHEN outcome='PENDING' THEN 1 END) pending`;
const taskCounts=`COUNT_BIG(*) generated,COUNT_BIG(CASE WHEN status='APPROVED' THEN 1 END) approved,
 COUNT_BIG(CASE WHEN status='COMPLETED' THEN 1 END) completed,COUNT_BIG(CASE WHEN status IN('SUBMITTED','UNDER_REVIEW') THEN 1 END) awaitingReview,
 COUNT_BIG(CASE WHEN overdue=1 THEN 1 END) overdue`;
function tableSql(section,engine,flags){
 if(section==='RULES')return `
 SELECT m.id ruleId,m.name,m.source,m.state,m.ready,COALESCE(r.total,0) total,COALESCE(r.succeeded,0) succeeded,
 COALESCE(r.partial,0) partial,COALESCE(r.failed,0) failed,COALESCE(r.missed,0) missed,COALESCE(r.skipped,0) skipped,
 COALESCE(r.running,0) running,COALESCE(r.pending,0) pending,
 COALESCE(t.generated,0) generated,COALESCE(t.approved,0) approved,COALESCE(t.completed,0) completed,COALESCE(t.overdue,0) overdue
 INTO #MTable FROM #MRules m LEFT JOIN(SELECT ruleId,${counts} FROM #MRuns GROUP BY ruleId) r ON r.ruleId=m.id
 LEFT JOIN(SELECT l.ruleId,${taskCounts} FROM #MTaskLinks l JOIN #MTasks t ON t.taskId=l.taskId GROUP BY l.ruleId) t ON t.ruleId=m.id
 WHERE @search=N'' OR CHARINDEX(@search,m.name)>0 OR CHARINDEX(@search,m.source)>0;
 SELECT COUNT_BIG(*) total FROM #MTable;
 SELECT * FROM #MTable ORDER BY failed+partial+missed DESC,name,ruleId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`;
 if(section==='RUNS')return `
 SELECT r.ruleId,m.name,m.source,r.runId,r.occurrenceId,CONVERT(varchar(23),r.atUtc,126)+'Z' atUtc,
 r.outcome,r.attempts,r.evaluated,r.matched,r.[unknown]
 INTO #MTable FROM #MRuns r JOIN #MRules m ON m.id=r.ruleId
 WHERE @search=N'' OR CHARINDEX(@search,m.name)>0 OR CHARINDEX(@search,r.outcome)>0 OR CHARINDEX(@search,m.source)>0;
 SELECT COUNT_BIG(*) total FROM #MTable;
 SELECT * FROM #MTable ORDER BY atUtc DESC,ruleId,occurrenceId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`;
 if(section==='SELLERS')return `
 SELECT x.sellerId,s.Name sellerName,COUNT_BIG(DISTINCT x.runId) observations,SUM(x.evaluated) evaluated,SUM(x.matched) matched,SUM(x.[unknown]) [unknown],
 SUM(x.blocked) blocked,SUM(x.assigned) assigned,SUM(x.deferred) deferred,SUM(x.pending) pending
 INTO #MTable FROM #MSeller x JOIN dbo.Sellers s ON s.Id=x.sellerId
 WHERE @search=N'' OR CHARINDEX(@search,s.Name)>0 GROUP BY x.sellerId,s.Name;
 SELECT COUNT_BIG(*) total FROM #MTable;
 SELECT * FROM #MTable ORDER BY blocked DESC,sellerName,sellerId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`;
 if(section==='TEAM')return `
 SELECT x.personId,x.[role],COALESCE(NULLIF(LTRIM(RTRIM(CONCAT(u.FirstName,' ',u.LastName))),''),'Name unavailable') personName,${taskCounts}
 INTO #MTable FROM (SELECT assigneeId personId,'EMPLOYEE' [role],status,overdue FROM #MTasks
 UNION ALL SELECT reviewerId,'SUPERVISOR',status,overdue FROM #MTasks) x LEFT JOIN dbo.Users u ON u.Id=x.personId
 WHERE x.personId IS NOT NULL AND (@search=N'' OR CHARINDEX(@search,CONCAT(u.FirstName,' ',u.LastName))>0)
 GROUP BY x.personId,x.[role],u.FirstName,u.LastName;
 SELECT COUNT_BIG(*) total FROM #MTable;
 SELECT * FROM #MTable ORDER BY overdue DESC,personName,[role],personId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`;
 if(section==='UPCOMING')return `
 SELECT COUNT_BIG(*) total FROM #MUpcoming WHERE @search=N'' OR CHARINDEX(@search,name)>0;
 SELECT * FROM #MUpcoming WHERE @search=N'' OR CHARINDEX(@search,name)>0 ORDER BY nextAttemptAtUtc,ruleId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`;
 const lifecycle=engine==='PRODUCT'?`
 SELECT a.RuleId ruleId,CAST(NULL AS varchar(50)) runId,CAST(NULL AS varchar(50)) occurrenceId,
 CAST(NULL AS varchar(50)) sellerId,a.ActorId actorId,a.Event action,a.CreatedAtUtc eventAt
 FROM dbo.RulesV2Audit a JOIN #MRules m ON m.id=a.RuleId WHERE a.CreatedAtUtc>=@from AND a.CreatedAtUtc<=@now`:`
 SELECT a.ResourceId ruleId,CAST(NULL AS varchar(50)) runId,CAST(NULL AS varchar(50)) occurrenceId,
 CAST(NULL AS varchar(50)) sellerId,a.ActorId actorId,a.Action action,a.CreatedAtUtc eventAt
 FROM dbo.PemsTaskCoreAudit a JOIN #MRules m ON m.id=a.ResourceId WHERE a.ResourceKind='R18_PLAN' AND a.CreatedAtUtc>=@from AND a.CreatedAtUtc<=@now`;
 const extra=engine==='PRODUCT'?(flags.audit?`
 SELECT r.ruleId,r.runId,r.occurrenceId,CAST(NULL AS varchar(50)) sellerId,a.ActorId actorId,a.Action action,
 a.CreatedAtUtc eventAt FROM #MRuns r JOIN dbo.RulesV2FailureActions a ON a.OccurrenceId=TRY_CONVERT(uniqueidentifier,r.occurrenceId)
 UNION ALL SELECT r.ruleId,r.runId,r.occurrenceId,NULL,CAST(NULL AS varchar(50)),CONCAT('ESCALATION_',n.Status),COALESCE(n.SettledAtUtc,n.CreatedAtUtc)
 FROM #MRuns r JOIN dbo.RulesV2FailureNotices n ON n.OccurrenceId=TRY_CONVERT(uniqueidentifier,r.occurrenceId)`:null):
 [flags.recovery?`SELECT r.ruleId,r.runId,r.occurrenceId,a.SellerId sellerId,a.ActorId actorId,a.Action action,a.CreatedAtUtc eventAt
 FROM #MRuns r JOIN dbo.PemsR18FailureActions a ON a.RunId=r.runId`:null,flags.escalation?`SELECT r.ruleId,r.runId,r.occurrenceId,e.SellerId,CAST(NULL AS varchar(50)),CONCAT('ESCALATION_',e.Status),COALESCE(e.SettledAtUtc,e.CreatedAtUtc)
 FROM #MRuns r JOIN dbo.PemsR18FailureEscalations e ON e.RunId=r.runId`:null].filter(Boolean).join(' UNION ALL ');
 const rows=[lifecycle,extra].filter(Boolean).join(' UNION ALL ');
 // Search and page the audit events, without exposing recipient IDs or task evidence.
 return `
 SELECT a.ruleId,m.name,a.runId,a.occurrenceId,a.sellerId,s.Name sellerName,a.actorId,
 NULLIF(LTRIM(RTRIM(CONCAT(u.FirstName,' ',u.LastName))),'') actorName,a.action,a.eventAt
 INTO #MTable FROM (${rows}) a JOIN #MRules m ON m.id=a.ruleId
 LEFT JOIN dbo.Sellers s ON s.Id=a.sellerId LEFT JOIN dbo.Users u ON u.Id=a.actorId
 WHERE @search=N'' OR CHARINDEX(@search,m.name)>0 OR CHARINDEX(@search,s.Name)>0 OR CHARINDEX(@search,a.action)>0;
 SELECT COUNT_BIG(*) total FROM #MTable;
 SELECT ruleId,name,runId,occurrenceId,sellerId,sellerName,actorName,action,CONVERT(varchar(23),eventAt,126)+'Z' eventAtUtc
 FROM #MTable ORDER BY eventAt DESC,ruleId,occurrenceId,sellerId,action OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`;
}
function makeMonitoring({sql,db,authorize,allowedSources,dispatchEnabled,nativeEnabled,clock}){
 return async function monitoring({actorId,...input}){
  const f=filters(input);
  return db.transaction(async tx=>{
   const user=await authorize(tx,actorId,true),tasks=canManageRuleTasks(user);
   if((f.engine==='NATIVE'||f.section==='TEAM')&&!tasks)throw forbidden();
   const native=f.engine==='NATIVE';
   if(native&&!await nativeReady(tx))throw unavailable();
   const flags={audit:!native&&f.section==='AUDIT'?await failureReady(tx,sql):false,
    recovery:native?await resolutionReady(tx,sql):false,escalation:native&&f.section==='AUDIT'?await escalationReady(tx,sql):false};
   const performance=native&&(await tx.request().query("SELECT CASE WHEN OBJECT_ID('dbo.PemsR12PerformancePolicies','U') IS NOT NULL THEN 1 ELSE 0 END ready;")).recordset[0]?.ready===1;
   const enabled=native?nativeEnabled():dispatchEnabled();
   const result=await tx.request().input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(allowedSources(user)))
    .input('profiles',sql.NVarChar(sql.MAX),JSON.stringify(eligibleProfiles(user))).input('allowTasks',sql.Bit,tasks)
    .input('ads',sql.Bit,grant(user,'adsreport_view')).input('targets',sql.Bit,grant(user,'targets_view')).input('enabled',sql.Bit,enabled)
    .input('clock',sql.VarChar(24),clock?clock().toISOString():null).input('days',sql.Int,f.days).input('search',sql.NVarChar(100),f.search).input('skip',sql.Int,f.skip).input('take',sql.Int,f.limit).query(`
    SET LOCK_TIMEOUT 4000;
    DROP TABLE IF EXISTS #MTable,#MSeller,#MTasks,#MTaskLinks,#MUpcoming,#MRuns,#MRules;
    DECLARE @now datetime2(3)=COALESCE(TRY_CONVERT(datetime2(3),@clock,127),SYSUTCDATETIME()),@from datetime2(3);
    SET @from=DATEADD(minute,-330,CONVERT(datetime2(3),DATEADD(day,1-@days,CONVERT(date,DATEADD(minute,330,@now)))));
    ${native?nativeRules(performance):productRules}
    ${tasks?taskSql(f.engine,flags.recovery):emptyTasks}
    ${f.section==='SELLERS'?(native?nativeSeller:productSeller):''}
    SELECT CONVERT(varchar(23),@now,126)+'Z' asOfUtc,CONVERT(varchar(23),@from,126)+'Z' fromUtc,
     (SELECT COUNT_BIG(*) FROM #MRules) rules,(SELECT COUNT_BIG(*) FROM #MRules WHERE ready=1) readyRules,
     (SELECT COUNT_BIG(*) FROM #MUpcoming) upcomingRules;
    SELECT ${counts},COALESCE(SUM(evaluated),0) evaluated,COALESCE(SUM(matched),0) matched,COALESCE(SUM([unknown]),0) [unknown] FROM #MRuns;
    SELECT ${taskCounts} FROM #MTasks;
    SELECT CONVERT(char(10),DATEADD(minute,330,atUtc),23) day,${counts}
     FROM #MRuns GROUP BY CONVERT(char(10),DATEADD(minute,330,atUtc),23) ORDER BY day;
    ${tableSql(f.section,f.engine,flags)}
    DROP TABLE IF EXISTS #MTable,#MSeller,#MTasks,#MTaskLinks,#MUpcoming,#MRuns,#MRules;
    `);
   const [meta,execution,taskMetrics,trend,total,rows]=result.recordsets;
   const numberMap=x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,Number(v)]));
   return {contractVersion:1,engine:f.engine,section:f.section,days:f.days,enabled,taskMetricsAvailable:tasks,
    auditAvailable:native?flags.recovery&&flags.escalation:flags.audit,
    asOfUtc:meta[0].asOfUtc,fromUtc:meta[0].fromUtc,
    summary:{rules:Number(meta[0].rules),readyRules:Number(meta[0].readyRules),upcomingRules:Number(meta[0].upcomingRules),...numberMap(execution[0])},
    tasks:tasks?numberMap(taskMetrics[0]):null,trend:trend.map(({day,...counts})=>({day,...numberMap(counts)})),
    rows:tasks?rows:rows.map(({generated,approved,completed,overdue,...row})=>row),pagination:{page:f.page,limit:f.limit,total:Number(total[0].total)}};
  });
 };
}
module.exports={filters,makeMonitoring,nativeRules,productRules,taskSql,tableSql};
