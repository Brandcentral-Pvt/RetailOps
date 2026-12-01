'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
let mockPool;
jest.mock('../../database/db',()=>({
  sql:require(process.env.PEMS_TEST_MSSQL_MODULE||'mssql'),
  getPool:async()=>mockPool,
  generateId:()=>require('node:crypto').randomUUID().replace(/-/g,'').slice(0,24),
  withTransaction:async fn=>{
    const sql=require(process.env.PEMS_TEST_MSSQL_MODULE||'mssql');
    const tx=new sql.Transaction(mockPool);await tx.begin();
    try{const r=await fn(tx);await tx.commit();return r;}catch(e){await tx.rollback().catch(()=>{});throw e;}
  }
}));
jest.mock('../../utils/logger',()=>({info(){},warn(){},error(){},debug(){}}));
jest.mock('../../services/eventBus',()=>({emit(){},on(){},EVENTS:{}}));
jest.mock('../../services/pems/eventStore',()=>({append:async()=>{},EVENT_TYPES:{}}));
const sql=require(process.env.PEMS_TEST_MSSQL_MODULE||'mssql');
const migration=require('../../migrations/115_tasks_replacement_foundation');
const foundation=require('../../services/pems/replacementFoundation');
const studioMigration=require('../../migrations/116_tasks_replacement_studio');
const executionMigration=require('../../migrations/117_tasks_replacement_execution');
const service=require('../../services/pems/pemsService');
const run=process.env.PEMS_SQLSERVER_SMOKE==='1'?test:test.skip;
async function connect(database){
  for(let i=0;i<40;i++){
    const pool=new sql.ConnectionPool({server:'127.0.0.1',user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database,options:{encrypt:false,trustServerCertificate:true},connectionTimeout:4000,requestTimeout:30000});
    try{await pool.connect();return pool;}catch(e){await pool.close().catch(()=>{});if(i===39)throw e;await new Promise(r=>setTimeout(r,1000));}
  }
}
const draft=()=>({name:'Foundation workflow',viewKey:'STANDARD_V1',marketplace:'amazon.in',assigneeIds:['worker'],reviewerId:'reviewer',slaHours:8,workflow:{schemaVersion:'2.0',phases:[{key:'check',title:'Check',activities:[{key:'verify',title:'Verify',instructions:'Inspect evidence',type:'CHECKLIST',required:true,evidenceRequired:false,validatorKey:'BOOLEAN_CONFIRMED',fields:[{key:'done',label:'Done',type:'boolean',required:true}]}]}]}});
run('actual replacement migration, canonical admission, retirement, scope and rollback on SQL Server',async()=>{
  const db='TasksReplacement_'+crypto.randomUUID().replace(/-/g,'').slice(0,20);
  const master=await connect('master');
  const flags=['PEMS_REPLACEMENT_FOUNDATION_ENABLED','PEMS_PIN_VIEW_SNAPSHOTS','PEMS_STRICT_ACTIVITY_GATES','PEMS_V2_EXECUTION_ENABLED','PEMS_REPLACEMENT_EXECUTION_ENABLED'];
  const old=Object.fromEntries(flags.map(k=>[k,process.env[k]]));flags.slice(0,-1).forEach(k=>process.env[k]='true');delete process.env.PEMS_REPLACEMENT_EXECUTION_ENABLED;
  const q=statement=>mockPool.request().query(statement);
  try{
    await master.request().query('CREATE DATABASE ['+db+']');
    mockPool=await connect(db);
    await q("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END");
    await q(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
    await migration.up(mockPool,sql);await migration.up(mockPool,sql);
    await studioMigration.up(mockPool,sql);await studioMigration.up(mockPool,sql);
    await executionMigration.up(mockPool,sql);await executionMigration.up(mockPool,sql);
    await expect(foundation.retireTemplate({templateId:'legacy',actorId:'worker'})).rejects.toMatchObject({status:403});
    await expect(service.deleteTemplate('legacy','admin')).resolves.toMatchObject({retired:true,alreadyRetired:false});
    await expect(service.deleteTemplate('legacy','admin')).resolves.toMatchObject({alreadyRetired:true});
    expect((await q("SELECT IsActive,AutoAssign,RetiredBy,NextScheduledDate FROM dbo.PemsTaskTemplates WHERE Id='legacy'")).recordset[0]).toMatchObject({IsActive:false,AutoAssign:false,RetiredBy:'admin',NextScheduledDate:null});
    for(const t of ['PemsTaskInstances','PemsEvidence','PemsTaskReviews','PemsTaskAuditLogs'])expect((await q('SELECT COUNT(*) n FROM dbo.'+t)).recordset[0].n).toBe(1);
    await expect(q("UPDATE dbo.PemsTaskTemplates SET IsActive=1 WHERE Id='legacy'")).rejects.toThrow();
    await expect(q("INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,Status) VALUES('bad','BAD','legacy','DRAFT')")).rejects.toThrow();
    await expect(q("DELETE dbo.PemsTaskTemplates WHERE Id='new'")).rejects.toThrow();
    const before=Number((await q('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions')).recordset[0].n);
    await expect(foundation.previewStudioDefinition({actorId:'worker',definition:draft()})).rejects.toMatchObject({status:403});
    const preview=await foundation.previewStudioDefinition({actorId:'admin',definition:{...draft(),viewKey:'GUIDED_V1',schedule:{frequency:'DAILY',timeZone:'Asia/Kolkata',localTime:'09:00'}}});
    expect(preview).toMatchObject({publishable:true,schedulingActive:false,scope:{assigneeCount:1,portfolioCount:2}});
    expect(Number((await q('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions')).recordset[0].n)).toBe(before);
    const created=await foundation.createStudioDraft({actorId:'admin',definition:preview.definition});
    await expect(foundation.getStudioVersion({actorId:'worker',templateId:created.templateId,versionId:created.id})).rejects.toMatchObject({status:403});
    await expect(foundation.getStudioVersion({actorId:'admin',templateId:created.templateId,versionId:created.id})).resolves.toMatchObject({status:'DRAFT',definition:{viewKey:'GUIDED_V1'}});
    await expect(foundation.createStudioDraft({actorId:'admin',templateId:'new',definition:draft()})).rejects.toMatchObject({code:'TASK_STUDIO_LEGACY'});
    await expect(q("UPDATE dbo.PemsTaskTemplates SET IsActive=1 WHERE Id='"+created.templateId+"'")).rejects.toThrow();
    await expect(q("INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,Status) VALUES('blocked','BLOCKED','"+created.templateId+"','DRAFT')")).rejects.toThrow();
    await expect(foundation.publishVersion({actorId:'admin',templateId:created.templateId,versionId:created.id,expectedRevision:0})).resolves.toMatchObject({status:'PUBLISHED'});
    const d=await foundation.createDraft({templateId:'new',actorId:'admin',definition:draft()});
    const u=await foundation.updateDraft({templateId:'new',versionId:d.id,actorId:'admin',expectedRevision:0,definition:{...draft(),name:'Reviewed title'}});
    expect(u.revision).toBe(1);
    await expect(foundation.updateDraft({templateId:'new',versionId:d.id,actorId:'admin',expectedRevision:0,definition:draft()})).rejects.toMatchObject({code:'TASK_VERSION_CONFLICT'});
    const publish=()=>foundation.publishVersion({templateId:'new',versionId:d.id,actorId:'admin',expectedRevision:1});
    await expect(publish()).resolves.toMatchObject({status:'PUBLISHED',alreadyPublished:false});
    await expect(publish()).resolves.toMatchObject({alreadyPublished:true});
    await expect(q("UPDATE dbo.PemsTaskTemplateVersions SET Revision=Revision+1 WHERE TemplateId='new'")).rejects.toThrow();
    await expect(q("UPDATE dbo.PemsTaskTemplates SET AutoAssign=1 WHERE Id='new'")).rejects.toThrow();
    const args={templateId:'new',versionId:d.id,actorId:'admin',assigneeId:'worker',occurrenceAtUtc:'2026-11-30T09:00:00.000Z'};
    const pair=await Promise.all([foundation.admitOccurrence(args),foundation.admitOccurrence(args)]);
    expect(pair[0].id).toBe(pair[1].id);expect(pair.filter(x=>!x.reused)).toHaveLength(1);
    const id=pair[0].id;
    const result=await foundation.getOccurrence({taskId:id,actorId:'worker',limit:1});
    expect(result.task).toMatchObject({Status:'DRAFT',ReplacementVersionId:d.id});
    expect(result.pagination.total).toBe(2);
    const rows=await foundation.getOccurrence({taskId:id,actorId:'worker'});
    expect(rows.items.map(x=>x.CatalogId).sort()).toEqual(['a1','a2']);
    expect(rows.items.map(x=>x.AsinCode)).toEqual(['SAME','SAME']);
    await expect(foundation.employeeWorkspaceStatus({actorId:'worker'})).resolves.toMatchObject({enabled:true,executionEnabled:false});
    await expect(foundation.listEmployeeWorkspace({actorId:'worker'})).resolves.toMatchObject({pagination:{total:1},tasks:[{id,status:'DRAFT',portfolioCount:2}]});
    await expect(foundation.getEmployeeWorkspace({actorId:'worker',taskId:id})).resolves.toMatchObject({task:{id,status:'DRAFT'},portfolioCount:2,plan:{progress:{required:1,completed:0,readyForSubmission:false}},executionEnabled:false});
    await expect(foundation.getEmployeeWorkspace({actorId:'reviewer',taskId:id})).rejects.toMatchObject({status:403});
    expect((await q("SELECT Title,ActivityCount,ViewDefinitionSnapshot FROM dbo.PemsTaskInstances WHERE Source='REPLACEMENT'")).recordset[0]).toMatchObject({Title:'Reviewed title',ActivityCount:1});
    await expect(q("UPDATE dbo.PemsTaskInstances SET Status='ASSIGNED' WHERE Source='REPLACEMENT'")).rejects.toThrow();
    const second=await foundation.createDraft({templateId:'new',actorId:'admin',definition:{...draft(),name:'Second title'}});
    await foundation.publishVersion({templateId:'new',versionId:second.id,actorId:'admin',expectedRevision:0});
    await expect(foundation.admitOccurrence({...args,versionId:second.id})).resolves.toMatchObject({id,versionId:d.id,reused:true});
    await q("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    await expect(foundation.getOccurrence({taskId:id,actorId:'worker'})).rejects.toMatchObject({status:403});
    await expect(foundation.listEmployeeWorkspace({actorId:'worker'})).resolves.toMatchObject({tasks:[],pagination:{total:0}});
    await expect(foundation.getEmployeeWorkspace({actorId:'worker',taskId:id})).rejects.toMatchObject({status:403});
    await expect(foundation.admitOccurrence(args)).rejects.toMatchObject({status:403});
    await q("INSERT dbo.UserSellers VALUES('worker','s2')");
    await q("CREATE TRIGGER dbo.TR_Test_FailItem ON dbo.PemsTaskCatalogItems AFTER INSERT AS BEGIN THROW 51999,'Injected item failure.',1; END");
    await expect(foundation.admitOccurrence({...args,occurrenceAtUtc:'2026-12-01T09:00:00.000Z'})).rejects.toThrow();
    await q('DROP TRIGGER dbo.TR_Test_FailItem');
    expect((await q("SELECT COUNT(*) n FROM dbo.PemsTaskInstances WHERE Source='REPLACEMENT'")).recordset[0].n).toBe(1);
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsActivities')).recordset[0].n).toBe(1);
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsTaskBrands')).recordset[0].n).toBe(2);
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsTaskAuditLogs')).recordset[0].n).toBe(2);
    await q("INSERT dbo.PemsTaskIncidents(Id,OpeningItemId,SellerId,Marketplace,CatalogId,SignalCode) SELECT 'incident',Id,SellerId,Marketplace,CatalogId,SignalCode FROM dbo.PemsTaskCatalogItems WHERE CatalogId='a1'");
    await expect(q("INSERT dbo.PemsTaskIncidents(Id,OpeningItemId,SellerId,Marketplace,CatalogId,SignalCode) SELECT 'duplicate',Id,SellerId,Marketplace,CatalogId,SignalCode FROM dbo.PemsTaskCatalogItems WHERE CatalogId='a1'")).rejects.toThrow();
    await expect(q("INSERT dbo.PemsTaskIncidents(Id,OpeningItemId,SellerId,Marketplace,CatalogId,SignalCode) SELECT 'foreign',Id,'s2',Marketplace,CatalogId,SignalCode FROM dbo.PemsTaskCatalogItems WHERE CatalogId='a1'")).rejects.toThrow();
    await expect(foundation.employeeCommand({actorId:'worker',taskId:id,command:{requestId:'disabled',expectedRevision:0,command:'ACCEPT'}})).rejects.toMatchObject({code:'TASK_EXECUTION_DISABLED'});
    process.env.PEMS_REPLACEMENT_EXECUTION_ENABLED='true';
    const conditional=draft();
    conditional.viewKey='GUIDED_V1';
    conditional.workflow.phases[0].activities[0].validatorKey='FIELDS_VALID';
    conditional.workflow.phases[0].activities.push({key:'investigate',title:'Investigate',instructions:'Record issue and attach proof.',type:'FORM_INPUT',required:true,evidenceRequired:true,validatorKey:'FIELDS_VALID',fields:[{key:'reason',label:'Reason',type:'text',required:true}],visibleWhen:{field:'verify.done',operator:'equals',value:true}});
    const cv=await foundation.createStudioDraft({actorId:'admin',definition:conditional});
    await foundation.publishVersion({actorId:'admin',templateId:cv.templateId,versionId:cv.id,expectedRevision:0});
    const ca={actorId:'admin',templateId:cv.templateId,versionId:cv.id,assigneeId:'worker',occurrenceAtUtc:'2026-12-02T09:00:00.000Z',release:true};
    const admitted=await foundation.admitOccurrence(ca);
    const tid=admitted.id;
    await expect(foundation.admitOccurrence(ca)).resolves.toMatchObject({id:tid,reused:true,status:'ASSIGNED'});
    const detail=()=>foundation.getEmployeeWorkspace({actorId:'worker',taskId:tid});
    const command=body=>foundation.employeeCommand({actorId:'worker',taskId:tid,command:body});
    const get=async key=>(await detail()).plan.phases[0].activities.find(a=>a.key===key);
    let w=await detail();expect(w.task).toMatchObject({status:'ASSIGNED',revision:1});
    await expect(foundation.employeeCommand({actorId:'reviewer',taskId:tid,command:{requestId:'foreign',expectedRevision:1,command:'ACCEPT'}})).rejects.toMatchObject({status:403});
    await expect(command({requestId:'early',expectedRevision:1,command:'SUBMIT'})).rejects.toMatchObject({code:'TASK_EXECUTION_STATE_INVALID'});
    const accept={requestId:'accept',expectedRevision:1,command:'ACCEPT'};
    await expect(command(accept)).resolves.toMatchObject({status:'ACCEPTED',revision:2});
    await expect(command(accept)).resolves.toMatchObject({replayed:true,revision:2});
    await expect(command({...accept,command:'START'})).rejects.toMatchObject({code:'TASK_EXECUTION_REVISION_CONFLICT'});
    await command({requestId:'start',expectedRevision:2,command:'START'});
    let a=await get('verify'),b=await get('investigate');
    const step=async(key,cmd,requestId,other={})=>{
      const d=await detail();const a=d.plan.phases[0].activities.find(x=>x.key===key);
      return command({requestId,expectedRevision:d.task.revision,command:cmd,activityId:a.activityId,activityRevision:a.revision,...other});
    };
    await expect(step('investigate','SAVE','hidden',{output:{reason:'x'}})).rejects.toThrow();
    await step('verify','SAVE','save1',{output:{done:true}});
    expect((await get('verify')).completed).toBe(false);
    expect((await get('investigate')).visibility).toBe('WAITING');
    await step('verify','COMPLETE','complete1');
    expect((await get('investigate')).visibility).toBe('VISIBLE');
    await step('investigate','SAVE','save2',{output:{reason:'inventory'}});
    await expect(step('investigate','COMPLETE','missing-proof')).rejects.toMatchObject({status:400});
    const file={name:'proof.pdf',mime:'application/pdf',base64:Buffer.from('%PDF-1.4\nfixture').toString('base64')};
    const proof=await step('investigate','EVIDENCE','attach1',{file});
    await expect(foundation.downloadEmployeeEvidence({actorId:'worker',taskId:tid,evidenceId:proof.evidenceId})).resolves.toMatchObject({name:'proof.pdf'});
    await expect(foundation.downloadEmployeeEvidence({actorId:'worker',taskId:id,evidenceId:proof.evidenceId})).rejects.toMatchObject({status:404});
    await step('investigate','COMPLETE','complete2');
    await step('verify','REOPEN','reopen');
    expect((await get('investigate'))).toMatchObject({visibility:'WAITING',completed:false,evidenceCount:0});
    await step('verify','SAVE','save3',{output:{done:false}});
    await step('verify','COMPLETE','complete3');
    w=await detail();expect(w.plan.progress).toMatchObject({skipped:1,readyForSubmission:true});
    await expect(q("UPDATE dbo.PemsActivities SET IsCompleted=1 WHERE TaskInstanceId='"+tid+"'")).rejects.toThrow();
    await expect(q("UPDATE dbo.PemsTaskInstances SET Status='APPROVED' WHERE Id='"+tid+"'")).rejects.toThrow();
    await q("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    await expect(command({requestId:'revoked',expectedRevision:w.task.revision,command:'SUBMIT'})).rejects.toMatchObject({status:403});
    await q("INSERT dbo.UserSellers VALUES('worker','s2')");
    const submit={requestId:'submit',expectedRevision:w.task.revision,command:'SUBMIT'};
    const receipts=await Promise.all([command(submit),command(submit)]);
    expect(receipts[0].submissionId).toBe(receipts[1].submissionId);
    expect(receipts[0].status).toBe('SUBMITTED');
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsReplacementSubmissions')).recordset[0].n).toBe(1);
    await expect(q("UPDATE dbo.PemsReplacementSubmissions SET Revision=Revision+1")).rejects.toThrow();
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsReplacementWriteGrants')).recordset[0].n).toBe(0);
    await expect(step('verify','REOPEN','after-submit')).rejects.toMatchObject({code:'TASK_EXECUTION_STATE_INVALID'});
  } finally{
    if(mockPool)await mockPool.close().catch(()=>{});
    await master.request().query("IF DB_ID('"+db+"') IS NOT NULL BEGIN ALTER DATABASE ["+db+"] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ["+db+"]; END;").catch(()=>{});
    await master.close();
    for(const k of flags){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}
  }
},180000);
