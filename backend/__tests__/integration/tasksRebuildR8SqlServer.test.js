'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sql=require('mssql');
const core=require('../../services/tasks/coreService');
const r8=require('../../services/tasks/r8CasesCommunicationsService');
const policies=require('../../services/tasks/r8CaseCommunicationPolicy');
const names=[
 '115_tasks_replacement_foundation','116_tasks_replacement_studio',
 '117_tasks_replacement_execution','118_tasks_buy_box_workspace',
 '119_tasks_replacement_review','120_tasks_runtime_control',
 '121_tasks_canonical_contracts','122_tasks_workbook_import',
 '123_tasks_r4_management','124_tasks_business_calendars',
 '125_tasks_r5_buy_box_recovery','126_tasks_r6_oos_replenishment',
 '127_tasks_r6_oos_verification','128_tasks_r6_legacy_reconciliation',
 '129_tasks_r7_asp_reconciliation','130_tasks_r8_cases_communications','131_tasks_r9_df_order_operations'
];
const migrations=names.map(n=>require('../../migrations/'+n));
const suite=process.env.TASKS_R8_SQL_SMOKE==='1'?describe:describe.skip;
const id=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
const perms={
 admin:['*'],worker:['tasks_view','tasks_execute'],
 reviewer:['tasks_view','tasks_approve']
};
const security={
 globalUser:u=>u.Id==='admin',
 assertGlobal:u=>{if(u.Id!=='admin')throw Error('Manager access required');},
 market:v=>String(v).toLowerCase(),
 assertMarket:(_u,m)=>{if(!['amazon.in','ajio'].includes(String(m).toLowerCase()))
   throw Error('Marketplace not in approved scope');}
};
const explicitSeller=(actor,sellerId)=>{
 if(actor.Id!=='admin'&&actor.Id!=='reviewer'&&
   !(actor.Id==='worker'&&sellerId==='s1'))
   throw Error('Seller permission revoked');
};
const config=profile=>({
 clockMode:'ELAPSED_UTC',
 responseTargetsMinutes:profile==='SUPPORT_CASES'?null:
   {WHATSAPP:120,PHONE:15,EMAIL:1440},
 meetingMode:'EXPLICIT_MEETING_TIME',
 approvedSourceKeys:['MANUAL_PORTAL','MANUAL_CONTACT','EXTERNAL_RECEIPT'],
 fallbackQueue:'OPERATIONS_ESCALATION',requiresNextAction:true
});
const definition=profile=>({
 schemaVersion:1,profileKey:profile,name:profile==='SUPPORT_CASES'?
   'DLY-007 support follow-ups':'DLY-008 seller communication',
 priority:profile==='SUPPORT_CASES'?'P1':'P2',
 source:null,description:'Explicit external source and current seller follow-up',
 policy:{
   assignment:{strategy:'EXPLICIT',ownerId:'admin',assigneeIds:['worker']},
   schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata',calendarId:'reviewed-calendar'},
   deadlines:{workingMinutes:120},
   sources:{mode:'MANUAL',
     allowedSourceKeys:['MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT'],
     maxAgeMinutes:1440,minimumCoveragePct:0},
   evidence:{requiredKinds:['EXTERNAL_RECEIPT'],minimumCount:0},
   completion:{mode:'MONITORING_DISPOSITION',
     criteria:'Daily case or seller follow-up accepted independently of business resolution',
     requiredOutputKeys:['document_followup']},
   review:{mode:'HUMAN',reviewerId:'reviewer',
     fallbackQueue:'OPERATIONS_ESCALATION'},
   escalation:{ownerId:'admin',fallbackQueue:'OPERATIONS_ESCALATION',
     afterMinutes:180}
 },
 activities:[{key:'document_followup',title:'Document case and seller response',
   instructions:'Keep action owner and follow-up timestamp',
   required:true,outputKind:'TEXT',dependsOn:[]}]
});
async function connection(database){
 for(let attempt=0;attempt<50;attempt++){
   const pool=new sql.ConnectionPool({server:'127.0.0.1',port:1433,
     user:'sa',password:process.env.PEMS_TEST_SQLSERVER_PASSWORD,database,
     options:{encrypt:false,trustServerCertificate:true},
     connectionTimeout:4000,requestTimeout:90000,pool:{max:8,min:0}});
   try{await pool.connect();return pool;}catch(e){
     await pool.close().catch(()=>{});
     if(attempt===49)throw e;
     await new Promise(ok=>setTimeout(ok,700));
   }
 }
}
suite('R8 source-qualified support cases and seller response clocks on real SQL Server',()=>{
 jest.setTimeout(240000);
 let master,pool,name,studio,svc,tick,caseV,sellerV,caseTask,commTask,caseId,threadId,
   caseRevision,commRevision;
 const flags=['NODE_ENV','TASKS_R8_CASES_COMMUNICATIONS_ENABLED',
   'TASKS_TEMPLATE_STUDIO_ENABLED','TASKS_RUNTIME_CONTROL_ENABLED',
   'TASKS_R4_MANAGEMENT_ENABLED','TASKS_R5_BUY_BOX_ENABLED',
   'TASKS_R6_OOS_ENABLED','TASKS_R7_ASP_ENABLED'];
 const prior=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
 const query=(statement,params={})=>{
   const r=pool.request();for(const [key,value] of Object.entries(params))r.input(key,value);
   return r.query(statement);
 };
 const rows=async(x,p)=>(await query(x,p)).recordset;
 const deps=()=>({sql,getPool:async()=>pool,
   resolveAccessProfile:async row=>({permissions:perms[row.Id]||[]}),
   security,explicitSeller,clock:()=>new Date(tick)});
 const date=min=>new Date(tick+min*60000).toISOString();
 const asActor=(taskId,action,revision)=>({
   actorId:'worker',taskId,action,requestId:id(),expectedRevision:revision
 });
 const caseData=()=>({
   sellerId:'s1',marketplace:'amazon.in',provider:'AMAZON',
   providerAccountId:'amazon-seller-provider-01',externalCaseId:'case-101',
   category:'OOS',subject:'ASIN is out of stock',
   description:'External provider case opened to investigate current ASIN availability.',
   ownerId:'worker',externalReceipt:'external-support-case-101',
   reportedAtUtc:date(-30),nextAction:'Follow up on unresolved external issue',
   nextFollowUpAtUtc:date(300)
 });
 const threadData=()=>({
   sellerId:'s1',marketplace:'amazon.in',
   sourceAccountId:'seller-contact-account-01',
   externalThreadId:'whatsapp-thread-201',contactLabel:'Primary seller contact',
   channel:'WHATSAPP',category:'OOS',ownerId:'worker',
   subject:'Seller requested current availability update',
   receivedAtUtc:date(-30),nextAction:'Ask seller for replenishment ETA',
   nextFollowUpAtUtc:date(300),sourceReceipt:'incoming-seller-msg-201',
   sourceKey:'MANUAL_CONTACT'
 });
 const event=(eventType,overrides={})=>({
   eventType,eventAtUtc:date(-5),sourceKey:'MANUAL_CONTACT',
   note:'Manual follow-up notes attributed to the assigned brand manager',
   nextAction:'Check the agreed next reply or source update',
   nextFollowUpAtUtc:date(300),businessVerified:false,...overrides
 });
 beforeAll(async()=>{
   tick=Date.now();
   process.env.NODE_ENV='test';
   process.env.TASKS_R8_CASES_COMMUNICATIONS_ENABLED='true';
   process.env.TASKS_TEMPLATE_STUDIO_ENABLED='true';
   process.env.TASKS_RUNTIME_CONTROL_ENABLED='true';
   process.env.TASKS_R4_MANAGEMENT_ENABLED='true';
   process.env.TASKS_R5_BUY_BOX_ENABLED='true';
   process.env.TASKS_R6_OOS_ENABLED='false';
   process.env.TASKS_R7_ASP_ENABLED='false';
   name='TasksR8_'+id();master=await connection('master');
   await master.request().query('CREATE DATABASE ['+name+']');
   pool=await connection(name);
   await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
   await query(fs.readFileSync(path.join(__dirname,'../fixtures/tasksReplacementPhase1.sql'),'utf8'));
   await query("CREATE TABLE dbo.OosIncidents(Id varchar(50) PRIMARY KEY,"+
     "SellerId varchar(50),Channel varchar(30),AsinCode varchar(50),"+
     "EpisodeKey varchar(100),Status varchar(20))");
   await query("UPDATE dbo.Asins SET AsinCode='B000000001' WHERE Id='a1'");
   for(const migration of migrations){await migration.up(pool,sql);await migration.up(pool,sql);}
   await query("CREATE TABLE dbo.SchemaMigrations("+
     "Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL)");
   for(const migration of names)await query(
     'INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',
     {id:migration.slice(0,3),name:migration+'.js'});
   studio=core.makeCore(deps());svc=r8.makeR8(deps());
 });
 afterAll(async()=>{
   for(const [k,v] of Object.entries(prior)){
     if(v===undefined)delete process.env[k];else process.env[k]=v;
   }
   await pool?.close();
   if(master){
     await master.request().query('ALTER DATABASE ['+name+
       '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;DROP DATABASE ['+name+']');
     await master.close();
   }
 });
 test('migration130 reruns safely with old Tasks history and no case/contact data seeded',async()=>{
   expect((await rows("SELECT Id FROM dbo.PemsTaskInstances WHERE Id='old'")))
     .toHaveLength(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8Cases'))[0].n).toBe(0);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8Conversations'))[0].n).toBe(0);
   const result=await svc.status({actorId:'admin'});
   expect(result.enabled).toBe(true);
   expect(result.integratedMessageDeliveryAvailable).toBe(false);
   expect(result.businessResolutionCertified).toBe(false);
 });
 test('independent reviewer and explicit source/clock policies are required to publish both profiles',async()=>{
   caseV=await studio.createDraft({actorId:'admin',requestId:'r8-case-draft',
     expectedRevision:0,definition:definition('SUPPORT_CASES')});
   sellerV=await studio.createDraft({actorId:'admin',requestId:'r8-seller-draft',
     expectedRevision:0,definition:definition('SELLER_COMMUNICATION')});
   expect(caseV.readiness.policyComplete).toBe(true);
   expect(sellerV.readiness.policyComplete).toBe(true);
   await expect(svc.publish({actorId:'worker',versionId:caseV.id,requestId:id(),
     expectedRevision:0,configuration:config('SUPPORT_CASES')}))
     .rejects.toHaveProperty('status',403);
   for(const [v,p] of [[caseV,'SUPPORT_CASES'],[sellerV,'SELLER_COMMUNICATION']]){
     const args={actorId:'admin',versionId:v.id,requestId:'r8-publish-'+p,
       expectedRevision:0,configuration:config(p)};
     expect((await svc.publish(args)).status).toBe('PUBLISHED');
     expect((await svc.publish(args)).replayed).toBe(true);
     const sealed=await svc.publishedPolicy({actorId:'admin',versionId:v.id});
     expect(sealed.configHash).toBe(policies.hash(policies.config(config(p),p)));
   }
   await expect(query("UPDATE dbo.PemsR8Policies SET ConfigHash=REPLICATE('0',64)"))
     .rejects.toThrow();
 });
 test('manual DLY-007 and DLY-008 admissions preserve current seller permissions and previous R4-R7 guards',async()=>{
   const assign=async(versionId,requestId)=>svc.assign({
     actorId:'admin',requestId,expectedRevision:0,versionId,
     assigneeId:'worker',reviewerId:'reviewer',
     sellerIds:['s1'],dueAtUtc:date(600)
   });
   const first=await assign(caseV.id,'r8-case-assign');
   caseTask=first.id;caseRevision=first.revision;
   expect(first.profileKey).toBe('SUPPORT_CASES');
   expect((await assign(caseV.id,'r8-case-assign')).replayed).toBe(true);
   const second=await assign(sellerV.id,'r8-seller-assign');
   commTask=second.id;commRevision=second.revision;
   expect(second.profileKey).toBe('SELLER_COMMUNICATION');
   await expect(svc.assign({
     actorId:'admin',requestId:id(),expectedRevision:0,versionId:sellerV.id,
     assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s2'],dueAtUtc:date(600)
   })).rejects.toHaveProperty('status',403);
   const managerTasks=await svc.list({actorId:'admin',profileKey:'SUPPORT_CASES',
     mode:'management'});
   expect(managerTasks.tasks).toHaveLength(1);
   const employeeTasks=await svc.list({actorId:'worker',profileKey:'SELLER_COMMUNICATION'});
   expect(employeeTasks.tasks).toHaveLength(1);
 });
 test('same provider account case is reused, seller scope and case reference remain exact',async()=>{
   caseRevision=(await svc.command(asActor(caseTask,'ACCEPT',caseRevision))).revision;
   caseRevision=(await svc.command(asActor(caseTask,'START',caseRevision))).revision;
   const input={actorId:'worker',taskId:caseTask,requestId:'r8-case-register',
     expectedRevision:caseRevision,caseData:caseData()};
   const created=await svc.createCase(input);
   caseId=created.caseId;caseRevision=created.revision;
   expect(created.existing).toBe(false);
   expect(created.externalCaseCreated).toBe(false);
   expect((await svc.createCase(input)).replayed).toBe(true);
   expect((await svc.findExisting({
     actorId:'worker',taskId:caseTask,kind:'CASE',sellerId:'s1',
     marketplace:'amazon.in',provider:'AMAZON',
     providerAccountId:caseData().providerAccountId,
     externalCaseId:caseData().externalCaseId
   })).record.id).toBe(caseId);
   const reused=await svc.createCase({...input,requestId:'r8-case-again',
     expectedRevision:caseRevision});
   caseRevision=reused.revision;
   expect(reused.existing).toBe(true);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8Cases'))[0].n).toBe(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8TaskBindings WHERE CaseId=@id',
     {id:caseId}))[0].n).toBe(1);
   await expect(svc.createCase({...input,requestId:id(),expectedRevision:caseRevision,
     caseData:{...caseData(),sellerId:'s2'}})).rejects.toHaveProperty('status',403);
 });
 test('a provider-closed case remains unverified, with immutable reply and reopening timeline',async()=>{
   const closed=await svc.caseEvent({actorId:'worker',taskId:caseTask,caseId,
     requestId:'r8-provider-closed',expectedRevision:caseRevision,
     event:event('PROVIDER_CLOSED_REPORTED',{
       sourceKey:'EXTERNAL_RECEIPT',externalReceipt:'provider-closed-message-101',
       note:'Provider reported ticket closure, but inventory recovery has not been verified'
     })});
   caseRevision=closed.taskRevision;
   expect(closed.state).toBe('PROVIDER_CLOSED_UNVERIFIED');
   expect(closed.businessIssueVerified).toBe(false);
   const history=await svc.caseTimeline({actorId:'worker',taskId:caseTask,caseId});
   expect(history.case.status).toBe('PROVIDER_CLOSED_UNVERIFIED');
   expect(history.case.underlyingIssueResolved).toBe(false);
   expect(history.events.some(x=>x.type==='PROVIDER_CLOSED_REPORTED')).toBe(true);
   await expect(query("UPDATE dbo.PemsR8CaseEvents SET EventType='ESCALATED'"))
     .rejects.toThrow();
   await expect(query("UPDATE dbo.PemsR8Cases SET NextAction='unattributed change',"+
     "Revision=Revision+1 WHERE Id=@id",{id:caseId})).rejects.toThrow();
   await expect(query("INSERT dbo.PemsR8IssueLinks(Id,ParentKind,CaseId,SellerId,"+
     "Marketplace,LinkedTaskId,LinkedProfile,LinkedItemId,ActorId) VALUES "+
     "('invalid-linked-case','CASE',@case,'s1','amazon.in',@task,"+
     "'SUPPORT_CASES','wrong-item','worker')",{case:caseId,task:caseTask}))
     .rejects.toThrow();
   await expect(svc.caseTimeline({actorId:'worker',taskId:commTask,caseId}))
     .rejects.toHaveProperty('status',409);
 });
 test('WhatsApp has an explicit 120-minute target, manual response is on-time but not delivered',async()=>{
   commRevision=(await svc.command(asActor(commTask,'ACCEPT',commRevision))).revision;
   commRevision=(await svc.command(asActor(commTask,'START',commRevision))).revision;
   const args={actorId:'worker',taskId:commTask,requestId:'r8-thread-register',
     expectedRevision:commRevision,conversation:threadData()};
   const registered=await svc.createConversation(args);
   threadId=registered.conversationId;commRevision=registered.revision;
   expect(registered.responseDueAtUtc).toBe(date(90));
   expect(registered.delivered).toBe(false);
   expect((await svc.createConversation(args)).replayed).toBe(true);
   const responded=await svc.conversationEvent({
     actorId:'worker',taskId:commTask,conversationId:threadId,
     requestId:'r8-response-recorded',expectedRevision:commRevision,
     event:event('RESPONSE_RECORDED',{
       externalReceipt:'employee-email-response-reference-201',
       note:'Brand manager manually recorded a response to the seller contact'
     })
   });
   commRevision=responded.taskRevision;
   expect(responded.response.state).toBe('RESPONDED_ON_TIME');
   expect(responded.response.deliveryConfirmed).toBe(false);
   expect(responded.underlyingBusinessResolved).toBe(false);
   const timeline=await svc.conversationTimeline({
     actorId:'worker',taskId:commTask,conversationId:threadId
   });
   expect(timeline.conversation.response.state).toBe('RESPONDED_ON_TIME');
   expect(timeline.conversation.deliveryConfirmed).toBe(false);
   const raw=(await rows('SELECT DeliveryConfirmed,BusinessResolved FROM dbo.PemsR8Conversations WHERE Id=@id',
     {id:threadId}))[0];
   expect(Boolean(raw.DeliveryConfirmed)).toBe(false);
   expect(Boolean(raw.BusinessResolved)).toBe(false);
   await expect(query("UPDATE dbo.PemsR8Conversations SET "+
     "ResponseDueAtUtc=DATEADD(HOUR,2,ResponseDueAtUtc),"+
     "Revision=Revision+1 WHERE Id=@id",{id:threadId})).rejects.toThrow();
 });
 test('case and seller work reports seal different ledgers; independent review never resolves business cases',async()=>{
   const caseSubmitted=await svc.command(asActor(caseTask,'SUBMIT',caseRevision));
   caseRevision=caseSubmitted.revision;
   const sellerSubmitted=await svc.command(asActor(commTask,'SUBMIT',commRevision));
   commRevision=sellerSubmitted.revision;
   const caseSnapshot=await svc.sealedSubmission({actorId:'reviewer',taskId:caseTask});
   const threadSnapshot=await svc.sealedSubmission({actorId:'reviewer',taskId:commTask});
   expect(caseSnapshot.complete).toBe(true);
   expect(threadSnapshot.complete).toBe(true);
   expect(caseSnapshot.rows[0].caseId).toBe(caseId);
   expect(threadSnapshot.rows[0].conversationId).toBe(threadId);
   await expect(svc.review({
     actorId:'worker',taskId:caseTask,requestId:id(),
     expectedRevision:caseRevision,submissionId:caseSubmitted.submissionId,
     decision:'APPROVE_WORK'
   })).rejects.toHaveProperty('status',403);
   const input={actorId:'reviewer',taskId:caseTask,requestId:'r8-case-work-approved',
     expectedRevision:caseRevision,submissionId:caseSubmitted.submissionId,
     decision:'APPROVE_WORK',feedback:null};
   const accepted=await svc.review(input);
   caseRevision=accepted.revision;
   expect(accepted.status).toBe('APPROVED');
   expect(accepted.businessResolved).toBe(false);
   expect((await svc.review(input)).replayed).toBe(true);
   const communicationReview=await svc.review({
     actorId:'reviewer',taskId:commTask,requestId:'r8-comm-review',
     expectedRevision:commRevision,submissionId:sellerSubmitted.submissionId,
     decision:'APPROVE_WORK',feedback:'Channel response evidence verified as employee work'
   });
   expect(communicationReview.status).toBe('APPROVED');
   expect(communicationReview.deliveryConfirmed).toBe(false);
   const row=(await rows('SELECT Status FROM dbo.PemsR8Cases WHERE Id=@id',
     {id:caseId}))[0];
   expect(row.Status).toBe('PROVIDER_CLOSED_UNVERIFIED');
 });
 test('rework requires fresh event evidence and never rewrites the prior submission',async()=>{
   const newTask=await svc.assign({actorId:'admin',requestId:'r8-case-rework',
     expectedRevision:0,versionId:caseV.id,assigneeId:'worker',
     reviewerId:'reviewer',sellerIds:['s1'],dueAtUtc:date(600)});
   const task=newTask.id;let rev=newTask.revision;
   rev=(await svc.command(asActor(task,'ACCEPT',rev))).revision;
   rev=(await svc.command(asActor(task,'START',rev))).revision;
   const linked=await svc.createCase({actorId:'worker',taskId:task,
     requestId:id(),expectedRevision:rev,caseData:caseData()});
   rev=linked.revision;expect(linked.existing).toBe(true);
   const sealed=await svc.command(asActor(task,'SUBMIT',rev));
   const returned=await svc.review({actorId:'reviewer',taskId:task,
     requestId:id(),expectedRevision:sealed.revision,
     submissionId:sealed.submissionId,decision:'RETURN_REWORK',
     feedback:'Case provider closure requires a new documented follow-up'});
   rev=(await svc.command(asActor(task,'RESTART_REWORK',returned.revision))).revision;
   await expect(svc.command(asActor(task,'SUBMIT',rev)))
     .rejects.toHaveProperty('status',400);
   const again=await svc.caseEvent({actorId:'worker',taskId:task,caseId,
     requestId:id(),expectedRevision:rev,event:event('FOLLOWUP_UPDATED',{
       note:'New explicit follow-up requested after line manager returned old evidence'
     })});
   rev=again.taskRevision;
   const resubmitted=await svc.command(asActor(task,'SUBMIT',rev));
   expect(resubmitted.submissionId).not.toBe(sealed.submissionId);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8Submissions WHERE TaskInstanceId=@task',
     {task}))[0].n).toBe(2);
 });
 test('disabled gates retain older case timelines, seller receipts and task history intact',async()=>{
   process.env.TASKS_R8_CASES_COMMUNICATIONS_ENABLED='false';
   try{
     expect((await svc.status({actorId:'admin'})).enabled).toBe(false);
     await expect(svc.detail({actorId:'worker',taskId:caseTask}))
       .rejects.toHaveProperty('status',409);
   }finally{process.env.TASKS_R8_CASES_COMMUNICATIONS_ENABLED='true';}
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8Cases'))[0].n).toBe(1);
   expect((await rows('SELECT COUNT(*) n FROM dbo.PemsR8Conversations'))[0].n).toBe(1);
 });
 // Exercise the actual scheduler-created task, not the earlier manually assigned tasks.
 const recurringLifecycle=profile=>async({executor,taskId,revision,requestId,now,advanceMinutes,rows})=>{
   const isCase=profile==='SUPPORT_CASES';
   let rev=revision;
   const worker=()=>({actorId:'worker',taskId,requestId:requestId(),expectedRevision:rev});
   const submit=()=>({...worker(),action:'SUBMIT'});
   const dateAt=minutes=>new Date(now().getTime()+minutes*60000).toISOString();
   await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
   const registration=isCase
     ? {...worker(),caseData:{...caseData(),externalCaseId:'rs24-case-'+id(),externalReceipt:'rs24-support-'+id(),reportedAtUtc:dateAt(-30),nextFollowUpAtUtc:dateAt(300)}}
     : {...worker(),conversation:{...threadData(),externalThreadId:'rs24-thread-'+id(),sourceReceipt:'rs24-message-'+id(),receivedAtUtc:dateAt(-30),nextFollowUpAtUtc:dateAt(300)}};
   const register=isCase?executor.createCase:executor.createConversation;
   const registered=await register(registration);
   rev=registered.revision;
   expect((await register(registration)).replayed).toBe(true);
   const resourceId=isCase?registered.caseId:registered.conversationId;
   const followup=async note=>{
     const input={...worker(),event:event('FOLLOWUP_UPDATED',{eventAtUtc:dateAt(-1),nextFollowUpAtUtc:dateAt(300),note})};
     const result=isCase
       ?await executor.caseEvent({...input,caseId:resourceId})
       :await executor.conversationEvent({...input,conversationId:resourceId});
     rev=result.taskRevision;
   };
   await followup('Recorded accountable follow-up for this exact seller scope.');
   const firstCommand=submit(),first=await executor.command(firstCommand);
   expect(first).toMatchObject({status:'SUBMITTED',itemCount:1,businessResolved:false,externalDeliveryConfirmed:false});
   expect((await executor.command(firstCommand)).submissionId).toBe(first.submissionId);
   const review={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:first.revision,submissionId:first.submissionId,decision:'RETURN_REWORK',feedback:'Provide a fresh documented seller or provider follow-up.'};
   await expect(executor.review({...review,actorId:'worker'})).rejects.toHaveProperty('status',403);
   const returned=await executor.review(review);
   expect(returned.status).toBe('REWORK');
   expect((await executor.review(review)).replayed).toBe(true);
   rev=(await executor.command({...worker(),expectedRevision:returned.revision,action:'RESTART_REWORK'})).revision;
   await expect(executor.command(submit())).rejects.toHaveProperty('status',400);
   advanceMinutes(1);
   await followup('New recorded follow-up after reviewer feedback; external resolution is unverified.');
   const second=await executor.command(submit());
   expect(second.submissionId).not.toBe(first.submissionId);
   const approve={actorId:'reviewer',taskId,requestId:requestId(),expectedRevision:second.revision,submissionId:second.submissionId,decision:'APPROVE_WORK'};
   await expect(executor.review({...approve,requestId:requestId(),submissionId:first.submissionId})).rejects.toHaveProperty('status',409);
   const approved=await executor.review(approve);
   expect(approved).toMatchObject({status:'APPROVED',businessResolved:false,deliveryConfirmed:false});
   expect((await executor.review(approve)).replayed).toBe(true);
   expect((await rows('SELECT Id FROM dbo.PemsR8Submissions WHERE TaskInstanceId=@id',{id:taskId}))).toHaveLength(2);
   const sealed=await executor.sealedSubmission({actorId:'reviewer',taskId});
   expect(sealed.rows).toHaveLength(1);
   expect(sealed.rows[0]).toMatchObject({sellerId:'s1',...(isCase?{caseId:resourceId}:{conversationId:resourceId})});
 };
 test('RS24 SUPPORT_CASES: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('SUPPORT_CASES'),publish:body=>svc.publish({...body,configuration:config('SUPPORT_CASES')}),exerciseLifecycle:recurringLifecycle('SUPPORT_CASES')});
 });

 test('RS24 SELLER_COMMUNICATION: published seller-owner workflow creates one canonical recurring assignment with exact seller and supervisor scope',async()=>{
   const {acceptPortfolio}=require('../../testUtils/rs24PortfolioAcceptance.cjs');
   await acceptPortfolio({deps:deps(),studio,definition:definition('SELLER_COMMUNICATION'),publish:body=>svc.publish({...body,configuration:config('SELLER_COMMUNICATION')}),exerciseLifecycle:recurringLifecycle('SELLER_COMMUNICATION')});
 });

});
