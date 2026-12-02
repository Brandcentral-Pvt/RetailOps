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
const oversight=require('../../services/pems/replacementOversightService');
const studioMigration=require('../../migrations/116_tasks_replacement_studio');
const executionMigration=require('../../migrations/117_tasks_replacement_execution');
const buyBoxMigration=require('../../migrations/118_tasks_buy_box_workspace');
const reviewMigration=require('../../migrations/119_tasks_replacement_review');
const runtimeControlMigration=require('../../migrations/120_tasks_runtime_control');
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
  const flags=['PEMS_REPLACEMENT_FOUNDATION_ENABLED','PEMS_PIN_VIEW_SNAPSHOTS','PEMS_STRICT_ACTIVITY_GATES','PEMS_V2_EXECUTION_ENABLED','PEMS_REPLACEMENT_EXECUTION_ENABLED','PEMS_REPLACEMENT_REVIEW_ENABLED'];
  const old=Object.fromEntries(flags.map(k=>[k,process.env[k]]));flags.slice(0,4).forEach(k=>process.env[k]='true');delete process.env.PEMS_REPLACEMENT_EXECUTION_ENABLED;delete process.env.PEMS_REPLACEMENT_REVIEW_ENABLED;
  // Driver stacks otherwise omit the application query that failed. These are
  // disposable fixture statements only; bound values and credentials stay out.
  const originalQuery=sql.Request.prototype.query;
  sql.Request.prototype.query=async function(statement,...args){
    const caller=new Error('SQL fixture call site').stack;
    try{return await originalQuery.call(this,statement,...args);}
    catch(e){e.stack+='\nSQL fixture statement: '+String(statement).slice(0,1800)+'\n'+caller;throw e;}
  };
  const q=statement=>mockPool.request().query(statement);
  try{
    await master.request().query('CREATE DATABASE ['+db+']');
    mockPool=await connect(db);
    await q("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END");
    await q(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
    await migration.up(mockPool,sql);await migration.up(mockPool,sql);
    await studioMigration.up(mockPool,sql);await studioMigration.up(mockPool,sql);
    await executionMigration.up(mockPool,sql);await executionMigration.up(mockPool,sql);
    await buyBoxMigration.up(mockPool,sql);await buyBoxMigration.up(mockPool,sql);
    await reviewMigration.up(mockPool,sql);await reviewMigration.up(mockPool,sql);
    await runtimeControlMigration.up(mockPool,sql);await runtimeControlMigration.up(mockPool,sql);
    expect((await q('SELECT Mode,Epoch FROM dbo.TasksRuntimeControl WHERE ControlId=1')).recordset[0]).toEqual({Mode:'OPEN',Epoch:0});
    expect((await q("SELECT OBJECT_ID('dbo.TR_TasksControl_PemsTaskEvents','TR') AS Id")).recordset[0].Id).toBeTruthy();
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
    // The single template library identifies the correct editor from durable
    // versions and blocks every legacy mutation path for versioned identities.
    await expect(service.getTemplates({generation:'all',limit:1})).resolves.toMatchObject({pagination:{total:3}});
    await expect(service.getTemplates({generation:'legacy'})).resolves.toMatchObject({pagination:{total:2}});
    await expect(service.getTemplates({generation:'replacement'})).resolves.toMatchObject({pagination:{total:1},templates:[{Id:created.templateId,isReplacement:true,latestVersionId:created.id,latestVersionStatus:'DRAFT'}]});
    await expect(service.getTemplateSummary({generation:'replacement'})).resolves.toMatchObject({total:1,active:0,automatic:0});
    await expect(service.getTemplateById(created.templateId)).resolves.toMatchObject({isReplacement:true,latestVersionId:created.id});
    await expect(service.getTemplateById('legacy')).resolves.toMatchObject({isReplacement:false});
    await expect(service.updateTemplate(created.templateId,{name:'Wrong editor'})).rejects.toMatchObject({code:'TASK_TEMPLATE_STUDIO_REQUIRED'});
    await expect(service.upsertAssignmentRules(created.templateId,{})).rejects.toMatchObject({code:'TASK_TEMPLATE_STUDIO_REQUIRED'});
    await expect(service.saveTemplateConfig({id:created.templateId,template:{isActive:false}})).rejects.toMatchObject({code:'TASK_TEMPLATE_STUDIO_REQUIRED'});
    await expect(service.createInstance({templateId:created.templateId,status:'DRAFT'})).rejects.toMatchObject({code:'TASK_TEMPLATE_STUDIO_REQUIRED'});
    await expect(foundation.getStudioVersion({actorId:'worker',templateId:created.templateId,versionId:created.id})).rejects.toMatchObject({status:403});
    await expect(foundation.getStudioVersion({actorId:'admin',templateId:created.templateId,versionId:created.id})).resolves.toMatchObject({status:'DRAFT',definition:{viewKey:'GUIDED_V1'}});
    await expect(foundation.createStudioDraft({actorId:'admin',templateId:'new',definition:draft()})).rejects.toMatchObject({code:'TASK_STUDIO_LEGACY'});
    await expect(q("UPDATE dbo.PemsTaskTemplates SET IsActive=1 WHERE Id='"+created.templateId+"'")).rejects.toThrow();
    await expect(q("INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,Status) VALUES('blocked','BLOCKED','"+created.templateId+"','DRAFT')")).rejects.toThrow();
    await expect(foundation.publishVersion({actorId:'admin',templateId:created.templateId,versionId:created.id,expectedRevision:0})).resolves.toMatchObject({status:'PUBLISHED'});
    await expect(service.createInstance({templateId:created.templateId,status:'DRAFT'})).rejects.toMatchObject({code:'TASK_TEMPLATE_STUDIO_REQUIRED'});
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
    await expect(foundation.listStudioVersions({actorId:'admin',templateId:created.templateId})).resolves.toMatchObject({pagination:{total:1},versions:[{id:created.id,templateId:created.templateId}]});
    await expect(foundation.listStudioVersions({actorId:'admin',templateId:'new'})).resolves.toMatchObject({pagination:{total:2}});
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
    // Explicit disposable observations exercise the SQL classifier without any provider call.
    const bd={...draft(),name:'Buy Box',viewKey:'BUY_BOX_V1',buyBox:{context:'CREATORS_DEFAULT_IN',maxObservationAgeMinutes:60,merchantMappings:[{sellerId:'s1',merchantIds:['OUR1']},{sellerId:'s2',merchantIds:['OUR2']}]}};
    await expect(foundation.previewStudioDefinition({actorId:'admin',definition:{...bd,buyBox:{...bd.buyBox,merchantMappings:bd.buyBox.merchantMappings.slice(0,1)}}})).rejects.toMatchObject({code:'TASK_BBX_MAPPING_REQUIRED'});
    const bv=await foundation.createStudioDraft({actorId:'admin',definition:bd});
    await foundation.publishVersion({actorId:'admin',templateId:bv.templateId,versionId:bv.id,expectedRevision:0});
    const bt=await foundation.admitOccurrence({actorId:'admin',templateId:bv.templateId,versionId:bv.id,assigneeId:'worker',occurrenceAtUtc:'2026-12-03T09:00:00.000Z',release:true});
    await expect(oversight.submissionItems({actorId:'admin',taskId:bt.id,query:{mode:'operations'}})).resolves.toMatchObject({applicable:true,submissionId:null,items:[],pagination:{total:0}});
    const buyBox=()=>foundation.getBuyBoxWorkspace({actorId:'worker',taskId:bt.id,query:{limit:1}});
    let bx=await buyBox();expect(bx.summary).toMatchObject({eligible:2,unknown:2,pendingActions:2});
    expect(bx.items).toHaveLength(1);
    await q("INSERT dbo.PemsBbxObservations(Id,RunId,RequestId,SellerId,CatalogId,AsinCode,Marketplace,ContextKey,Provider,Kind,WinnerMerchantId,Diagnostic,ReceivedAtUtc,ObservedAtUtc,PayloadHash) VALUES ('ob1','run1','req1','s1','a1','SAME','amazon.in','CREATORS_DEFAULT_IN','FIXTURE','MARKED_WINNER','OUR1','FIXTURE',SYSUTCDATETIME(),DATEADD(SECOND,-1,SYSUTCDATETIME()),REPLICATE('a',64)),('ob2','run2','req2','s2','a2','SAME','amazon.in','CREATORS_DEFAULT_IN','FIXTURE','MARKED_WINNER','OUR1','FIXTURE',SYSUTCDATETIME(),DATEADD(SECOND,-1,SYSUTCDATETIME()),REPLICATE('b',64))");
    bx=await buyBox();expect(bx.summary).toMatchObject({won:1,lost:1,unknown:0,pendingActions:1});
    const lost=(await foundation.getBuyBoxWorkspace({actorId:'worker',taskId:bt.id,query:{outcome:'LOST'}})).items[0];
    expect(lost).toMatchObject({sellerId:'s2',catalogId:'a2',observationId:'ob2'});
    await expect(foundation.getBuyBoxWorkspace({actorId:'reviewer',taskId:bt.id,query:{}})).rejects.toMatchObject({status:403});
    const bdeta=()=>foundation.getEmployeeWorkspace({actorId:'worker',taskId:bt.id});
    const bcmd=async(command,requestId,extra={})=>foundation.employeeCommand({actorId:'worker',taskId:bt.id,command:{command,requestId,expectedRevision:(await bdeta()).task.revision,...extra}});
    await bcmd('ACCEPT','bbx_accept');await bcmd('START','bbx_start');
    const check=(await bdeta()).plan.phases[0].activities[0];
    await bcmd('SAVE','bbx_save',{activityId:check.activityId,activityRevision:check.revision,output:{done:true}});
    const saved=(await bdeta()).plan.phases[0].activities[0];
    const olderBbxProof=await bcmd('EVIDENCE','bbx_old_proof',{activityId:saved.activityId,activityRevision:saved.revision,file:{...file,name:'earlier-proof.pdf'}});
    const earlierAttachment=(await bdeta()).plan.phases[0].activities[0];
    await bcmd('SAVE','bbx_resave',{activityId:earlierAttachment.activityId,activityRevision:earlierAttachment.revision,output:{done:true}});
    const savedAgain=(await bdeta()).plan.phases[0].activities[0];
    const bbxProof=await bcmd('EVIDENCE','bbx_proof',{activityId:savedAgain.activityId,activityRevision:savedAgain.revision,file});
    const withProof=(await bdeta()).plan.phases[0].activities[0];
    await bcmd('COMPLETE','bbx_done',{activityId:withProof.activityId,activityRevision:withProof.revision});
    await expect(bcmd('SUBMIT','bbx_early')).rejects.toMatchObject({code:'TASK_BBX_ACTIONS_PENDING'});
    await expect(bcmd('BBX_ACTION','bbx_wrong',{buyBoxAction:{itemId:lost.id,observationId:'ob1',reason:'UNKNOWN',disposition:'WAITING_SELLER',note:'Await seller confirmation'}})).rejects.toMatchObject({code:'TASK_BBX_OBSERVATION_CHANGED'});
    const action=await bcmd('BBX_ACTION','bbx_action',{buyBoxAction:{itemId:lost.id,observationId:'ob2',reason:'INVENTORY',disposition:'WAITING_SELLER',note:'Await seller confirmation',evidenceId:olderBbxProof.evidenceId}});expect(action.actionId).toBeTruthy();
    const history=await foundation.getBuyBoxItemHistory({actorId:'worker',taskId:bt.id,itemId:lost.id});expect(history.actions).toHaveLength(1);expect(history.observations[0].id).toBe('ob2');
    await expect(foundation.getBuyBoxItemHistory({actorId:'worker',taskId:id,itemId:lost.id})).rejects.toThrow();
    bx=await buyBox();expect(bx.summary).toMatchObject({lost:1,actionsRecorded:1,pendingActions:0});
    const bbxSubmission=await bcmd('SUBMIT','bbx_submit');expect(bbxSubmission.status).toBe('SUBMITTED');
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsBbxSubmissionItems')).recordset[0].n).toBe(2);
    expect((await q("SELECT COUNT(*) n FROM dbo.PemsTaskIncidents WHERE SignalCode='BUY_BOX' AND ClosedAtUtc IS NULL")).recordset[0].n).toBe(1);
    await expect(q("UPDATE dbo.PemsBbxObservations SET WinnerMerchantId='OUR2' WHERE Id='ob2'")).rejects.toThrow();
    // Later provider observations must not rewrite the ASIN state submitted for review.
    await q("INSERT dbo.PemsBbxObservations(Id,RunId,RequestId,SellerId,CatalogId,AsinCode,Marketplace,ContextKey,Provider,Kind,WinnerMerchantId,Diagnostic,ReceivedAtUtc,ObservedAtUtc,PayloadHash) VALUES ('ob3','run3','req3','s2','a2','SAME','amazon.in','CREATORS_DEFAULT_IN','FIXTURE','MARKED_WINNER','OUR2','FIXTURE',SYSUTCDATETIME(),DATEADD(SECOND,-1,SYSUTCDATETIME()),REPLICATE('c',64))");
    const sealedFirst=await oversight.submissionItems({actorId:'reviewer',taskId:bt.id,query:{mode:'reviews',limit:1}});
    expect(sealedFirst).toMatchObject({applicable:true,submissionId:bbxSubmission.submissionId,pagination:{total:2,page:1,limit:1}});
    expect(sealedFirst.items).toHaveLength(1);expect(sealedFirst.items[0]).toMatchObject({sellerId:'s1',asinCode:'SAME',outcome:'WON',observationId:'ob1'});
    const sealedSecond=await oversight.submissionItems({actorId:'reviewer',taskId:bt.id,query:{mode:'reviews',limit:1,page:2}});
    expect(sealedSecond.items).toHaveLength(1);expect(sealedSecond.items[0]).toMatchObject({id:lost.id,sellerId:'s2',asinCode:'SAME',outcome:'LOST',observationId:'ob2',winnerMerchantId:'OUR1',actionId:action.actionId,reason:'INVENTORY',disposition:'WAITING_SELLER',note:'Await seller confirmation',evidenceId:olderBbxProof.evidenceId,actionActorId:'worker'});
    await expect(oversight.submissionItems({actorId:'reviewer',taskId:tid,query:{mode:'reviews'}})).resolves.toMatchObject({applicable:false,items:[],pagination:{total:0}});
    await expect(oversight.submissionItems({actorId:'reviewer',taskId:id,query:{mode:'reviews'}})).rejects.toMatchObject({status:404});
    await expect(oversight.submissionItems({actorId:'admin',taskId:bt.id,query:{mode:'reviews'}})).rejects.toMatchObject({status:404});
    // Consolidated operations/review/report reads use the same canonical tasks.
    // Two submitted tasks and one unreleased task remain distinct from legacy.
    const ops=await oversight.list({actorId:'admin',query:{mode:'operations',limit:1}});
    expect(ops).toMatchObject({pagination:{total:3,limit:1},summary:{total:3,draft:1,submitted:2},decisionsEnabled:false,verificationEnabled:false});
    expect(ops.tasks).toHaveLength(1);
    await expect(oversight.list({actorId:'admin',query:{mode:'operations',sellerId:'s1'}})).resolves.toMatchObject({pagination:{total:3}});
    await expect(oversight.list({actorId:'admin',query:{mode:'operations',sellerId:'ajio'}})).resolves.toMatchObject({pagination:{total:0},summary:{total:0}});
    expect((await oversight.list({actorId:'admin',query:{mode:'reports'}})).summary).toEqual(ops.summary);
    await expect(oversight.list({actorId:'worker',query:{mode:'operations'}})).rejects.toMatchObject({status:403});
    await expect(oversight.list({actorId:'admin',query:{mode:'reviews'}})).resolves.toMatchObject({pagination:{total:0},tasks:[]});
    await expect(oversight.list({actorId:'reviewer',query:{mode:'reviews'}})).resolves.toMatchObject({pagination:{total:2},summary:{submitted:2}});
    await expect(oversight.detail({actorId:'reviewer',mode:'reviews',taskId:id})).rejects.toMatchObject({status:404});
    const reviewed=await oversight.detail({actorId:'reviewer',mode:'reviews',taskId:bt.id});
    expect(reviewed).toMatchObject({task:{id:bt.id,status:'SUBMITTED',itemCount:2},submission:{id:bbxSubmission.submissionId},decisionsEnabled:false});
    expect(reviewed.evidence.map(e=>e.id)).toEqual(expect.arrayContaining([bbxProof.evidenceId,olderBbxProof.evidenceId]));
    expect(reviewed.evidence).toHaveLength(2);
    expect(reviewed.evidence.find(e=>e.id===olderBbxProof.evidenceId)).toMatchObject({currentEpoch:0});
    await expect(oversight.downloadEvidence({actorId:'reviewer',mode:'reviews',taskId:bt.id,evidenceId:olderBbxProof.evidenceId})).resolves.toMatchObject({name:'earlier-proof.pdf'});
    await expect(oversight.downloadEvidence({actorId:'reviewer',mode:'reviews',taskId:bt.id,evidenceId:bbxProof.evidenceId})).resolves.toMatchObject({name:'proof.pdf'});
    // The earlier PDF was invalidated before submission and must not appear in
    // review or be downloadable by guessing its ID. Managers retain history.
    expect((await oversight.detail({actorId:'reviewer',mode:'reviews',taskId:tid})).evidence).toEqual([]);
    await expect(oversight.downloadEvidence({actorId:'reviewer',mode:'reviews',taskId:tid,evidenceId:proof.evidenceId})).rejects.toMatchObject({status:404});
    await expect(oversight.downloadEvidence({actorId:'admin',mode:'operations',taskId:tid,evidenceId:proof.evidenceId})).resolves.toMatchObject({name:'proof.pdf'});
    await expect(oversight.downloadEvidence({actorId:'reviewer',mode:'reviews',taskId:bt.id,evidenceId:proof.evidenceId})).rejects.toMatchObject({status:404});
    // A scoped manager and reviewer lose every aggregate, detail and download
    // for a mixed task as soon as one required seller assignment is revoked.
    await q("INSERT dbo.Roles VALUES('scoped-manager','brand_manager','Scoped manager',1),('scoped-reviewer','brand_manager','Scoped reviewer',1); INSERT dbo.Permissions VALUES('manage','tasks_manage'),('amazon-grant','marketplace_amazon'),('ajio-grant','marketplace_ajio'); INSERT dbo.RolePermissions VALUES('scoped-manager','view'),('scoped-manager','manage'),('scoped-reviewer','view'),('scoped-reviewer','approve'); INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin) VALUES('manager','scoped-manager',1,0,0); UPDATE dbo.Users SET RoleId='scoped-reviewer' WHERE Id='reviewer'; INSERT dbo.UserSellers VALUES('manager','s1'),('manager','s2'),('reviewer','s1'),('reviewer','s2');");
    await expect(oversight.list({actorId:'manager',query:{mode:'operations'}})).resolves.toMatchObject({pagination:{total:3}});
    await q("DELETE dbo.UserSellers WHERE SellerId='s2' AND UserId IN ('manager','reviewer')");
    for(const [actorId,view] of [['manager','operations'],['reviewer','reviews']]){
      await expect(oversight.list({actorId,query:{mode:view}})).resolves.toMatchObject({tasks:[],pagination:{total:0},summary:{total:0,submitted:0}});
      await expect(oversight.detail({actorId,mode:view,taskId:bt.id})).rejects.toMatchObject({status:404});
      await expect(oversight.submissionItems({actorId,taskId:bt.id,query:{mode:view}})).rejects.toMatchObject({status:404});
      await expect(oversight.downloadEvidence({actorId,mode:view,taskId:bt.id,evidenceId:bbxProof.evidenceId})).rejects.toMatchObject({status:404});
    }
    await q("INSERT dbo.UserSellers VALUES('manager','s2'),('reviewer','s2'); INSERT dbo.RolePermissions VALUES('scoped-manager','ajio-grant')");
    await expect(oversight.list({actorId:'manager',query:{mode:'reports'}})).resolves.toMatchObject({pagination:{total:0}});
    await q("DELETE dbo.RolePermissions WHERE RoleId='scoped-manager' AND PermissionId='ajio-grant'; UPDATE dbo.Users SET IsActive=0 WHERE Id='manager'");
    await expect(oversight.status({actorId:'manager',mode:'operations'})).rejects.toMatchObject({status:403});
    await q("UPDATE dbo.Users SET IsActive=1 WHERE Id='manager'; DELETE dbo.RolePermissions WHERE RoleId='scoped-manager' AND PermissionId='manage'");
    await expect(oversight.list({actorId:'manager',query:{mode:'operations'}})).rejects.toMatchObject({status:403});
    await q("UPDATE dbo.Sellers SET Marketplace='ajio' WHERE Id='s2'");
    await expect(oversight.list({actorId:'reviewer',query:{mode:'reviews'}})).resolves.toMatchObject({pagination:{total:0}});
    await expect(oversight.detail({actorId:'reviewer',mode:'reviews',taskId:bt.id})).rejects.toMatchObject({status:404});
    await q("UPDATE dbo.Sellers SET Marketplace=NULL WHERE Id='s2'");
    await expect(oversight.list({actorId:'admin',query:{mode:'operations'}})).resolves.toMatchObject({pagination:{total:0}});
    // Phase 5: all changes below exercise real canonical SQL transactions.
    await q("UPDATE dbo.Sellers SET Marketplace='amazon.in' WHERE Id='s2'");
    const reviewDetail=taskId=>oversight.detail({actorId:'reviewer',mode:'reviews',taskId});
    const decide=async(taskId,decision,requestId,extra={})=>{
      const current=await reviewDetail(taskId);
      return oversight.reviewDecision({actorId:'reviewer',taskId,command:{requestId,decision,
        expectedRevision:current.task.revision,submissionId:current.submission.id,submissionRevision:current.submission.revision,...extra}});
    };
    const originalGeneric=await reviewDetail(tid),originalBbx=await reviewDetail(bt.id);
    const originalGenericHash=originalGeneric.submission.snapshotHash;
    const disabledDecision={requestId:'review_disabled',expectedRevision:originalGeneric.task.revision,
      submissionId:originalGeneric.submission.id,submissionRevision:originalGeneric.submission.revision,decision:'BEGIN_REVIEW'};
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:disabledDecision})).rejects.toMatchObject({code:'TASK_REVIEW_DISABLED'});
    process.env.PEMS_REPLACEMENT_REVIEW_ENABLED='true';
    await expect(oversight.status({actorId:'reviewer',mode:'reviews'})).resolves.toMatchObject({decisionsEnabled:true,verificationEnabled:false});
    await expect(foundation.employeeWorkspaceStatus({actorId:'worker'})).resolves.toMatchObject({reviewEnabled:true});
    const baseline=await foundation.employeeEvents({actorId:'worker'});
    expect(baseline).toMatchObject({events:[],hasMore:false,reconcile:true});expect(typeof baseline.cursor).toBe('string');
    // Even an administrator cannot review their own task or bypass assignment.
    await q("UPDATE dbo.Users SET RoleId='admin-role' WHERE Id='worker'");
    await expect(oversight.reviewDecision({actorId:'worker',taskId:tid,command:disabledDecision})).rejects.toMatchObject({status:404});
    await expect(oversight.reviewDecision({actorId:'admin',taskId:tid,command:disabledDecision})).rejects.toMatchObject({status:404});
    await q("UPDATE dbo.Users SET RoleId='worker-role' WHERE Id='worker'; DELETE dbo.UserSellers WHERE UserId='reviewer' AND SellerId='s2'");
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:disabledDecision})).rejects.toMatchObject({status:404});
    await q("INSERT dbo.UserSellers VALUES('reviewer','s2'); DELETE dbo.RolePermissions WHERE RoleId='scoped-reviewer' AND PermissionId='approve'");
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:disabledDecision})).rejects.toMatchObject({status:403});
    await q("INSERT dbo.RolePermissions VALUES('scoped-reviewer','approve')");
    // A failed invalidation rolls back the review, task projection and receipt.
    const outboxCount=(await q('SELECT COUNT(*) n FROM dbo.PemsReplacementOutbox')).recordset[0].n;
    await q("CREATE TRIGGER dbo.TR_Test_ReviewOutboxFailure ON dbo.PemsReplacementOutbox AFTER INSERT AS BEGIN THROW 51999,'Injected review outbox failure.',1; END");
    await expect(decide(tid,'REWORK','review_rollback',{feedback:'Recheck the evidence.'})).rejects.toThrow();
    await q('DROP TRIGGER dbo.TR_Test_ReviewOutboxFailure');
    expect((await detail()).task.revision).toBe(originalGeneric.task.revision);
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsTaskReviews WHERE ReplacementSubmissionId IS NOT NULL')).recordset[0].n).toBe(0);
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsReplacementOutbox')).recordset[0].n).toBe(outboxCount);
    expect((await q("SELECT COUNT(*) n FROM dbo.PemsReplacementCommandReceipts WHERE RequestId='review_rollback'")).recordset[0].n).toBe(0);
    // Polling concurrently with a decision must not deadlock or advance past it.
    const [begun,earlyFeed]=await Promise.all([
      decide(tid,'BEGIN_REVIEW','review_begin'),foundation.employeeEvents({actorId:'worker',cursor:baseline.cursor})]);
    const afterBegin=await foundation.employeeEvents({actorId:'worker',cursor:earlyFeed.cursor});
    expect([...earlyFeed.events,...afterBegin.events].some(e=>e.taskId===tid&&e.revision===begun.revision)).toBe(true);
    const current=await reviewDetail(tid);
    const returning={requestId:'review_return',decision:'REWORK',feedback:'Correct the submitted control.',
      expectedRevision:current.task.revision,submissionId:current.submission.id,submissionRevision:current.submission.revision};
    const competing={...returning,requestId:'review_reject',decision:'REJECT',feedback:'Provide a corrected control.'};
    const decisions=await Promise.allSettled([
      oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:returning}),
      oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:competing})]);
    expect(decisions.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(decisions.find(r=>r.status==='rejected').reason).toMatchObject({code:'TASK_REVIEW_REVISION_CONFLICT'});
    const committed=decisions.find(r=>r.status==='fulfilled').value;
    const committedCommand=committed.decision==='REWORK'?returning:competing;
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:committedCommand})).resolves.toMatchObject({reviewId:committed.reviewId,replayed:true,revision:committed.revision});
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:{...committedCommand,feedback:'Different content'}})).rejects.toMatchObject({code:'TASK_EXECUTION_REVISION_CONFLICT'});
    const returned=await detail();expect(returned.review).toMatchObject({canStartRework:true,latestDecision:{id:committed.reviewId,feedback:committedCommand.feedback}});
    expect(returned.task.revision).toBe(committed.revision);
    // Durable notifications contain only invalidation metadata, and pages do not lose entries.
    const pageOne=await foundation.employeeEvents({actorId:'worker',cursor:baseline.cursor,limit:1});
    expect(pageOne.events).toHaveLength(1);expect(pageOne.hasMore).toBe(true);
    const pageTwo=await foundation.employeeEvents({actorId:'worker',cursor:pageOne.cursor,limit:100});
    expect(pageTwo.events.some(e=>e.revision===committed.revision&&e.taskId===tid)).toBe(true);
    for(const event of [...pageOne.events,...pageTwo.events])expect(Object.keys(event).sort()).toEqual(['id','revision','taskId','type']);
    await q("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    await expect(foundation.employeeEvents({actorId:'worker',cursor:baseline.cursor})).resolves.toMatchObject({events:[]});
    await expect(detail()).rejects.toMatchObject({status:403});
    await q("INSERT dbo.UserSellers VALUES('worker','s2'); DELETE dbo.RolePermissions WHERE RoleId='scoped-reviewer' AND PermissionId='approve'");
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:committedCommand})).rejects.toMatchObject({status:403});
    await expect(oversight.events({actorId:'reviewer',mode:'reviews',cursor:'0'})).rejects.toMatchObject({status:403});
    await q("INSERT dbo.RolePermissions VALUES('scoped-reviewer','approve')");
    const beforeActivity=returned.plan.phases[0].activities[0];
    await command({requestId:'review_rework_start',expectedRevision:returned.task.revision,command:'START_REWORK'});
    const reopened=await get('verify');expect(reopened.completed).toBe(false);expect(reopened.output).toEqual(beforeActivity.output);expect(reopened.revision).toBeGreaterThan(beforeActivity.revision);
    await step('verify','COMPLETE','review_rework_complete');
    const readyAgain=await detail();
    const resubmitted=await command({requestId:'review_resubmit',expectedRevision:readyAgain.task.revision,command:'SUBMIT'});
    expect(resubmitted.submissionId).not.toBe(originalGeneric.submission.id);
    const oldStored=(await q("SELECT SnapshotHash FROM dbo.PemsReplacementSubmissions WHERE Id='"+originalGeneric.submission.id+"'")).recordset[0];expect(oldStored.SnapshotHash).toBe(originalGenericHash);
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:tid,command:{...returning,requestId:'stale_previous_submission',expectedRevision:resubmitted.revision}})).rejects.toMatchObject({code:'TASK_REVIEW_REVISION_CONFLICT'});
    const approved=await decide(tid,'APPROVE','review_approve_resubmission');
    expect(approved.status).toBe('APPROVED');expect((await detail()).review.latestDecision.decision).toBe('APPROVE');
    await expect(oversight.reviewHistory({actorId:'reviewer',taskId:tid,mode:'reviews',query:{limit:1,page:2}})).resolves.toMatchObject({historyPagination:{total:2,page:2,limit:1}});
    // Submitted Buy Box exceptions are item-qualified, immutable, and never recovered by human acceptance.
    await expect(decide(bt.id,'APPROVE','bbx_review_early')).rejects.toMatchObject({code:'TASK_REVIEW_ITEMS_PENDING'});
    await expect(decide(bt.id,'ACCEPT_ITEM','bbx_review_foreign',{itemId:rows.items[0].Id})).rejects.toMatchObject({status:404});
    const healthy=(await oversight.submissionItems({actorId:'reviewer',taskId:bt.id,query:{mode:'reviews'}})).items.find(i=>i.outcome==='WON');
    await expect(decide(bt.id,'ACCEPT_ITEM','bbx_review_healthy',{itemId:healthy.id})).rejects.toMatchObject({status:400});
    await decide(bt.id,'ACCEPT_ITEM','bbx_review_accept',{itemId:lost.id});
    await expect(reviewDetail(bt.id)).resolves.toMatchObject({review:{canApprove:true,itemSummary:{total:1,accepted:1,returned:0,pending:0}}});
    await decide(bt.id,'RETURN_ITEM','bbx_review_return_item',{itemId:lost.id,feedback:'Add the seller response to this item.'});
    await expect(reviewDetail(bt.id)).resolves.toMatchObject({review:{canApprove:false,itemSummary:{accepted:0,returned:1}}});
    await decide(bt.id,'REWORK','bbx_review_return',{feedback:'Address the returned item.'});
    const oldEpoch=(await q("SELECT ReplacementEvidenceEpoch epoch FROM dbo.PemsActivities WHERE TaskInstanceId='"+bt.id+"'")).recordset[0].epoch;
    await bcmd('START_REWORK','bbx_rework_start');
    expect((await q("SELECT ReplacementEvidenceEpoch epoch FROM dbo.PemsActivities WHERE TaskInstanceId='"+bt.id+"'")).recordset[0].epoch).toBe(oldEpoch+1);
    expect((await bdeta()).evidence.every(e=>!e.currentEpoch)).toBe(true);
    // A new competitor observation provides a stable identity for the next two rework rounds.
    await q("INSERT dbo.PemsBbxObservations(Id,RunId,RequestId,SellerId,CatalogId,AsinCode,Marketplace,ContextKey,Provider,Kind,WinnerMerchantId,Diagnostic,ReceivedAtUtc,ObservedAtUtc,PayloadHash) VALUES ('ob4','run4','req4','s2','a2','SAME','amazon.in','CREATORS_DEFAULT_IN','FIXTURE','MARKED_WINNER','OUR1','FIXTURE',SYSUTCDATETIME(),DATEADD(SECOND,-1,SYSUTCDATETIME()),REPLICATE('d',64))");
    const completeBbx=async requestId=>{const a=(await bdeta()).plan.phases[0].activities[0];return bcmd('COMPLETE',requestId,{activityId:a.activityId,activityRevision:a.revision});};
    const refreshedAction={itemId:lost.id,observationId:'ob4',reason:'UNKNOWN',disposition:'WAITING_SELLER',note:'Seller contacted again; response is pending.'};
    await completeBbx('bbx_rework_complete');await bcmd('BBX_ACTION','bbx_rework_action',{buyBoxAction:refreshedAction});
    await bcmd('SUBMIT','bbx_resubmit');
    await decide(bt.id,'REWORK','bbx_second_return',{feedback:'Confirm the seller response before acceptance.'});
    await bcmd('START_REWORK','bbx_second_start');await completeBbx('bbx_second_complete');
    await expect(buyBox()).resolves.toMatchObject({summary:{pendingActions:1,actionsRecorded:0}});
    await expect(bcmd('SUBMIT','bbx_reused_old_action')).rejects.toMatchObject({code:'TASK_BBX_ACTIONS_PENDING'});
    await bcmd('BBX_ACTION','bbx_second_action',{buyBoxAction:{...refreshedAction,note:'Recorded a new seller response after rework.'}});
    const finalBbxSubmission=await bcmd('SUBMIT','bbx_second_submit');
    await expect(oversight.reviewDecision({actorId:'reviewer',taskId:bt.id,command:{requestId:'bbx_stale_review',expectedRevision:finalBbxSubmission.revision,
      submissionId:originalBbx.submission.id,submissionRevision:originalBbx.submission.revision,decision:'APPROVE'}})).rejects.toMatchObject({code:'TASK_REVIEW_REVISION_CONFLICT'});
    await decide(bt.id,'ACCEPT_ITEM','bbx_final_accept',{itemId:lost.id});
    await decide(bt.id,'APPROVE','bbx_final_approve');
    expect((await bdeta()).task.status).toBe('APPROVED');
    expect((await q("SELECT CompletedAt FROM dbo.PemsTaskInstances WHERE Id='"+bt.id+"'")).recordset[0].CompletedAt).toBeNull();
    expect((await q("SELECT COUNT(*) n FROM dbo.PemsTaskIncidents WHERE SignalCode='BUY_BOX' AND ClosedAtUtc IS NULL")).recordset[0].n).toBe(1);
    expect((await q("SELECT Outcome,ObservationId FROM dbo.PemsBbxSubmissionItems WHERE SubmissionId='"+originalBbx.submission.id+"' AND ItemId='"+lost.id+"'")).recordset[0]).toMatchObject({Outcome:'LOST',ObservationId:'ob2'});
    await expect(q("UPDATE dbo.PemsTaskReviews SET Feedback='changed' WHERE ReplacementSubmissionId IS NOT NULL")).rejects.toThrow();
    await expect(q("DELETE dbo.PemsReplacementOutbox")).rejects.toThrow();
    expect((await q('SELECT COUNT(*) n FROM dbo.PemsReplacementWriteGrants')).recordset[0].n).toBe(0);
  } finally{
    sql.Request.prototype.query=originalQuery;
    if(mockPool)await mockPool.close().catch(()=>{});
    await master.request().query("IF DB_ID('"+db+"') IS NOT NULL BEGIN ALTER DATABASE ["+db+"] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ["+db+"]; END;").catch(()=>{});
    await master.close();
    for(const k of flags){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}
  }
},180000);
