'use strict';
const assert=require('node:assert/strict');
// Called only at the end of the disposable RulesTask acceptance fixture.
module.exports=async function large({rules,deps,studio,buyBoxDefinition,query,activeRule,workspaceRead}){
  const actorId='admin';
  await query(`UPDATE dbo.Sellers SET IsActive=0 WHERE Id<>'s1';UPDATE dbo.Asins SET FeaturedOfferMerchantId='A1WYWER0W24N8S' WHERE SellerId='s1';
    WITH n AS (SELECT TOP(214) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) n FROM sys.all_objects)
    INSERT dbo.Sellers SELECT CONCAT('load-',n),CONCAT('Test ',n),'amazon.in',1 FROM n;
    INSERT dbo.UserSellers SELECT 'worker',Id FROM dbo.Sellers WHERE Id LIKE 'load-%';
    WITH n AS (SELECT TOP(12023) ROW_NUMBER() OVER(ORDER BY (SELECT NULL)) n FROM sys.all_objects a CROSS JOIN sys.all_objects b)
    INSERT dbo.Asins(Id,SellerId,AsinCode,Brand,Status,SellerPauseOwned,FeaturedOfferMerchantId)
    SELECT CONCAT('row-',n),CASE WHEN n%215=0 THEN 's1' ELSE CONCAT('load-',n%215) END,RIGHT(CONCAT('0000000000',n),10),'Test','Active',0,'COMPETITOR' FROM n;`);
  const draft=await studio.createDraft({actorId,requestId:'load-template',expectedRevision:0,definition:{...buyBoxDefinition,name:'Capacity check'}});
  await require('../services/tasks/r5BuyBoxService').makeBuyBoxR5(deps).publish({actorId,versionId:draft.id,requestId:'load-publish',expectedRevision:0});
  const ruleId=await activeRule(null,'load',{sellerScope:'ALL_ASSIGNED',condition:{field:'buyBox',operator:'eq',value:'LOST'},task:{templateVersionId:draft.id}});
  const read=async()=>{const at=Date.now();await workspaceRead();return Date.now()-at;};
  const baselineMs=await read();
  const observed=[];
  for(const kind of ['new','reused']){
    const start=Date.now();
    const [run,readMs]=await Promise.all([rules.execute({actorId,ruleId,input:{requestId:'load-'+kind,expectedRevision:3,expectedVersion:1}}),
      new Promise(r=>setTimeout(r,750)).then(read)]);
    assert.ok(readMs<Math.max(1500,baselineMs*3),'concurrent unrelated workspace read exceeded test budget');
    assert.equal(run.status,'SUCCEEDED',run.failureCode);assert.equal(run.matched,12023);
    const counts=(await (await deps.getPool()).request().input('run',deps.sql.VarChar(50),run.id).query(`SELECT COUNT(*) links,
      COUNT(DISTINCT i.TaskId) tasks,COUNT(CASE WHEN i.OpenedByRunId=a.RunId THEN 1 END) newLinks
      FROM dbo.RulesV2RunActions a JOIN dbo.RulesV2TaskIncidents i ON i.Id=a.IncidentId WHERE a.RunId=@run`)).recordset[0];
    assert.equal(counts.links,12023);assert.equal(counts.newLinks,kind==='new'?12023:0);assert.equal(counts.tasks,61);
    console.info('Synthetic Buy Box workload',{kind,elapsedMs:Date.now()-start,baselineMs,readMs,...counts});
    observed.push(run);
  }
  if(process.env.RULES_CANARY_ACCEPTANCE==='1'){
    const {inspect}=require('../scripts/checkRulesRunCanary'),pool=await deps.getPool();
    const start=new Date(Date.parse(observed[0].createdAtUtc)-1000),end=new Date(Date.parse(observed[1].completedAtUtc)+1000);
    const report=await inspect(pool,deps.sql,ruleId,start,end);assert.equal(report.verdict,'PASS',report.reasons.join(','));
    const empty=await inspect(pool,deps.sql,ruleId,new Date(0),new Date(1000));assert.equal(empty.verdict,'HOLD');
    // Fail a later receipt batch after one successful batch. Earlier results and
    // the new tasks prepared for this rule must all roll back, not just the last batch.
    await query(`CREATE TRIGGER dbo.TR_CanaryRollback ON dbo.RulesV2RunItems AFTER INSERT AS
      IF EXISTS(SELECT 1 FROM inserted WHERE Ordinal>200) THROW 54990,'Synthetic late receipt failure',1;`);
    try{
      const before=(await query('SELECT COUNT(*) n FROM dbo.PemsTaskInstances')).recordset[0].n;
      const other=await activeRule(['s1','load-1','load-2','load-3','load-4'],'canary-rollback',{condition:{field:'buyBox',operator:'eq',value:'LOST'},task:{templateVersionId:draft.id}});
      const failed=await rules.execute({actorId,ruleId:other,input:{requestId:'canary-rollback',expectedRevision:3,expectedVersion:1}});
      assert.equal(failed.status,'FAILED');assert.equal((await query('SELECT COUNT(*) n FROM dbo.PemsTaskInstances')).recordset[0].n,before);
      assert.equal((await rules.getRunItems({actorId,ruleId:other,runId:failed.id})).pagination.total,0);
    }finally{await query('DROP TRIGGER dbo.TR_CanaryRollback');}
  }
};
