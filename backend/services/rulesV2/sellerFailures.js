'use strict';
const {pagination}=require('../tasks/corePersistence');
const {marketplaceSql}=require('../sellerSecurity');
const {canManageRuleTasks}=require('./ruleTasks');
const {permitted}=require('./operations');
const {invalid}=require('./contract');
const {ready}=require('./failureManagement');
function makeSellerFailures({sql,db,authorize,allowedSources}){
 return async function sellerFailures({actorId,page=1,limit=25,search=''}){
  const {skip}=pagination(page,limit);
  if(typeof search!=='string'||search.length>100)throw invalid('Invalid seller issue search.');
  return db.transaction(async tx=>{
   const user=await authorize(tx,actorId,true),hasAudit=await ready(tx,sql);
   const request=tx.request().input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(allowedSources(user)))
    .input('allowTasks',sql.Bit,canManageRuleTasks(user)).input('search',sql.NVarChar(100),search.trim())
    .input('skip',sql.Int,skip).input('take',sql.Int,limit);
   // Only committed, attributed skipped-seller records are projected. A
   // run-wide failure without seller evidence belongs in execution history.
   // Require the same complete historical seller scope used by run detail.
   const from=`FROM dbo.RulesV2Runs rr
    JOIN dbo.RulesV2Rules r ON r.Id=rr.RuleId AND r.PublishedVersion=rr.RuleVersion
    JOIN dbo.RulesV2Versions p ON p.RuleId=r.Id AND p.Version=r.PublishedVersion
    JOIN dbo.RulesV2Versions v ON v.RuleId=r.Id AND v.Version=r.DraftVersion
    CROSS APPLY OPENJSON(rr.MetadataJson,'$.taskRouting.skippedSellers') WITH(sellerId varchar(50),status varchar(30),reason varchar(100)) j
    JOIN dbo.Sellers s ON s.Id=j.sellerId COLLATE DATABASE_DEFAULT
    ${hasAudit?`LEFT JOIN dbo.RulesV2Occurrences o ON o.RunId=rr.Id AND o.Status='SUCCEEDED'
    LEFT JOIN dbo.RulesV2FailureNotices n ON n.OccurrenceId=o.Id`:''}
    WHERE rr.Status='SUCCEEDED' AND @allowTasks=1 AND JSON_VALUE(p.ConfigJson,'$.action')='CREATE_TASK'
    AND ${permitted('v.ConfigJson')} AND ${permitted('p.ConfigJson')}
    AND JSON_QUERY(rr.MetadataJson,'$.scopeSellerIds') IS NOT NULL
    AND EXISTS(SELECT 1 FROM OPENJSON(rr.MetadataJson,'$.scopeSellerIds') x WHERE x.value COLLATE DATABASE_DEFAULT=s.Id)
    AND NOT EXISTS(SELECT 1 FROM OPENJSON(rr.MetadataJson,'$.scopeSellerIds') x WHERE NOT EXISTS(
     SELECT 1 FROM dbo.Sellers scoped WHERE scoped.Id=x.value COLLATE DATABASE_DEFAULT AND ${marketplaceSql('scoped')}='amazon.in'))
    AND ${marketplaceSql('s')}='amazon.in'
    AND (@search=N'' OR CHARINDEX(@search,s.Name)>0 OR CHARINDEX(@search,p.Name)>0 OR CHARINDEX(@search,COALESCE(j.reason,j.status))>0)`;
   const result=await request.query(`
    SELECT COUNT_BIG(*) total ${from};
    SELECT r.Id ruleId,p.Name ruleName,rr.Id runId,rr.RuleVersion version,
    JSON_VALUE(p.ConfigJson,'$.source') source,s.Id sellerId,s.Name sellerName,j.status status,j.reason reason,
    CONVERT(varchar(23),rr.CreatedAtUtc,126)+'Z' createdAtUtc,
    ${hasAudit?"n.Status escalationStatus,n.Reason escalationReason":"CAST(NULL AS varchar(16)) escalationStatus,CAST(NULL AS varchar(100)) escalationReason"}
    ${from} ORDER BY rr.CreatedAtUtc DESC,rr.Id,s.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
   return {issues:result.recordsets[1],pagination:{page,limit,total:Number(result.recordsets[0][0].total)}};
  });
 };
}
module.exports={makeSellerFailures};
