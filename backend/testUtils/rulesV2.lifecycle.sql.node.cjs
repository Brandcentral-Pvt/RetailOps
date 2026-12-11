'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
test('RS02 SQL lifecycle, exact retry, stale revisions and immutable history',{skip:process.env.ADS_SQL_SMOKE!=='1',timeout:120000},async()=>{
 const sql=require('mssql');
 const cfg={server:'127.0.0.1',user:'sa',password:process.env.ADS_TEST_SQL_PASSWORD,options:{trustServerCertificate:true,encrypt:false}};
 const database='RulesV2_'+Date.now();let admin,pool;
 for(let i=0;i<40;i++){const candidate=new sql.ConnectionPool(cfg);try{admin=await candidate.connect();break;}catch{await candidate.close().catch(()=>{});await new Promise(r=>setTimeout(r,1000));}}
 assert.ok(admin);
 try{
  await admin.request().query('CREATE DATABASE ['+database+']');
  pool=await new sql.ConnectionPool({...cfg,database}).connect();
  await pool.request().query("CREATE TABLE dbo.SchemaMigrations(Name nvarchar(200)); INSERT dbo.SchemaMigrations VALUES('149_rules_v2_lifecycle.js');");
  await pool.request().query("CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY,Marketplace varchar(40)); INSERT dbo.Sellers VALUES('s1','amazon.in');");
  const migration=require('../migrations/149_rules_v2_lifecycle');await migration.up(pool);await migration.up(pool);
  const {makePersistence}=require('../services/tasks/corePersistence');
  const db=makePersistence({sql,getPool:async()=>pool});
  const repo=require('../services/rulesV2/repository').makeRepository({sql,db,authorize:async(_tx,id,write)=>{if(id==='outsider'||(write&&id==='reader'))throw Object.assign(Error('Forbidden'),{status:403});return {Id:id,permissions:id==='admin'?['tasks_view','tasks_manage']:[]};},portfolio:async()=>{},allowedSources:user=>user.Id==='reader'?['AMAZON_CATALOG']:['AMAZON_CATALOG','GMS_SALES','CATALOG_GMS']});
  const config={name:'Stock rule',source:'AMAZON_CATALOG',sellerIds:['s1'],condition:{field:'stock',operator:'eq',value:0},action:'REPORT'};
  const create={actorId:'admin',kind:'CREATE',input:{requestId:'create',expectedRevision:0,config}};
  const initial=await repo.mutate(create);
  assert.equal(initial.state,'DRAFT');assert.equal((await repo.mutate(create)).replayed,true);
  await assert.rejects(repo.mutate({...create,input:{...create.input,config:{...config,name:'Changed'}}}),{status:409});
  const call=(kind,revision,extra={})=>repo.mutate({actorId:'admin',ruleId:initial.id,kind,input:{requestId:kind+'-'+revision,expectedRevision:revision,...extra}});
  await call('PUBLISH',1);await call('ACTIVATE',2);
  await call('SAVE',3,{config:{...config,name:'Edited'}});
  const detail=await repo.detail({actorId:'reader',ruleId:initial.id});
  assert.equal(detail.published.config.name,'Stock rule');assert.equal(detail.draft.config.name,'Edited');
  await assert.rejects(call('PAUSE',3),{status:409});
  await call('PUBLISH',4);
  assert.equal((await repo.history({actorId:'reader',ruleId:initial.id})).events.length,5);
  assert.equal((await repo.list({actorId:'reader'})).pagination.total,1);
  const sales={...config,source:'GMS_SALES',window:{days:7},condition:{field:'gmsOrderedRevenue',operator:'gt',value:0}};
  const hidden=await repo.mutate({actorId:'admin',kind:'CREATE',input:{requestId:'restricted',expectedRevision:0,config:sales}});
  assert.equal((await repo.list({actorId:'reader'})).pagination.total,1);
  assert.equal((await repo.list({actorId:'admin'})).pagination.total,2);
  const edit=(kind,expectedRevision,config)=>repo.mutate({actorId:'admin',ruleId:hidden.id,kind,
   input:{requestId:'hidden-'+expectedRevision,expectedRevision,...(config?{config}:{})}});
  await edit('PUBLISH',1);
  await edit('SAVE',2,config);
  assert.equal((await repo.list({actorId:'reader'})).pagination.total,1);
  await edit('PUBLISH',3);
  assert.equal((await repo.list({actorId:'reader'})).pagination.total,2);
  // A single-screen directory must search and filter the authorized full rule
  // population before count/pagination. Restricted sources stay excluded.
  assert.equal((await repo.list({actorId:'reader',search:'Edited'})).pagination.total,1);
  assert.equal((await repo.list({actorId:'reader',search:'Not a rule'})).pagination.total,0);
  assert.equal((await repo.list({actorId:'reader',search:'%'})).pagination.total,0);
  assert.equal((await repo.list({actorId:'reader',state:'PAUSED'})).pagination.total,2);
  assert.equal((await repo.list({actorId:'reader',state:'ACTIVE'})).pagination.total,0);
  assert.equal((await repo.list({actorId:'reader',page:2,limit:1})).rules.length,1);
  assert.equal((await repo.list({actorId:'reader',page:1,limit:1})).pagination.total,2);
  assert.ok((await repo.list({actorId:'reader'})).rules.every(rule=>rule.action==='REPORT'));
  for(const args of [{search:'x'.repeat(101)},{search:['name']},{state:'ALL;DROP'},{state:'active'}])
    await assert.rejects(repo.list({actorId:'reader',...args}),{status:400});
  // Directory summaries never include a restricted source or task action.
  const restrictedDraft=await repo.mutate({actorId:'admin',kind:'CREATE',input:{
    requestId:'restricted-task',expectedRevision:0,config:{...config,name:'A task rule',action:'CREATE_TASK',task:{templateVersionId:'template-1'}}}});
  assert.ok(restrictedDraft.id);
  await repo.mutate({actorId:'admin',ruleId:hidden.id,kind:'SAVE',input:{
    requestId:'hidden-later-draft',expectedRevision:4,config:{...config,name:'Z renamed rule'}}});
  const adminList=await repo.list({actorId:'admin',limit:1,state:'UNPUBLISHED',sort:'NAME'});
  assert.deepEqual(adminList.summary,{total:3,active:0,paused:2,draft:1,needsPublication:2});
  assert.equal(adminList.pagination.total,2);
  assert.equal(adminList.rules[0].id,restrictedDraft.id);
  const filteredReader=await repo.list({actorId:'reader',state:'UNPUBLISHED',action:'REPORT',source:'AMAZON_CATALOG'});
  assert.deepEqual(filteredReader.summary,{total:2,active:0,paused:2,draft:0,needsPublication:1});
  assert.equal(filteredReader.pagination.total,1);
  assert.equal(filteredReader.rules[0].publishedName,'Stock rule');
  assert.equal(filteredReader.rules[0].source,'AMAZON_CATALOG');
  assert.equal(filteredReader.rules[0].needsPublication,true);
  assert.equal((await repo.list({actorId:'reader',search:'Stock rule',state:'UNPUBLISHED'})).pagination.total,1);
  assert.equal((await repo.list({actorId:'reader',action:'CREATE_TASK'})).pagination.total,0);
  assert.equal((await repo.list({actorId:'reader',source:'GMS_SALES'})).pagination.total,0);
  for(const args of [{source:['AMAZON_CATALOG']},{source:'unknown'},{action:'DELETE'},{sort:'DROP TABLE'},{sort:['NAME']}])
    await assert.rejects(repo.list({actorId:'reader',...args}),{status:400});
  await pool.request().query("UPDATE dbo.Sellers SET Marketplace='amazon.com' WHERE Id='s1'");
  assert.equal((await repo.list({actorId:'admin'})).summary.total,0);
  await pool.request().query("UPDATE dbo.Sellers SET Marketplace='amazon.in' WHERE Id='s1'");
  await assert.rejects(repo.list({actorId:'outsider'}),{status:403});
  await assert.rejects(repo.detail({actorId:'outsider',ruleId:initial.id}),{status:403});
  const combined={...sales,name:'Restricted combined report',source:'CATALOG_GMS',condition:{mode:'ALL',children:[config.condition,sales.condition]}};
  const combination=await repo.mutate({actorId:'admin',kind:'CREATE',input:{requestId:'rs19-combined',expectedRevision:0,config:combined}});
  const combinedList=await repo.list({actorId:'admin',source:'CATALOG_GMS'});
  assert.equal(combinedList.pagination.total,1);
  assert.equal(combinedList.rules[0].id,combination.id);
  assert.deepEqual((await repo.detail({actorId:'admin',ruleId:combination.id})).draft.config,combined);
  assert.equal((await repo.list({actorId:'reader',source:'CATALOG_GMS'})).pagination.total,0);
  assert.equal((await repo.list({actorId:'reader'})).summary.total,2);
  await assert.rejects(pool.request().query("UPDATE dbo.RulesV2Versions SET Name='tampered'"));
  await assert.rejects(pool.request().query('DELETE FROM dbo.RulesV2Audit'));
 }finally{if(pool)await pool.close();if(admin){await admin.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']');await admin.close();}}
});
