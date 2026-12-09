'use strict';
const {profiles}=require('./r14OperationsPolicy');
const {grant}=require('./currentAccess');
const {pagination,invalid}=require('./corePersistence');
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
 // Use the current seller and profile grants, not old assignment snapshots.
 // Performance policies can require additional Ads/Targets capabilities.
 const from=`FROM dbo.PemsR18PortfolioWork x
  JOIN dbo.PemsR18PortfolioRuns r ON r.Id=x.RunId JOIN dbo.PemsR18PortfolioRules p ON p.Id=r.RuleId
  JOIN dbo.Sellers s ON s.Id=x.SellerId
  LEFT JOIN dbo.PemsR12PerformancePolicies pp ON pp.VersionId=p.VersionId
  ${where} AND p.ProfileKey IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@allowed))
  AND (p.ProfileKey NOT IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') OR
   (pp.VersionId IS NOT NULL AND ISJSON(pp.ConfigJson)=1
    AND (@ads=1 OR JSON_VALUE(pp.ConfigJson,'$.includeAds')='false')
    AND (@targets=1 OR JSON_VALUE(pp.ConfigJson,'$.includeTargets')='false')))
  AND (@profile='ALL' OR p.ProfileKey=@profile)
  AND (@search=N'' OR CHARINDEX(@search,s.Name)>0 OR CHARINDEX(@search,JSON_VALUE(p.ConfigJson,'$.taskRule.name'))>0
   OR CHARINDEX(@search,x.Diagnostic)>0)`;
 const match=`AND ((@state='ALL' AND (${blocked} OR (${retry}))) OR (@state='BLOCKED' AND ${blocked})
  OR (@state='RETRY' AND ${retry}) OR (@state='DEFERRED' AND ${deferred}))`;
 const result=await scope.query(`
 SELECT COUNT_BIG(CASE WHEN ${blocked} THEN 1 END) blocked,COUNT_BIG(CASE WHEN ${retry} THEN 1 END) retry,
  COUNT_BIG(CASE WHEN ${deferred} THEN 1 END) deferred ${from};
 SELECT COUNT_BIG(*) total ${from} ${match};
 SELECT p.Id planId,p.ProfileKey profileKey,JSON_VALUE(p.ConfigJson,'$.taskRule.name') ruleName,p.State ruleState,
  r.Id runId,r.State runState,CONVERT(char(10),r.LocalDate,23) localDate,
  CONVERT(varchar(23),r.AtUtc,126)+'Z' atUtc,CONVERT(varchar(23),r.DueAtUtc,126)+'Z' dueAtUtc,
  x.SellerId sellerId,s.Name sellerName,x.State state,x.Diagnostic diagnostic,x.AttemptCount attempts,
  CASE WHEN x.State='PENDING' THEN CONVERT(varchar(23),x.NextAttemptAtUtc,126)+'Z' END nextAttemptAtUtc
 ${from} ${match}
 ORDER BY CASE WHEN x.State='PENDING' THEN 0 WHEN x.State='BLOCKED' THEN 1 ELSE 2 END,
  r.AtUtc DESC,r.Id,x.SellerId OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
 const summary=Object.fromEntries(Object.entries(result.recordsets[0][0]).map(([key,n])=>[key,Number(n)]));
 return {summary,failures:result.recordsets[2],profiles:profiles.filter(p=>eligibleProfiles(user).includes(p.profileKey)).map(p=>({key:p.profileKey,label:p.label})),
  pagination:{page,limit,total:Number(result.recordsets[1][0].total)}};
}
module.exports={filters,eligibleProfiles,listFailures};
