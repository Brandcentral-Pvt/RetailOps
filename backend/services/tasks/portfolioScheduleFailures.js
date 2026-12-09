'use strict';
const {profiles}=require('./r14OperationsPolicy');
const {grant}=require('./currentAccess');
const {pagination,invalid}=require('./corePersistence');
const escalations=require('./portfolioScheduleEscalations');
const resolution=require('./portfolioScheduleResolution');
const STATES=['ALL','BLOCKED','RETRY','DEFERRED'];
const blocked="x.State='BLOCKED'",retry="x.State='PENDING' AND x.AttemptCount>0",deferred="x.State='DEFERRED'";
const eligibleProfiles=user=>profiles.filter(p=>p.permissions.every(k=>grant(user,k))).map(p=>p.profileKey);
function filters({page=1,limit=25,profile='ALL',state='ALL',search=''}={}){
 const bounds=pagination(page,limit);
 if(!STATES.includes(state)||profile!=='ALL'&&!profiles.some(p=>p.profileKey===profile)||typeof search!=='string'||search.length>120)throw invalid('Invalid seller failure filter.');
 return {...bounds,profile,state,search:search.trim()};
}
async function listFailures(tx,sql,security,user,input){
 const {page,limit,skip,profile,state,search}=filters(input);
 const scope=tx.request().input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(eligibleProfiles(user)))
  .input('ads',sql.Bit,grant(user,'adsreport_view')).input('targets',sql.Bit,grant(user,'targets_view'))
  .input('profile',sql.VarChar(50),profile).input('state',sql.VarChar(12),state)
  .input('search',sql.NVarChar(120),search).input('skip',sql.Int,skip).input('take',sql.Int,limit);
 const where=security.bindScope(scope,sql,user,{marketplace:'amazon.in'},'s');
 const hasEscalations=await escalations.ready(tx,sql);
 const hasResolution=await resolution.ready(tx,sql);
 const performance=(await tx.request().query("SELECT CASE WHEN OBJECT_ID('dbo.PemsR12PerformancePolicies','U') IS NOT NULL THEN 1 ELSE 0 END ready;")).recordset[0]?.ready===1;
 // Use the current seller and profile grants, not old assignment snapshots.
 // Performance policies can require additional Ads/Targets capabilities.
 const from=`FROM dbo.PemsR18PortfolioWork x
  JOIN dbo.PemsR18PortfolioRuns r ON r.Id=x.RunId JOIN dbo.PemsR18PortfolioRules p ON p.Id=r.RuleId
  JOIN dbo.Sellers s ON s.Id=x.SellerId
  ${performance?'LEFT JOIN dbo.PemsR12PerformancePolicies pp ON pp.VersionId=p.VersionId':''}
  ${hasEscalations?'LEFT JOIN dbo.PemsR18FailureEscalations e ON e.RunId=x.RunId AND e.SellerId=x.SellerId':''}
  ${where} AND p.ProfileKey IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@allowed))
  AND (p.ProfileKey NOT IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') OR
   ${performance?"(pp.VersionId IS NOT NULL AND ISJSON(pp.ConfigJson)=1 AND (@ads=1 OR JSON_VALUE(pp.ConfigJson,'$.includeAds')='false') AND (@targets=1 OR JSON_VALUE(pp.ConfigJson,'$.includeTargets')='false'))":"1=0"})
  AND (@profile='ALL' OR p.ProfileKey=@profile)
  AND (@search=N'' OR CHARINDEX(@search,s.Name)>0 OR CHARINDEX(@search,JSON_VALUE(p.ConfigJson,'$.taskRule.name'))>0
   OR CHARINDEX(@search,x.Diagnostic)>0)`;
 const match=`AND ((@state='ALL' AND (${blocked} OR (${retry}))) OR (@state='BLOCKED' AND ${blocked})
  OR (@state='RETRY' AND ${retry}) OR (@state='DEFERRED' AND ${deferred}))`;
 const result=await scope.query(`
 SELECT COUNT_BIG(CASE WHEN ${blocked} THEN 1 END) blocked,COUNT_BIG(CASE WHEN ${retry} THEN 1 END) retry,
  COUNT_BIG(CASE WHEN ${deferred} THEN 1 END) deferred ${from};
 SELECT COUNT_BIG(*) total ${from} ${match};
 SELECT p.Id planId,p.Revision planRevision,p.ProfileKey profileKey,JSON_VALUE(p.ConfigJson,'$.taskRule.name') ruleName,p.State ruleState,
  r.Id runId,r.State runState,CONVERT(char(10),r.LocalDate,23) localDate,
  CONVERT(varchar(23),r.AtUtc,126)+'Z' atUtc,CONVERT(varchar(23),r.DueAtUtc,126)+'Z' dueAtUtc,
  x.SellerId sellerId,s.Name sellerName,x.State state,x.Diagnostic diagnostic,x.AttemptCount attempts,
  CAST(CASE WHEN p.State='ACTIVE' AND s.IsActive=1 AND r.State IN('RUNNING','COMPLETE','BLOCKED') AND SYSUTCDATETIME() BETWEEN r.AtUtc AND DATEADD(minute,TRY_CONVERT(int,JSON_VALUE(p.ConfigJson,'$.graceMinutes')),r.AtUtc) AND SYSUTCDATETIME()<r.DueAtUtc AND NOT EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioRuns newer WHERE newer.RuleId=p.Id AND newer.AtUtc>r.AtUtc) THEN 1 ELSE 0 END AS bit) currentWindow,
  CASE WHEN x.State='PENDING' THEN CONVERT(varchar(23),x.NextAttemptAtUtc,126)+'Z' END nextAttemptAtUtc,
  ${hasEscalations?"e.Status escalationStatus,e.Reason escalationReason,CONVERT(varchar(23),e.SettledAtUtc,126)+'Z' escalatedAtUtc":"CAST(NULL AS varchar(16)) escalationStatus,CAST(NULL AS varchar(100)) escalationReason,CAST(NULL AS varchar(24)) escalatedAtUtc"}
  ,${hasResolution?`(SELECT a.Action action,a.AttemptCount attempts,a.ActorId actorId,a.Reason reason,a.TaskId taskId,
     CONVERT(varchar(23),a.CreatedAtUtc,126)+'Z' createdAtUtc FROM dbo.PemsR18FailureActions a
     WHERE a.RunId=x.RunId AND a.SellerId=x.SellerId ORDER BY a.CreatedAtUtc,a.Action,a.AttemptCount FOR JSON PATH,INCLUDE_NULL_VALUES) actionHistory`:"CAST(NULL AS nvarchar(max)) actionHistory"}
 ${from} ${match}
 ORDER BY CASE WHEN x.State='PENDING' THEN 0 WHEN x.State='BLOCKED' THEN 1 ELSE 2 END,
  r.AtUtc DESC,r.Id,x.SellerId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
 const summary=Object.fromEntries(Object.entries(result.recordsets[0][0]).map(([key,n])=>[key,Number(n)]));
 return {summary,escalationsSupported:hasEscalations,resolutionSupported:hasResolution,failures:result.recordsets[2].map(({actionHistory,...row})=>({...row,actions:actionHistory?JSON.parse(actionHistory):[]})),profiles:profiles.filter(p=>eligibleProfiles(user).includes(p.profileKey)).map(p=>({key:p.profileKey,label:p.label})),
  pagination:{page,limit,total:Number(result.recordsets[1][0].total)}};
}
module.exports={filters,eligibleProfiles,listFailures};
