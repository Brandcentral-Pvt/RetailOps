'use strict';
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {requireSharedMinimum}=require('./evidenceStorage');
const {assertAssignmentRouting}=require('./assignmentRouting');
const {assertAdmissionContext}=require('./r18AdmissionContext');
// R8 DLY-007 and DLY-008: a single shared seller-scoped case and
// conversation ledger, with canonical task review and no automatic delivery,
// provider mutation or incident closure.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const policy=require('./r8CaseCommunicationPolicy');
const {makeAccess,assertCapability,assertTask,grant}=require('./currentAccess');
const {makePersistence,error,invalid,missing,forbidden,conflict,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {TABLES,IMMUTABLE}=require('../../migrations/130_tasks_r8_cases_communications');
const uid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R8_CASES_COMMUNICATIONS_ENABLED==='true';
const sellerIds=x=>{
 if(!Array.isArray(x)||!x.length||x.length>20||new Set(x).size!==x.length)
   throw invalid('Select 1 to 20 unique assigned sellers.');
 return x.map(contracts.id).sort();
};
const activeNext=(time,now)=>Date.parse(time)>Date.parse(now);
function makeR8({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=uid,control,clock=()=>new Date()}={}){
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const deps={security,explicitSeller},now=()=>clock().toISOString();
 const gate=()=>{if(!enabled())throw error('TASKS_R8_DISABLED',
   'Shared support case and communication workspaces are disabled.',409);};
 async function schema(tx){
   await db.schemaReady(tx);
   const guards=[...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
     ...IMMUTABLE.map(table=>({table,trigger:'TR_R8Immutable_'+table})),
     ...[
       ['PemsR8TaskBindings','TR_R8TaskBindingIntegrity'],
       ['PemsR8CaseEvents','TR_R8CaseEventIntegrity'],
       ['PemsR8ConversationEvents','TR_R8ConversationEventIntegrity'],
       ['PemsR8IssueLinks','TR_R8IssueLinkIntegrity'],
       ['PemsR8Cases','TR_R8CaseMutationGuard'],
       ['PemsR8Conversations','TR_R8ConversationMutationGuard'],
       ['PemsR8Submissions','TR_R8SubmissionIntegrity'],
       ['PemsR8Reviews','TR_R8ReviewIntegrity'],
       ['PemsTaskTemplateVersions','TR_TaskCanonicalVersion'],
       ['PemsTaskInstances','TR_TaskCanonicalInstance_NoAdmission']
     ].map(([table,trigger])=>({table,trigger}))];
   try{
     const result=(await tx.request()
       .input('migration',sql.NVarChar(200),'130_tasks_r8_cases_communications.js')
       .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
       .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(
       "IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready; "+
       "ELSE SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
       "OR EXISTS(SELECT 1 FROM OPENJSON(@tables) t WHERE OBJECT_ID('dbo.'+t.value,'U') IS NULL) "+
       "OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g "+
       "LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] "+
       "AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U') "+
       "WHERE tr.object_id IS NULL OR tr.is_disabled=1) THEN 0 ELSE 1 END ready"
     )).recordset?.[0]?.ready;
     if(result!==1)throw new Error('Missing R8 migration or task integrity guard.');
   }catch(cause){throw Object.assign(error('TASKS_R8_SCHEMA_UNAVAILABLE',
     'Support case and seller communication database unavailable.',503),{cause});}
 }
 async function transaction(mode,fn, existingTx=null){
   gate();
   const run=async tx=>{
     await schema(tx);
     if(mode)await runtime.assertAllowed(mode,{transaction:tx,force:true});
     return fn(tx);
   };
   return existingTx?run(existingTx):db.transaction(run);
 }
 async function current(tx,actorId){
   const user=await access.actor(tx,actorId);
   assertCapability(user,'tasks_view');
   return user;
 }
 async function version(tx,id,lock=false){
   const v=(await tx.request().input('id',sql.VarChar(50),contracts.id(id)).query(
     "SELECT v.*,t.IsActive,t.AutoAssign,t.RetiredAt "+
     "FROM dbo.PemsTaskTemplateVersions v "+
     (lock?'WITH(UPDLOCK,HOLDLOCK) ':'')+
     "JOIN dbo.PemsTaskTemplates t ON t.Id=v.TemplateId "+
     "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id "+
     "WHERE v.Id=@id AND p.ProfileKey IN('SUPPORT_CASES','SELLER_COMMUNICATION')"
   )).recordset[0];
   if(!v)throw missing('R8 canonical case or communication version not found.');
   const d=contracts.definition(JSON.parse(v.DefinitionJson)).value;
   if(contracts.hash(d)!==v.DefinitionHash)throw conflict('Pinned R8 definition hash mismatch.');
   return {v,d};
 }
 async function pinnedPolicy(tx,versionId){
   const row=(await tx.request().input('id',sql.VarChar(50),versionId).query(
     "SELECT ConfigJson,ConfigHash,ProfileKey FROM dbo.PemsR8Policies WHERE VersionId=@id"
   )).recordset[0];
   if(!row)throw missing('R8 reviewed channel or case policy is not published.');
   const config=policy.config(JSON.parse(row.ConfigJson),row.ProfileKey);
   if(policy.hash(config)!==row.ConfigHash)
     throw conflict('R8 immutable channel or case policy hash mismatch.');
   return {config,configHash:row.ConfigHash,profileKey:row.ProfileKey};
 }
 async function task(tx,taskId){
   const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(taskId)).query(
     "SELECT t.Id,t.TemplateId,t.Title,t.Status,t.ReviewStatus,t.ReplacementRevision,"+
     "t.ReplacementVersionId,t.AssignedTo,t.ReviewerId,t.Priority,t.DueDate "+
     "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR8Policies p ON p.VersionId=t.ReplacementVersionId "+
     "WHERE t.Id=@id"
   )).recordset[0];
   if(!row)throw missing('R8 task not found.');
   return row;
 }
 async function authorized(tx,actorId,taskId,mode='view'){
   const user=await current(tx,actorId),row=await task(tx,taskId);
   const sellers=await access.taskPortfolio(tx,row.Id);
   if(user.Id===row.ReviewerId&&user.Id!==row.AssignedTo&&(mode==='review'||!(security.globalUser(user)&&require('./currentAccess').grant(user,'tasks_manage'))))await r25Scope.assertSupervisor(tx,sql,row.AssignedTo,user.Id);
   if(mode==='review'&&(user.Id!==row.ReviewerId||user.Id===row.AssignedTo))throw forbidden();
   assertTask(user,row,sellers,mode,deps);
   if(mode!=='view')access.assertPortfolio(user,sellers,{active:true});
   return {user,row,sellers,...await pinnedPolicy(tx,row.ReplacementVersionId)};
 }
 function assertBoundSeller(state,sellerId,marketplace){
   if(!state.sellers.some(s=>s.Id===sellerId&&
     security.market(s.Marketplace)===security.market(marketplace)&&s.IsActive))
     throw forbidden();
 }
 async function advance(tx,row,actorId,to,action,details={}){
   const revision=row.ReplacementRevision+1;
   const n=(await tx.request().input('id',sql.VarChar(50),row.Id)
     .input('before',sql.Int,row.ReplacementRevision)
     .input('to',sql.VarChar(30),to).query(
     "UPDATE dbo.PemsTaskInstances SET Status=@to,ReplacementRevision=ReplacementRevision+1,"+
     "UpdatedAt=dbo.GetEnvDate(),"+
     "AssignedAt=CASE WHEN Status='DRAFT' AND @to='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,"+
     "AcceptedAt=CASE WHEN Status='ASSIGNED' AND @to='ACCEPTED' THEN dbo.GetEnvDate() ELSE AcceptedAt END,"+
     "StartedAt=CASE WHEN Status IN('ACCEPTED','REWORK') AND @to='IN_PROGRESS' THEN dbo.GetEnvDate() ELSE StartedAt END,"+
     "SubmittedAt=CASE WHEN @to='SUBMITTED' THEN dbo.GetEnvDate() ELSE SubmittedAt END,"+
     "ReviewedAt=CASE WHEN @to IN('APPROVED','REWORK') THEN dbo.GetEnvDate() ELSE ReviewedAt END,"+
     "ReviewStatus=CASE WHEN @to='SUBMITTED' THEN 'PENDING_REVIEW' "+
     "WHEN @to='APPROVED' THEN 'APPROVED' WHEN @to='REWORK' THEN 'NEEDS_REWORK' "+
     "ELSE ReviewStatus END "+
     "WHERE Id=@id AND ReplacementRevision=@before;SELECT @@ROWCOUNT n"
   )).recordset[0]?.n;
   if(n!==1)throw conflict('R8 task revision changed. Reload before retrying.');
   await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,actorId,
     action:'R8_'+action,details:{previous:row.Status,current:to,revision,...details}});
   await outbox.append(tx,sql,row,revision,'TASK_UPDATED');
   return revision;
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     await current(tx,actorId);
     if(!enabled())return {enabled:false,profiles:policy.PROFILE_KEYS};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,profiles:policy.PROFILE_KEYS,
       runtimeMode:state.mode,admissionReady:state.mode==='OPEN',
       externalCaseCreationAvailable:false,integratedMessageDeliveryAvailable:false,
       businessResolutionCertified:false};
   });
 }
 async function publish({actorId,versionId,requestId,expectedRevision,configuration}){
   const cmd=contracts.command({requestId,expectedRevision});
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,d}=await version(tx,versionId,true);
     const config=policy.config(configuration,d.profileKey);
     const receipt=await db.receipt(tx,'R8_PUBLISH',v.Id,manager.Id,cmd,{config});
     if(receipt.replay)return receipt.replay;
     if(v.Status!=='DRAFT'||v.Revision!==expectedRevision||
       v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('R8 publication requires an inactive current reviewed draft.');
     const ready=contracts.readiness(d);
     if(!ready.policyComplete)throw invalid('Complete R8 template policy: '+ready.missingPolicy.join(', '));
     if(!policy.PROFILE_KEYS.includes(d.profileKey)||d.policy.schedule?.frequency!=='MANUAL'||
       d.policy.review?.mode!=='HUMAN'||!routingPolicy.valid(d.policy)||
       d.policy.completion?.mode!=='MONITORING_DISPOSITION'||(!routingPolicy.dynamic(d.policy)&&!d.policy.review?.reviewerId))
       throw invalid('Support and seller communication need explicit manual assignment and human review.');
     if(JSON.stringify([...(d.policy.sources?.allowedSourceKeys||[])].sort())!==
       JSON.stringify(config.approvedSourceKeys))
       throw invalid('Reviewed source list differs from the published R8 template.');
     if(d.policy.escalation?.fallbackQueue!==config.fallbackQueue)
       throw invalid('Channel escalation queue must match the reviewed template.');
     if(routingPolicy.dynamic(d.policy)){await r25Scope.schema(tx,sql);}else{
      const reviewer=await current(tx,d.policy.review.reviewerId);
     assertCapability(reviewer,'tasks_approve');
     if(d.policy.assignment.assigneeIds?.includes(reviewer.Id))
       throw invalid('Independent case reviewer cannot be assigned to the same task.');
     for(const id of d.policy.assignment.assigneeIds||[]){
       const worker=await current(tx,id);assertCapability(worker,'tasks_execute');
     }
      }
     await tx.request().input('version',sql.VarChar(50),v.Id)
       .input('profile',sql.VarChar(50),d.profileKey)
       .input('json',sql.NVarChar(sql.MAX),JSON.stringify(config))
       .input('hash',sql.Char(64),policy.hash(config))
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR8Policies(VersionId,ProfileKey,ConfigJson,ConfigHash,PublishedBy) "+
       "VALUES(@version,@profile,@json,@hash,@actor)"
     );
     const n=(await tx.request().input('id',sql.VarChar(50),v.Id)
       .input('rev',sql.Int,v.Revision).input('actor',sql.VarChar(50),manager.Id).query(
       "UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',Revision=Revision+1,"+
       "PublishedBy=@actor,PublishedAtUtc=SYSUTCDATETIME() "+
       "WHERE Id=@id AND Revision=@rev AND Status='DRAFT';SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(n!==1)throw conflict('R8 publication revision changed.');
     await db.audit(tx,{kind:'VERSION',resourceId:v.Id,actorId:manager.Id,
       action:'R8_PROFILE_PUBLISHED',details:{profile:d.profileKey,
         sourceHash:policy.hash(config),deliveryAdapter:false}});
     return db.putReceipt(tx,'R8_PUBLISH',v.Id,manager.Id,cmd,receipt.payloadHash,{
       versionId:v.Id,templateId:v.TemplateId,profileKey:d.profileKey,
       status:'PUBLISHED',revision:v.Revision+1,integratedDelivery:false
     });
   });
 }
 async function publishedPolicy({actorId,versionId}){
   return transaction(null,async tx=>{
     await access.administrator(tx,actorId);
     const {v}=await version(tx,versionId);
     return {versionId:v.Id,status:v.Status,...await pinnedPolicy(tx,v.Id)};
   });
 }
 async function assign({actorId,versionId,requestId,expectedRevision,
   assigneeId,reviewerId,sellerIds:chosen,dueAtUtc}, scheduled=null){
    assertAdmissionContext(scheduled,requestId,chosen);
   const cmd=contracts.command({requestId,expectedRevision});
   if(expectedRevision!==0)throw invalid('New case or seller inbox assignments start at revision zero.');
   versionId=contracts.id(versionId);
   assigneeId=contracts.id(assigneeId);
   reviewerId=contracts.id(reviewerId);
   chosen=sellerIds(chosen);
   const due=contracts.utc(dueAtUtc);
   if(Date.parse(due)<=Date.parse(now()))throw invalid('R8 assignment due time must be in the future.');
   if(assigneeId===reviewerId)throw invalid('The independent reviewer must differ from the employee.');
   return transaction('admit',async tx=>{
     const manager=await access.administrator(tx,actorId);
     const {v,d}=await version(tx,versionId,true);
     if(v.Status!=='PUBLISHED'||v.IsActive||v.AutoAssign||v.RetiredAt)
       throw conflict('Only an inactive published reviewed R8 template can be assigned.');
     if(!routingPolicy.matches(d.policy,assigneeId,reviewerId)||
       d.policy.schedule.frequency!=='MANUAL')
       throw conflict('Employee, reviewer and cadence differ from published R8 version.');
     const {configHash}=await pinnedPolicy(tx,v.Id);
     const receipt=await db.receipt(tx,'R8_ASSIGN',v.TemplateId,manager.Id,cmd,{
       versionId,assigneeId,reviewerId,sellerIds:chosen,dueAtUtc:due});
     const worker=await current(tx,assigneeId),reviewer=await current(tx,reviewerId);
     assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_approve');
     const sellers=(await tx.request().input('ids',sql.NVarChar(sql.MAX),
       JSON.stringify(chosen)).query(
       "SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s "+
       "JOIN OPENJSON(@ids) x ON x.value=s.Id ORDER BY s.Id"
     )).recordset;
     if(sellers.length!==chosen.length||sellers.some(s=>!s.IsActive))
       throw forbidden();
     for(const actor of [manager,worker,reviewer])
       access.assertPortfolio(actor,sellers,{active:true});
     await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,chosen);
      if(receipt.replay)return receipt.replay;
     // Manual occurrence identity uses actual admission wall time rather than
     // a frozen verification/test clock. SQL requires a unique occurrence
     // per template, millisecond and assignee, even for repeated manual work.
     const taskId=generateId(),at=scheduled?new Date(scheduled.atUtc):new Date();
     const view=JSON.stringify({r4Renderer:d.profileKey+'_V1',schemaVersion:1,
       versionId:v.Id,profileKey:d.profileKey,policyHash:configHash});
     await tx.request().input('template',sql.VarChar(50),v.TemplateId)
       .input('version',sql.VarChar(50),v.Id)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsR4AdmissionGrants(TransactionId,TemplateId,VersionId,GrantedBy) "+
       "VALUES(CURRENT_TRANSACTION_ID(),@template,@version,@actor)"
     );
     await tx.request().input('id',sql.VarChar(50),taskId)
       .input('code',sql.VarChar(30),'TASK-'+taskId)
       .input('template',sql.VarChar(50),v.TemplateId)
       .input('seller',sql.VarChar(50),sellers.length===1?sellers[0].Id:null)
       .input('name',sql.NVarChar(200),sellers.length===1?sellers[0].Name:sellers.length+' sellers')
       .input('assignee',sql.VarChar(50),assigneeId)
       .input('reviewer',sql.VarChar(50),reviewerId)
       .input('title',sql.NVarChar(500),d.name)
       .input('description',sql.NVarChar(sql.MAX),
         'External support and seller queries need documented next actions')
       .input('priority',sql.VarChar(20),d.priority)
       .input('due',sql.DateTime2(3),new Date(due))
       .input('at',sql.DateTime2(3),at)
       .input('view',sql.NVarChar(sql.MAX),view)
       .input('version',sql.VarChar(50),v.Id).query(
       "INSERT dbo.PemsTaskInstances(Id,InstanceCode,TemplateId,SellerId,SellerName,"+
       "AssignedTo,ReviewerId,Status,ReviewStatus,Frequency,Title,Description,Priority,"+
       "DueDate,ViewDefinitionSnapshot,ReplacementVersionId,ReplacementOccurrenceUtc,"+
       "ReplacementOriginalAssigneeId) "+
       "VALUES(@id,@code,@template,@seller,@name,@assignee,@reviewer,'DRAFT',"+
       "'NOT_REVIEWED','ONE_TIME',@title,@description,@priority,@due,@view,@version,@at,@assignee)"
     );
     await grantWrite(tx,sql,taskId);
     for(let i=0;i<sellers.length;i++){
       const seller=sellers[i];
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('task',sql.VarChar(50),taskId)
         .input('seller',sql.VarChar(50),seller.Id)
         .input('name',sql.NVarChar(200),seller.Name)
         .input('pos',sql.Int,i)
         .input('market',sql.VarChar(50),security.market(seller.Marketplace)).query(
         "INSERT dbo.PemsTaskBrands(Id,TaskInstanceId,SellerId,SellerName,SortOrder,MarketplaceSnapshot) "+
         "VALUES(@id,@task,@seller,@name,@pos,@market)"
       );
     }
     const revision=await advance(tx,{
       Id:taskId,Status:'DRAFT',ReplacementRevision:0,
       AssignedTo:assigneeId,ReviewerId:reviewerId
     },manager.Id,'ASSIGNED','ASSIGNED',{profileKey:d.profileKey,
       versionId:v.Id,policyHash:configHash,sellers:chosen});
     await tx.request().input('id',sql.VarChar(50),generateId())
       .input('template',sql.VarChar(50),v.TemplateId)
       .input('profile',sql.VarChar(50),d.profileKey)
       .input('occ',sql.NVarChar(200),scheduled?scheduled.occurrenceKey:'manual:'+requestId)
       .input('group',sql.NVarChar(200),assigneeId)
       .input('at',sql.DateTime2(3),at)
       .input('version',sql.VarChar(50),v.Id)
       .input('task',sql.VarChar(50),taskId)
       .input('actor',sql.VarChar(50),manager.Id).query(
       "INSERT dbo.PemsTaskOccurrenceIdentities(Id,TemplateId,ProfileKey,OccurrenceKey,"+
       "GroupKey,ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy) "+
       "VALUES(@id,@template,@profile,@occ,@group,@at,@version,@task,'LINKED',@actor)"
     );
     await revokeWrite(tx,sql,taskId);
     await tx.request().query(
       "DELETE dbo.PemsR4AdmissionGrants WHERE TransactionId=CURRENT_TRANSACTION_ID()"
     );
     return db.putReceipt(tx,'R8_ASSIGN',v.TemplateId,manager.Id,cmd,receipt.payloadHash,{
       id:taskId,status:'ASSIGNED',profileKey:d.profileKey,versionId:v.Id,revision,
       sellers:chosen.length
     });
   }, scheduled?.tx);
 }
 async function list({actorId,profileKey,mode='employee',page=1,limit=25}){
   const p=pagination(page,limit);
   if(!policy.PROFILE_KEYS.includes(profileKey)||!['employee','review','management'].includes(mode)||
     p.limit>50)throw invalid('Invalid R8 task profile, mode or page size.');
   return transaction(null,async tx=>{
     const actor=await current(tx,actorId);
     if(mode==='review')assertCapability(actor,'tasks_approve');
     if(mode==='management'&&!(security.globalUser(actor)&&grant(actor,'tasks_manage')))
       throw forbidden();
     const where=mode==='employee'?'t.AssignedTo=@actor':
       mode==='review'?"t.ReviewerId=@actor AND t.Status IN('SUBMITTED','APPROVED')":'1=1';
     const ids=(await tx.request().input('actor',sql.VarChar(50),actor.Id)
       .input('profile',sql.VarChar(50),profileKey)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT t.Id FROM dbo.PemsTaskInstances t "+
       "JOIN dbo.PemsR8Policies r ON r.VersionId=t.ReplacementVersionId "+
       "WHERE r.ProfileKey=@profile AND "+where+
       " ORDER BY t.DueDate,t.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     const tasks=[];
     for(const item of ids){
       try{
         const {row,sellers}=await authorized(tx,actor.Id,item.Id,
           mode==='review'?'review':'view');
         tasks.push({id:row.Id,title:row.Title,status:row.Status,
           revision:row.ReplacementRevision,assignedTo:row.AssignedTo,
           reviewerId:row.ReviewerId,dueAtUtc:row.DueDate,
           sellerCount:sellers.length});
       }catch(e){if(![403,404].includes(e.status))throw e;}
     }
     return {profileKey,tasks,pagination:{page:p.page,limit:p.limit,hasMore:ids.length===p.limit}};
   });
 }
 async function detail({actorId,taskId,page=1,limit=50,sellerId='' }){
   const p=pagination(page,limit);
   if(p.limit>100||typeof sellerId!=='string'||sellerId.length>50)
     throw invalid('Invalid R8 item page or seller filter.');
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     const {row,sellers,config,profileKey}=state;
     if(sellerId&&!sellers.some(s=>s.Id===sellerId))throw forbidden();
     const req=()=>tx.request().input('task',sql.VarChar(50),row.Id)
       .input('seller',sql.VarChar(50),sellerId);
     const total=Number((await req().query(
       "SELECT COUNT_BIG(*) n FROM dbo.PemsR8TaskBindings b "+
       "WHERE b.TaskInstanceId=@task AND (@seller='' OR b.SellerId=@seller)"
     )).recordset[0].n);
     const items=(await req().input('skip',sql.Int,p.skip)
       .input('take',sql.Int,p.limit).query(
       "SELECT b.Id bindingId,b.Kind kind,b.SellerId sellerId,b.Marketplace marketplace,"+
       "b.CaseId caseId,b.ConversationId conversationId,"+
       "c.Provider provider,c.ProviderAccountId providerAccountId,"+
       "c.ExternalCaseId externalCaseId,c.Category caseCategory,"+
       "c.Subject caseSubject,c.Status caseStatus,c.OwnerId caseOwnerId,"+
       "c.Revision caseRevision,c.NextAction caseNextAction,"+
       "c.NextFollowUpAtUtc caseNextFollowUpAtUtc,"+
       "c.LastProviderReplyAtUtc lastProviderReplyAtUtc,c.ReportedAtUtc caseReportedAtUtc,"+
       "v.SourceAccountId sourceAccountId,v.ExternalThreadId externalThreadId,"+
       "v.Channel channel,v.ContactLabel contactLabel,v.Category threadCategory,"+
       "v.Subject threadSubject,v.OwnerId threadOwnerId,v.Status threadStatus,"+
       "v.Revision threadRevision,v.NextAction threadNextAction,"+
       "v.NextFollowUpAtUtc threadNextFollowUpAtUtc,v.ReceivedAtUtc receivedAtUtc,"+
       "v.ResponseDueAtUtc responseDueAtUtc,v.FirstResponseAtUtc firstResponseAtUtc,"+
       "v.MeetingAtUtc meetingAtUtc "+
       "FROM dbo.PemsR8TaskBindings b "+
       "LEFT JOIN dbo.PemsR8Cases c ON c.Id=b.CaseId "+
       "LEFT JOIN dbo.PemsR8Conversations v ON v.Id=b.ConversationId "+
       "WHERE b.TaskInstanceId=@task AND (@seller='' OR b.SellerId=@seller) "+
       "ORDER BY b.SellerId,b.CreatedAtUtc,b.Id "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset.map(x=>({...x,
       response:x.kind==='CONVERSATION'?
         policy.responseState({receivedAtUtc:new Date(x.receivedAtUtc).toISOString(),
           dueAtUtc:new Date(x.responseDueAtUtc).toISOString(),
           firstResponseAtUtc:x.firstResponseAtUtc?
             new Date(x.firstResponseAtUtc).toISOString():null,nowUtc:now()}):null
     }));
     const snapshot=(await req().query(
       "SELECT TOP(1) Id id,TaskRevision revision,SnapshotHash hash,"+
       "SubmittedAtUtc submittedAtUtc FROM dbo.PemsR8Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0]||null;
     const reviews=(await req().query(
       "SELECT Id id,SubmissionId submissionId,Decision decision,Feedback feedback,"+
       "ReviewerId reviewerId,CreatedAtUtc createdAtUtc "+
       "FROM dbo.PemsR8Reviews WHERE TaskInstanceId=@task "+
       "ORDER BY CreatedAtUtc DESC"
     )).recordset;
     return {task:{id:row.Id,title:row.Title,status:row.Status,
       reviewStatus:row.ReviewStatus,revision:row.ReplacementRevision,
       versionId:row.ReplacementVersionId,assignedTo:row.AssignedTo,
       reviewerId:row.ReviewerId,dueAtUtc:row.DueDate},
       profileKey,policy:{responseTargetsMinutes:config.responseTargetsMinutes,
         clockMode:config.clockMode,meetingMode:config.meetingMode,
         approvedSourceKeys:config.approvedSourceKeys},
       sellers:sellers.map(s=>({id:s.Id,marketplace:s.Marketplace})),
       items,pagination:{page:p.page,limit:p.limit,total},
       submission:snapshot,reviews,integratedDelivery:false,businessResolved:false};
   });
 }

 async function linkedIssue(tx,user,sellerId,marketplace,parentKind,parentId,input){
   if(!input.linkedProfile&&!input.linkedTaskId&&!input.linkedItemId)return null;
   if(!['BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION'].includes(input.linkedProfile)||
     !input.linkedTaskId||!input.linkedItemId)
     throw invalid('Only existing, exact Buy Box, OOS or ASP task items may be linked.');
   const target=(await tx.request()
     .input('task',sql.VarChar(50),contracts.id(input.linkedTaskId))
     .input('seller',sql.VarChar(50),sellerId)
     .input('market',sql.VarChar(50),security.market(marketplace)).query(
     "SELECT TOP(1) t.Id,t.AssignedTo,t.ReviewerId,t.Status,"+
     "v.ProfileKey FROM dbo.PemsTaskInstances t "+
     "JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId "+
     "JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id "+
     "WHERE t.Id=@task AND b.SellerId=@seller AND b.MarketplaceSnapshot=@market"
   )).recordset[0];
   if(!target||target.ProfileKey!==input.linkedProfile)throw forbidden();
   const portfolio=await access.taskPortfolio(tx,target.Id);
   assertTask(user,target,portfolio,'view',deps);
   const identity=(await tx.request()
     .input('task',sql.VarChar(50),target.Id)
     .input('item',sql.VarChar(50),contracts.id(input.linkedItemId))
     .input('seller',sql.VarChar(50),sellerId).query(
     "SELECT Id FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@task "+
     "AND Id=@item AND SellerId=@seller"
   )).recordset[0];
   if(!identity)throw missing('Linked business item is not in the current authorized seller task.');
   const linked=(await tx.request().input('parent',sql.VarChar(50),parentId)
     .input('task',sql.VarChar(50),target.Id)
     .input('item',sql.VarChar(50),identity.Id).query(
     "SELECT TOP(1) Id FROM dbo.PemsR8IssueLinks WITH(UPDLOCK,HOLDLOCK) "+
     "WHERE "+(parentKind==='CASE'?"CaseId=@parent":"ConversationId=@parent")+
     " AND LinkedTaskId=@task AND LinkedItemId=@item"
   )).recordset[0];
   if(linked)return linked.Id;
   const linkId=generateId();
   await tx.request().input('id',sql.VarChar(50),linkId)
     .input('kind',sql.VarChar(12),parentKind)
     .input('case',sql.VarChar(50),parentKind==='CASE'?parentId:null)
     .input('conversation',sql.VarChar(50),
       parentKind==='CONVERSATION'?parentId:null)
     .input('seller',sql.VarChar(50),sellerId)
     .input('market',sql.VarChar(50),security.market(marketplace))
     .input('task',sql.VarChar(50),target.Id)
     .input('profile',sql.VarChar(50),target.ProfileKey)
     .input('item',sql.VarChar(50),identity.Id)
     .input('actor',sql.VarChar(50),user.Id).query(
     "INSERT dbo.PemsR8IssueLinks(Id,ParentKind,CaseId,ConversationId,"+
     "SellerId,Marketplace,LinkedTaskId,LinkedProfile,LinkedItemId,ActorId) "+
     "VALUES(@id,@kind,@case,@conversation,@seller,@market,@task,@profile,@item,@actor)"
   );
   return linkId;
 }
 async function bind(tx,taskId,kind,sourceId,sellerId,marketplace,userId){
   const column=kind==='CASE'?'CaseId':'ConversationId';
   const prior=(await tx.request().input('task',sql.VarChar(50),taskId)
     .input('source',sql.VarChar(50),sourceId).query(
     "SELECT TOP(1) Id FROM dbo.PemsR8TaskBindings WITH(UPDLOCK,HOLDLOCK) "+
     "WHERE TaskInstanceId=@task AND "+column+"=@source"
   )).recordset[0];
   if(prior)return {bindingId:prior.Id,created:false};
   const bindingId=generateId();
   await tx.request().input('id',sql.VarChar(50),bindingId)
     .input('task',sql.VarChar(50),taskId)
     .input('kind',sql.VarChar(12),kind)
     .input('case',sql.VarChar(50),kind==='CASE'?sourceId:null)
     .input('conversation',sql.VarChar(50),kind==='CONVERSATION'?sourceId:null)
     .input('seller',sql.VarChar(50),sellerId)
     .input('market',sql.VarChar(50),security.market(marketplace))
     .input('actor',sql.VarChar(50),userId).query(
     "INSERT dbo.PemsR8TaskBindings(Id,TaskInstanceId,Kind,CaseId,ConversationId,"+
     "SellerId,Marketplace,CreatedBy) "+
     "VALUES(@id,@task,@kind,@case,@conversation,@seller,@market,@actor)"
   );
   return {bindingId,created:true};
 }
 async function createCase({actorId,taskId,requestId,expectedRevision,caseData}){
   const cmd=contracts.command({requestId,expectedRevision}),data=policy.caseInput(caseData);
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,profileKey,config}=state;
     if(profileKey!=='SUPPORT_CASES')throw conflict('Only DLY-007 case tasks can register cases.');
     assertBoundSeller(state,data.sellerId,data.marketplace);
     if(data.ownerId!==user.Id)throw forbidden();
     if(!activeNext(data.nextFollowUpAtUtc,now())||
       Date.parse(data.reportedAtUtc)>Date.parse(now()))
       throw invalid('Case event time must be observed, with a future follow-up.');
     const receipt=await db.receipt(tx,'R8_CASE_CREATE',row.Id,user.Id,cmd,data);
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Case creation requires the current in-progress task revision.');
     const prior=(await tx.request()
       .input('seller',sql.VarChar(50),data.sellerId)
       .input('market',sql.VarChar(50),security.market(data.marketplace))
       .input('provider',sql.VarChar(30),data.provider)
       .input('account',sql.NVarChar(100),data.providerAccountId)
       .input('external',sql.NVarChar(120),data.externalCaseId).query(
       "SELECT TOP(1) * FROM dbo.PemsR8Cases WITH(UPDLOCK,HOLDLOCK) "+
       "WHERE SellerId=@seller AND Marketplace=@market AND Provider=@provider "+
       "AND ProviderAccountId=@account AND ExternalCaseId=@external"
     )).recordset[0];
     if(prior&&prior.OwnerId!==user.Id)
       throw conflict('Existing case has another accountable owner. Use an approved ownership handoff.');
     await grantWrite(tx,sql,row.Id);
     const caseId=prior?.Id||generateId();
     if(!prior){
       await tx.request().input('id',sql.VarChar(50),caseId)
         .input('seller',sql.VarChar(50),data.sellerId)
         .input('market',sql.VarChar(50),security.market(data.marketplace))
         .input('provider',sql.VarChar(30),data.provider)
         .input('account',sql.NVarChar(100),data.providerAccountId)
         .input('external',sql.NVarChar(120),data.externalCaseId)
         .input('category',sql.VarChar(35),data.category)
         .input('subject',sql.NVarChar(250),data.subject)
         .input('description',sql.NVarChar(2400),data.description)
         .input('owner',sql.VarChar(50),user.Id)
         .input('receipt',sql.NVarChar(200),data.externalReceipt)
         .input('reported',sql.DateTime2(3),new Date(data.reportedAtUtc))
         .input('next',sql.NVarChar(1200),data.nextAction)
         .input('followup',sql.DateTime2(3),new Date(data.nextFollowUpAtUtc))
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR8Cases(Id,SellerId,Marketplace,Provider,ProviderAccountId,"+
         "ExternalCaseId,Category,Subject,IssueDescription,OwnerId,Status,ExternalReceipt,"+
         "ReportedAtUtc,NextAction,NextFollowUpAtUtc,CreatedBy) "+
         "VALUES(@id,@seller,@market,@provider,@account,@external,@category,@subject,"+
         "@description,@owner,'OPEN',@receipt,@reported,@next,@followup,@actor)"
       );
     }
     const binding=await bind(tx,row.Id,'CASE',caseId,data.sellerId,
       data.marketplace,user.Id);
     const linked=await linkedIssue(tx,user,data.sellerId,data.marketplace,
       'CASE',caseId,data);
     if(!prior||binding.created){
       const eventRevision=prior?prior.Revision+1:0;
       if(prior){
         await tx.request().input('id',sql.VarChar(50),caseId)
           .input('revision',sql.Int,prior.Revision).query(
           "UPDATE dbo.PemsR8Cases SET Revision=Revision+1,UpdatedAtUtc=SYSUTCDATETIME() "+
           "WHERE Id=@id AND Revision=@revision"
         );
       }
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('case',sql.VarChar(50),caseId)
         .input('task',sql.VarChar(50),row.Id)
         .input('kind',sql.VarChar(38),prior?'LINKED_EXISTING':'CREATED')
         .input('source',sql.VarChar(30),'MANUAL_PORTAL')
         .input('at',sql.DateTime2(3),prior?clock():new Date(data.reportedAtUtc))
         .input('note',sql.NVarChar(2000),prior?
           'Existing exact provider account case linked to new authorized work.':data.description)
         .input('receipt',sql.NVarChar(200),data.externalReceipt)
         .input('next',sql.NVarChar(1200),data.nextAction)
         .input('follow',sql.DateTime2(3),new Date(data.nextFollowUpAtUtc))
         .input('actor',sql.VarChar(50),user.Id)
         .input('revision',sql.Int,eventRevision).query(
         "INSERT dbo.PemsR8CaseEvents(Id,CaseId,TaskInstanceId,EventType,SourceKey,"+
         "EventAtUtc,Note,ExternalReceipt,NextAction,NextFollowUpAtUtc,ActorId,CaseRevision) "+
         "VALUES(@id,@case,@task,@kind,@source,@at,@note,@receipt,@next,@follow,@actor,@revision)"
       );
     }
     const revision=await advance(tx,row,user.Id,row.Status,'CASE_REGISTERED',
       {caseId,bindingId:binding.bindingId,existing:!!prior,linkedIssueId:linked,
         externalCaseCreated:false,linkedIssueResolved:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R8_CASE_CREATE',row.Id,user.Id,cmd,receipt.payloadHash,{
       caseId,bindingId:binding.bindingId,existing:!!prior,
       revision,externalCaseCreated:false,linkedIssueResolved:false
     });
   });
 }

 async function caseEvent({actorId,taskId,caseId,requestId,expectedRevision,event}){
   const cmd=contracts.command({requestId,expectedRevision});
   caseId=contracts.id(caseId);
   const input=policy.event(event,'CASE');
   if((input.sourceKey==='EXTERNAL_RECEIPT'||
     ['REOPEN_REQUESTED','PROVIDER_CLOSED_REPORTED'].includes(input.eventType))&&
     !input.externalReceipt)
     throw invalid('Provider closure or recorded reopening request requires an attributable portal receipt.');
   if(input.eventType==='PROVIDER_CLOSED_REPORTED'&&input.sourceKey!=='EXTERNAL_RECEIPT')
     throw invalid('A provider-closed claim needs an actual external provider reference.');
   if(!input.nextAction||!input.nextFollowUpAtUtc||!activeNext(input.nextFollowUpAtUtc,now()))
     throw invalid('Every unresolved case event needs a future next action and accountable follow-up.');
   if(Date.parse(input.eventAtUtc)>Date.parse(now()))
     throw invalid('Recorded case event cannot occur in the future.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,profileKey,config}=state;
     if(profileKey!=='SUPPORT_CASES')throw conflict('This task is not a support case workflow.');
     if(!config.approvedSourceKeys.includes(input.sourceKey))
       throw invalid('Case event source is not approved by the published template.');
     const record=(await tx.request().input('case',sql.VarChar(50),caseId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT c.* FROM dbo.PemsR8Cases c WITH(UPDLOCK,HOLDLOCK) "+
       "JOIN dbo.PemsR8TaskBindings b ON b.CaseId=c.Id "+
       "WHERE c.Id=@case AND b.TaskInstanceId=@task AND b.Kind='CASE'"
     )).recordset[0];
     if(!record||record.OwnerId!==user.Id)throw forbidden();
     assertBoundSeller(state,record.SellerId,record.Marketplace);
     if(Date.parse(input.eventAtUtc)<new Date(record.ReportedAtUtc).getTime())
       throw invalid('Provider case event cannot predate the external case report.');
     const receipt=await db.receipt(tx,'R8_CASE_EVENT',caseId,user.Id,cmd,input);
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Case actions require current in-progress work.');
     const to={
       ESCALATED:'ESCALATED',REOPEN_REQUESTED:'REOPEN_REQUESTED',
       PROVIDER_CLOSED_REPORTED:'PROVIDER_CLOSED_UNVERIFIED',
       FINAL_DISPOSITION:'FINAL_DISPOSITION_RECORDED'
     }[input.eventType]||record.Status;
     const nextRevision=record.Revision+1;
     await grantWrite(tx,sql,row.Id);
     const changed=(await tx.request().input('case',sql.VarChar(50),caseId)
       .input('revision',sql.Int,record.Revision)
       .input('state',sql.VarChar(35),to)
       .input('next',sql.NVarChar(1200),input.nextAction)
       .input('follow',sql.DateTime2(3),new Date(input.nextFollowUpAtUtc))
       .input('lastReply',sql.DateTime2(3),
         input.eventType==='REPLY_LOGGED'?new Date(input.eventAtUtc):record.LastProviderReplyAtUtc).query(
       "UPDATE dbo.PemsR8Cases SET Status=@state,Revision=Revision+1,"+
       "NextAction=@next,NextFollowUpAtUtc=@follow,LastProviderReplyAtUtc=@lastReply,"+
       "UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@case AND Revision=@revision;SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(changed!==1)throw conflict('Shared provider case changed during update.');
     const eventId=generateId();
     await tx.request().input('id',sql.VarChar(50),eventId)
       .input('case',sql.VarChar(50),caseId)
       .input('task',sql.VarChar(50),row.Id)
       .input('type',sql.VarChar(38),input.eventType)
       .input('source',sql.VarChar(30),input.sourceKey)
       .input('at',sql.DateTime2(3),new Date(input.eventAtUtc))
       .input('note',sql.NVarChar(2000),input.note)
       .input('receipt',sql.NVarChar(200),input.externalReceipt)
       .input('next',sql.NVarChar(1200),input.nextAction)
       .input('follow',sql.DateTime2(3),new Date(input.nextFollowUpAtUtc))
       .input('actor',sql.VarChar(50),user.Id)
       .input('revision',sql.Int,nextRevision).query(
       "INSERT dbo.PemsR8CaseEvents(Id,CaseId,TaskInstanceId,EventType,SourceKey,"+
       "EventAtUtc,Note,ExternalReceipt,NextAction,NextFollowUpAtUtc,ActorId,CaseRevision) "+
       "VALUES(@id,@case,@task,@type,@source,@at,@note,@receipt,@next,@follow,@actor,@revision)"
     );
     const taskRevision=await advance(tx,row,user.Id,row.Status,'CASE_'+input.eventType,
       {caseId,eventId,caseState:to,businessIssueVerified:false,
         externalActionDispatched:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R8_CASE_EVENT',caseId,user.Id,cmd,receipt.payloadHash,{
       caseId,eventId,caseRevision:nextRevision,
       taskRevision,state:to,businessIssueVerified:false,
       externalActionDispatched:false
     });
   });
 }
 async function caseTimeline({actorId,taskId,caseId,page=1,limit=50}){
   const p=pagination(page,limit);
   if(p.limit>100)throw invalid('Maximum case timeline page size is 100.');
   caseId=contracts.id(caseId);
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     if(state.profileKey!=='SUPPORT_CASES')throw conflict('Not a case workspace.');
     const caseRow=(await tx.request().input('case',sql.VarChar(50),caseId)
       .input('task',sql.VarChar(50),state.row.Id).query(
       "SELECT c.* FROM dbo.PemsR8Cases c "+
       "JOIN dbo.PemsR8TaskBindings b ON b.CaseId=c.Id "+
       "WHERE c.Id=@case AND b.TaskInstanceId=@task"
     )).recordset[0];
     if(!caseRow)throw missing('Provider case is not linked to this authorized task.');
     assertBoundSeller(state,caseRow.SellerId,caseRow.Marketplace);
     const total=Number((await tx.request().input('id',sql.VarChar(50),caseId).query(
       "SELECT COUNT_BIG(*) n FROM dbo.PemsR8CaseEvents WHERE CaseId=@id"
     )).recordset[0].n);
     const events=(await tx.request().input('id',sql.VarChar(50),caseId)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT Id id,EventType type,SourceKey sourceKey,EventAtUtc eventAtUtc,"+
       "RecordedAtUtc recordedAtUtc,Note note,ExternalReceipt externalReceipt,"+
       "NextAction nextAction,NextFollowUpAtUtc nextFollowUpAtUtc,"+
       "ActorId actorId,CaseRevision caseRevision "+
       "FROM dbo.PemsR8CaseEvents WHERE CaseId=@id "+
       "ORDER BY EventAtUtc DESC,CaseRevision DESC "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     // Linked source issue identities are only returned when the current
     // user retains explicit access to the entire target task portfolio.
     const links=(await tx.request().input('case',sql.VarChar(50),caseId).query(
       "SELECT LinkedTaskId taskId,LinkedProfile profileKey,LinkedItemId itemId,"+
       "SellerId sellerId,Marketplace marketplace "+
       "FROM dbo.PemsR8IssueLinks WHERE CaseId=@case"
     )).recordset;
     const visible=[];
     for(const link of links){
       try{
         const target=(await tx.request().input('id',sql.VarChar(50),link.taskId).query(
           "SELECT Id,AssignedTo,ReviewerId,Status FROM dbo.PemsTaskInstances WHERE Id=@id"
         )).recordset[0];
         if(!target)continue;
         assertTask(state.user,target,
           await access.taskPortfolio(tx,target.Id),'view',deps);
         visible.push(link);
       }catch(e){if(![403,404].includes(e.status))throw e;}
     }
     return {case:{id:caseRow.Id,provider:caseRow.Provider,
       providerAccountId:caseRow.ProviderAccountId,externalCaseId:caseRow.ExternalCaseId,
       subject:caseRow.Subject,description:caseRow.IssueDescription,
       ownerId:caseRow.OwnerId,status:caseRow.Status,
       nextAction:caseRow.NextAction,nextFollowUpAtUtc:caseRow.NextFollowUpAtUtc,
       lastProviderReplyAtUtc:caseRow.LastProviderReplyAtUtc,
       underlyingIssueResolved:false},
       events,linkedIssues:visible,pagination:{page:p.page,limit:p.limit,total},
       externalDeliveryConfirmed:false};
   });
 }

 async function createConversation({actorId,taskId,requestId,expectedRevision,conversation}){
   const cmd=contracts.command({requestId,expectedRevision});
   const input=policy.threadInput(conversation);
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,profileKey,config}=state;
     if(profileKey!=='SELLER_COMMUNICATION')
       throw conflict('Only the DLY-008 channel task may register seller queries.');
     assertBoundSeller(state,input.sellerId,input.marketplace);
     if(input.ownerId!==user.Id)throw forbidden();
     if(!config.approvedSourceKeys.includes(input.sourceKey))
       throw invalid('Incoming source is not approved for this reviewed seller channel.');
     if(!activeNext(input.nextFollowUpAtUtc,now())||
       Date.parse(input.receivedAtUtc)>Date.parse(now()))
       throw invalid('Incoming seller time must be observed and follow-up scheduled.');
     const dueAt=policy.due({profile:profileKey,channel:input.channel,
       receivedAtUtc:input.receivedAtUtc,meetingAtUtc:input.meetingAtUtc,config});
     const receipt=await db.receipt(tx,'R8_CONVO_CREATE',row.Id,user.Id,cmd,
       {input,responseDueAtUtc:dueAt});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('New query registration requires current active employee work.');
     const prior=(await tx.request()
       .input('seller',sql.VarChar(50),input.sellerId)
       .input('market',sql.VarChar(50),security.market(input.marketplace))
       .input('account',sql.NVarChar(100),input.sourceAccountId)
       .input('thread',sql.NVarChar(120),input.externalThreadId).query(
       "SELECT TOP(1) * FROM dbo.PemsR8Conversations WITH(UPDLOCK,HOLDLOCK) "+
       "WHERE SellerId=@seller AND Marketplace=@market AND SourceAccountId=@account "+
       "AND ExternalThreadId=@thread"
     )).recordset[0];
     if(prior&&(
       prior.OwnerId!==user.Id||
       prior.Channel!==input.channel||
       prior.Category!==input.category))
       throw conflict('Existing seller conversation has another owner or incompatible channel identity.');
     await grantWrite(tx,sql,row.Id);
     const conversationId=prior?.Id||generateId();
     if(!prior){
       await tx.request().input('id',sql.VarChar(50),conversationId)
         .input('seller',sql.VarChar(50),input.sellerId)
         .input('market',sql.VarChar(50),security.market(input.marketplace))
         .input('account',sql.NVarChar(100),input.sourceAccountId)
         .input('external',sql.NVarChar(120),input.externalThreadId)
         .input('contact',sql.NVarChar(200),input.contactLabel)
         .input('channel',sql.VarChar(15),input.channel)
         .input('category',sql.VarChar(35),input.category)
         .input('subject',sql.NVarChar(250),input.subject)
         .input('owner',sql.VarChar(50),user.Id)
         .input('received',sql.DateTime2(3),new Date(input.receivedAtUtc))
         .input('due',sql.DateTime2(3),new Date(dueAt))
         .input('meeting',sql.DateTime2(3),
           input.meetingAtUtc?new Date(input.meetingAtUtc):null)
         .input('next',sql.NVarChar(1200),input.nextAction)
         .input('follow',sql.DateTime2(3),new Date(input.nextFollowUpAtUtc))
         .input('receipt',sql.NVarChar(200),input.sourceReceipt)
         .input('source',sql.VarChar(30),input.sourceKey)
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR8Conversations(Id,SellerId,Marketplace,SourceAccountId,"+
         "ExternalThreadId,ContactLabel,Channel,Category,Subject,OwnerId,"+
         "ReceivedAtUtc,ResponseDueAtUtc,MeetingAtUtc,Status,NextAction,"+
         "NextFollowUpAtUtc,SourceReceipt,SourceKey,CreatedBy) "+
         "VALUES(@id,@seller,@market,@account,@external,@contact,@channel,"+
         "@category,@subject,@owner,@received,@due,@meeting,'OPEN',@next,"+
         "@follow,@receipt,@source,@actor)"
       );
     }
     const binding=await bind(tx,row.Id,'CONVERSATION',conversationId,
       input.sellerId,input.marketplace,user.Id);
     const linkId=await linkedIssue(tx,user,input.sellerId,input.marketplace,
       'CONVERSATION',conversationId,input);
     if(!prior||binding.created){
       const rev=prior?prior.Revision+1:0;
       if(prior){
         await tx.request().input('id',sql.VarChar(50),conversationId)
           .input('revision',sql.Int,prior.Revision).query(
           "UPDATE dbo.PemsR8Conversations SET Revision=Revision+1,"+
           "UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id AND Revision=@revision"
         );
       }
       await tx.request().input('id',sql.VarChar(50),generateId())
         .input('conversation',sql.VarChar(50),conversationId)
         .input('task',sql.VarChar(50),row.Id)
         .input('type',sql.VarChar(35),prior?'LINKED_EXISTING':'RECEIVED')
         .input('source',sql.VarChar(30),input.sourceKey)
         .input('at',sql.DateTime2(3),prior?clock():new Date(input.receivedAtUtc))
         .input('note',sql.NVarChar(2000),prior?
           'Existing exact seller conversation linked to assigned monitoring.':input.subject)
         .input('receipt',sql.NVarChar(200),input.sourceReceipt)
         .input('next',sql.NVarChar(1200),input.nextAction)
         .input('follow',sql.DateTime2(3),new Date(input.nextFollowUpAtUtc))
         .input('actor',sql.VarChar(50),user.Id)
         .input('revision',sql.Int,rev).query(
         "INSERT dbo.PemsR8ConversationEvents(Id,ConversationId,TaskInstanceId,"+
         "EventType,SourceKey,EventAtUtc,Note,ExternalReceipt,NextAction,"+
         "NextFollowUpAtUtc,ActorId,ConversationRevision) "+
         "VALUES(@id,@conversation,@task,@type,@source,@at,@note,@receipt,"+
         "@next,@follow,@actor,@revision)"
       );
     }
     const revision=await advance(tx,row,user.Id,row.Status,'QUERY_REGISTERED',{
       conversationId,bindingId:binding.bindingId,existing:!!prior,issueLinkId:linkId,
       responseDueAtUtc:prior?.ResponseDueAtUtc||dueAt,
       messageDelivered:false,underlyingIssueResolved:false
     });
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R8_CONVO_CREATE',row.Id,user.Id,cmd,receipt.payloadHash,{
       conversationId,bindingId:binding.bindingId,existing:!!prior,
       revision,responseDueAtUtc:prior?.ResponseDueAtUtc||dueAt,
       responseRecorded:false,delivered:false,businessResolved:false
     });
   });
 }
 async function conversationEvent({actorId,taskId,conversationId,
   requestId,expectedRevision,event}){
   const cmd=contracts.command({requestId,expectedRevision});
   conversationId=contracts.id(conversationId);
   const input=policy.event(event,'CONVERSATION');
   if(input.sourceKey==='EXTERNAL_RECEIPT'&&!input.externalReceipt)
     throw invalid('External source evidence needs an attributable receipt.');
   if(!input.nextAction||!input.nextFollowUpAtUtc||
     !activeNext(input.nextFollowUpAtUtc,now()))
     throw invalid('Seller coordination still needs a next owner action and follow-up time.');
   if(Date.parse(input.eventAtUtc)>Date.parse(now()))
     throw invalid('Seller event time cannot be in the future.');
   return transaction('write',async tx=>{
     const state=await authorized(tx,actorId,taskId,'execute');
     const {user,row,profileKey,config}=state;
     if(profileKey!=='SELLER_COMMUNICATION')
       throw conflict('This task does not monitor seller communication.');
     if(!config.approvedSourceKeys.includes(input.sourceKey))
       throw invalid('Seller evidence source is not approved by this template.');
     const conversation=(await tx.request().input('id',sql.VarChar(50),conversationId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT c.* FROM dbo.PemsR8Conversations c WITH(UPDLOCK,HOLDLOCK) "+
       "JOIN dbo.PemsR8TaskBindings b ON b.ConversationId=c.Id "+
       "WHERE c.Id=@id AND b.TaskInstanceId=@task AND b.Kind='CONVERSATION'"
     )).recordset[0];
     if(!conversation||conversation.OwnerId!==user.Id)throw forbidden();
     assertBoundSeller(state,conversation.SellerId,conversation.Marketplace);
     if(Date.parse(input.eventAtUtc)<new Date(conversation.ReceivedAtUtc).getTime())
       throw invalid('A seller reply cannot predate the incoming request.');
     if(conversation.Status==='CLOSED_WITH_REASON')
       throw conflict('Closed seller query requires an explicit new occurrence and reopen decision.');
     if(input.eventType==='CLOSED_WITH_REASON'&&!conversation.FirstResponseAtUtc)
       throw conflict('Seller query cannot be closed before a recorded response.');
     const receipt=await db.receipt(tx,'R8_CONVO_EVENT',conversationId,user.Id,cmd,input);
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='IN_PROGRESS'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Seller reply must be recorded in current in-progress work.');
     const next={
       RESPONSE_RECORDED:'RESPONDED',ESCALATED:'ESCALATED',
       CLOSED_WITH_REASON:'CLOSED_WITH_REASON'
     }[input.eventType]||conversation.Status;
     const responseAt=conversation.FirstResponseAtUtc||
       (input.eventType==='RESPONSE_RECORDED'?new Date(input.eventAtUtc):null);
     const revision=conversation.Revision+1;
     await grantWrite(tx,sql,row.Id);
     const n=(await tx.request().input('id',sql.VarChar(50),conversation.Id)
       .input('before',sql.Int,conversation.Revision)
       .input('status',sql.VarChar(22),next)
       .input('response',sql.DateTime2(3),responseAt)
       .input('next',sql.NVarChar(1200),input.nextAction)
       .input('follow',sql.DateTime2(3),new Date(input.nextFollowUpAtUtc)).query(
       "UPDATE dbo.PemsR8Conversations SET Status=@status,Revision=Revision+1,"+
       "FirstResponseAtUtc=@response,NextAction=@next,NextFollowUpAtUtc=@follow,"+
       "UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id AND Revision=@before;"+
       "SELECT @@ROWCOUNT n"
     )).recordset[0]?.n;
     if(n!==1)throw conflict('Seller conversation changed while recording response.');
     const eventId=generateId();
     await tx.request().input('id',sql.VarChar(50),eventId)
       .input('conversation',sql.VarChar(50),conversationId)
       .input('task',sql.VarChar(50),row.Id)
       .input('type',sql.VarChar(35),input.eventType)
       .input('source',sql.VarChar(30),input.sourceKey)
       .input('at',sql.DateTime2(3),new Date(input.eventAtUtc))
       .input('note',sql.NVarChar(2000),input.note)
       .input('receipt',sql.NVarChar(200),input.externalReceipt)
       .input('next',sql.NVarChar(1200),input.nextAction)
       .input('follow',sql.DateTime2(3),new Date(input.nextFollowUpAtUtc))
       .input('actor',sql.VarChar(50),user.Id)
       .input('revision',sql.Int,revision).query(
       "INSERT dbo.PemsR8ConversationEvents(Id,ConversationId,TaskInstanceId,"+
       "EventType,SourceKey,EventAtUtc,Note,ExternalReceipt,NextAction,NextFollowUpAtUtc,"+
       "ActorId,ConversationRevision) "+
       "VALUES(@id,@conversation,@task,@type,@source,@at,@note,@receipt,@next,"+
       "@follow,@actor,@revision)"
     );
     const result=policy.responseState({
       receivedAtUtc:new Date(conversation.ReceivedAtUtc).toISOString(),
       dueAtUtc:new Date(conversation.ResponseDueAtUtc).toISOString(),
       firstResponseAtUtc:responseAt?new Date(responseAt).toISOString():null,nowUtc:now()
     });
     const taskRevision=await advance(tx,row,user.Id,row.Status,
       'SELLER_'+input.eventType,{conversationId,eventId,responseState:result.state,
         communicationResolved:next==='CLOSED_WITH_REASON',
         underlyingBusinessResolved:false,deliveryConfirmed:false});
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R8_CONVO_EVENT',conversationId,user.Id,cmd,
       receipt.payloadHash,{conversationId,eventId,revision,taskRevision,
         status:next,response:result,deliveryConfirmed:false,
         underlyingBusinessResolved:false});
   });
 }
 async function conversationTimeline({actorId,taskId,conversationId,page=1,limit=50}){
   const p=pagination(page,limit);conversationId=contracts.id(conversationId);
   if(p.limit>100)throw invalid('Seller conversation event page limit exceeds 100.');
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     if(state.profileKey!=='SELLER_COMMUNICATION')
       throw conflict('Not a seller communications task.');
     const c=(await tx.request().input('id',sql.VarChar(50),conversationId)
       .input('task',sql.VarChar(50),state.row.Id).query(
       "SELECT c.* FROM dbo.PemsR8Conversations c "+
       "JOIN dbo.PemsR8TaskBindings b ON b.ConversationId=c.Id "+
       "WHERE c.Id=@id AND b.TaskInstanceId=@task"
     )).recordset[0];
     if(!c)throw missing('Seller query is not bound to the current task.');
     assertBoundSeller(state,c.SellerId,c.Marketplace);
     const total=Number((await tx.request().input('id',sql.VarChar(50),conversationId).query(
       "SELECT COUNT_BIG(*) n FROM dbo.PemsR8ConversationEvents WHERE ConversationId=@id"
     )).recordset[0].n);
     const rows=(await tx.request().input('id',sql.VarChar(50),conversationId)
       .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
       "SELECT Id id,EventType type,SourceKey sourceKey,EventAtUtc eventAtUtc,"+
       "RecordedAtUtc recordedAtUtc,Note note,ExternalReceipt externalReceipt,"+
       "NextAction nextAction,NextFollowUpAtUtc nextFollowUpAtUtc,ActorId actorId,"+
       "ConversationRevision revision FROM dbo.PemsR8ConversationEvents "+
       "WHERE ConversationId=@id ORDER BY EventAtUtc DESC,ConversationRevision DESC "+
       "OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
     )).recordset;
     return {conversation:{id:c.Id,sellerId:c.SellerId,
       account:c.SourceAccountId,thread:c.ExternalThreadId,channel:c.Channel,
       subject:c.Subject,contactLabel:c.ContactLabel,status:c.Status,
       receivedAtUtc:c.ReceivedAtUtc,responseDueAtUtc:c.ResponseDueAtUtc,
       firstResponseAtUtc:c.FirstResponseAtUtc,
       nextAction:c.NextAction,nextFollowUpAtUtc:c.NextFollowUpAtUtc,
       response:policy.responseState({
         receivedAtUtc:new Date(c.ReceivedAtUtc).toISOString(),
         dueAtUtc:new Date(c.ResponseDueAtUtc).toISOString(),
         firstResponseAtUtc:c.FirstResponseAtUtc?
           new Date(c.FirstResponseAtUtc).toISOString():null,nowUtc:now()
       }),deliveryConfirmed:false,underlyingIssueResolved:false},
       events:rows,pagination:{page:p.page,limit:p.limit,total}};
   });
 }

 async function sealedSubmission({actorId,taskId}){
   return transaction(null,async tx=>{
     const {row,profileKey}=await authorized(tx,actorId,taskId,'view');
     const sealed=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id,VersionId,TaskRevision,SnapshotJson,SnapshotHash,"+
       "SubmittedBy,SubmittedAtUtc FROM dbo.PemsR8Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0];
     if(!sealed)return {taskId:row.Id,profileKey,complete:false,rows:[],submission:null};
     const snapshot=JSON.parse(sealed.SnapshotJson);
     if(!Array.isArray(snapshot)||!snapshot.length||snapshot.length>200||
       policy.hash(snapshot)!==sealed.SnapshotHash||
       sealed.VersionId!==row.ReplacementVersionId)
       throw conflict('The submitted case and communication snapshot has changed.');
     return {taskId:row.Id,profileKey,complete:true,rows:snapshot,
       submission:{id:sealed.Id,revision:sealed.TaskRevision,
         snapshotHash:sealed.SnapshotHash,submittedBy:sealed.SubmittedBy,
         submittedAtUtc:sealed.SubmittedAtUtc},
       businessResolved:false,deliveryConfirmed:false};
   });
 }
 async function command({actorId,taskId,requestId,expectedRevision,action}){
   const cmd=contracts.command({requestId,expectedRevision});
   const moves={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],
     RESTART_REWORK:['REWORK','IN_PROGRESS']};
   if(action!=='SUBMIT'&&!Object.hasOwn(moves,action))
     throw invalid('Unsupported case or communication task command.');
   return transaction(action==='SUBMIT'?'admit':'write',async tx=>{
     const {user,row,profileKey}=await authorized(tx,actorId,taskId,'execute');
     const receipt=await db.receipt(tx,'R8_COMMAND',row.Id,user.Id,cmd,{action});
     if(receipt.replay)return receipt.replay;
     if(row.ReplacementRevision!==expectedRevision)
       throw conflict('Case or seller communication work changed; reload revision.');
     if(action==='SUBMIT'&&row.Status!=='IN_PROGRESS')
       throw conflict('Start monitoring before submitting a case or communication report.');
     if(action!=='SUBMIT'&&row.Status!==moves[action][0])
       throw conflict('The task command is not allowed in its current state.');
     await grantWrite(tx,sql,row.Id);
     let revision,submissionId=null,itemCount=0;
     if(action==='SUBMIT'){
        await requireSharedMinimum(tx,sql,row);
       const lastReturned=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT MAX(CreatedAtUtc) lastReturnedAt FROM dbo.PemsR8Reviews "+
         "WHERE TaskInstanceId=@task AND Decision='RETURN_REWORK'"
       )).recordset[0]?.lastReturnedAt;
       const records=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
         "SELECT b.Id bindingId,b.Kind kind,b.SellerId sellerId,b.Marketplace marketplace,"+
         "c.Id caseId,c.Provider provider,c.ProviderAccountId providerAccountId,"+
         "c.ExternalCaseId externalCaseId,c.Status caseStatus,"+
         "c.Subject caseSubject,c.NextAction caseNextAction,"+
         "c.NextFollowUpAtUtc caseNextFollowUpAtUtc,"+
         "v.Id conversationId,v.SourceAccountId sourceAccountId,"+
         "v.ExternalThreadId externalThreadId,v.Channel channel,"+
         "v.Status threadStatus,v.ReceivedAtUtc receivedAtUtc,"+
         "v.ResponseDueAtUtc responseDueAtUtc,"+
         "v.FirstResponseAtUtc firstResponseAtUtc,v.NextAction threadNextAction,"+
         "v.NextFollowUpAtUtc threadNextFollowUpAtUtc,"+
         "ce.RecordedAtUtc caseEventRecordedAtUtc,"+
         "ve.RecordedAtUtc threadEventRecordedAtUtc "+
         "FROM dbo.PemsR8TaskBindings b "+
         "LEFT JOIN dbo.PemsR8Cases c ON c.Id=b.CaseId "+
         "LEFT JOIN dbo.PemsR8Conversations v ON v.Id=b.ConversationId "+
         "OUTER APPLY(SELECT TOP(1) e.RecordedAtUtc FROM dbo.PemsR8CaseEvents e "+
         "WHERE e.CaseId=b.CaseId AND e.TaskInstanceId=b.TaskInstanceId "+
         "ORDER BY e.CaseRevision DESC) ce "+
         "OUTER APPLY(SELECT TOP(1) e.RecordedAtUtc FROM dbo.PemsR8ConversationEvents e "+
         "WHERE e.ConversationId=b.ConversationId AND e.TaskInstanceId=b.TaskInstanceId "+
         "ORDER BY e.ConversationRevision DESC) ve "+
         "WHERE b.TaskInstanceId=@task ORDER BY b.SellerId,b.Id"
       )).recordset;
       if(!records.length||records.length>200)
         throw invalid('A reviewed case or communication report must cover 1 to 200 registered items.');
       const observed=Date.parse(now()),before=lastReturned?new Date(lastReturned).getTime():0;
       for(const r of records){
         const next=r.kind==='CASE'?r.caseNextFollowUpAtUtc:r.threadNextFollowUpAtUtc;
         const action=r.kind==='CASE'?r.caseNextAction:r.threadNextAction;
         const last=r.kind==='CASE'?r.caseEventRecordedAtUtc:r.threadEventRecordedAtUtc;
         if(!action||!next||new Date(next).getTime()<=observed||
           !last||(before&&new Date(last).getTime()<=before))
           throw invalid('Each current unresolved item needs fresh action evidence and a future follow-up.');
       }
       const encoded=JSON.stringify(records);
       if(Buffer.byteLength(encoded,'utf8')>524288)
         throw invalid('Case and seller communication report exceeds permitted snapshot size.');
       itemCount=records.length;
       revision=await advance(tx,row,user.Id,'SUBMITTED','FOLLOWUPS_SUBMITTED',{
         profileKey,itemCount,sourceDelivered:false,businessResolved:false});
       submissionId=generateId();
       await tx.request().input('id',sql.VarChar(50),submissionId)
         .input('task',sql.VarChar(50),row.Id)
         .input('version',sql.VarChar(50),row.ReplacementVersionId)
         .input('revision',sql.Int,revision)
         .input('json',sql.NVarChar(sql.MAX),encoded)
         .input('hash',sql.Char(64),policy.hash(records))
         .input('actor',sql.VarChar(50),user.Id).query(
         "INSERT dbo.PemsR8Submissions(Id,TaskInstanceId,VersionId,TaskRevision,"+
         "SnapshotJson,SnapshotHash,SubmittedBy) "+
         "VALUES(@id,@task,@version,@revision,@json,@hash,@actor)"
       );
     }else revision=await advance(tx,row,user.Id,moves[action][1],action);
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R8_COMMAND',row.Id,user.Id,cmd,receipt.payloadHash,{
       taskId:row.Id,status:action==='SUBMIT'?'SUBMITTED':moves[action][1],
       revision,submissionId,itemCount,
       businessResolved:false,externalDeliveryConfirmed:false
     });
   });
 }
 async function review({actorId,taskId,requestId,expectedRevision,
   submissionId,decision,feedback=null}){
   const cmd=contracts.command({requestId,expectedRevision});
   submissionId=contracts.id(submissionId);
   if(!['APPROVE_WORK','RETURN_REWORK'].includes(decision))
     throw invalid('Only the authorized independent reviewer may accept or return work.');
   if(decision==='RETURN_REWORK'&&(
     typeof feedback!=='string'||feedback.trim().length<8))
     throw invalid('Document the required case or seller follow-up rework.');
   if(feedback!=null&&(typeof feedback!=='string'||feedback.length>1500))
     throw invalid('Review feedback exceeds its allowed bounds.');
   return transaction('write',async tx=>{
     const {user,row,profileKey}=await authorized(tx,actorId,taskId,'review');
     const receipt=await db.receipt(tx,'R8_REVIEW',row.Id,user.Id,cmd,
       {submissionId,decision,feedback});
     if(receipt.replay)return receipt.replay;
     if(row.Status!=='SUBMITTED'||row.ReplacementRevision!==expectedRevision)
       throw conflict('Only the current sealed report may be independently reviewed.');
     const sealed=(await tx.request().input('id',sql.VarChar(50),submissionId)
       .input('task',sql.VarChar(50),row.Id).query(
       "SELECT Id,SnapshotJson,SnapshotHash FROM dbo.PemsR8Submissions "+
       "WHERE Id=@id AND TaskInstanceId=@task"
     )).recordset[0];
     const latest=(await tx.request().input('task',sql.VarChar(50),row.Id).query(
       "SELECT TOP(1) Id FROM dbo.PemsR8Submissions "+
       "WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC"
     )).recordset[0]?.Id;
     if(!sealed||latest!==sealed.Id||
       policy.hash(JSON.parse(sealed.SnapshotJson))!==sealed.SnapshotHash)
       throw conflict('The original reviewed case/communication report is missing or changed.');
     await grantWrite(tx,sql,row.Id);
     const next=decision==='APPROVE_WORK'?'APPROVED':'REWORK';
     const revision=await advance(tx,row,user.Id,next,decision,{
       submissionId,profileKey,workApproved:next==='APPROVED',
       caseBusinessIssueResolved:false,sellerDeliveryConfirmed:false});
     const reviewId=generateId();
     await tx.request().input('id',sql.VarChar(50),reviewId)
       .input('task',sql.VarChar(50),row.Id)
       .input('submission',sql.VarChar(50),submissionId)
       .input('revision',sql.Int,revision)
       .input('reviewer',sql.VarChar(50),user.Id)
       .input('decision',sql.VarChar(20),decision)
       .input('feedback',sql.NVarChar(1500),feedback?.trim()||null).query(
       "INSERT dbo.PemsR8Reviews(Id,TaskInstanceId,SubmissionId,TaskRevision,"+
       "ReviewerId,Decision,Feedback) "+
       "VALUES(@id,@task,@submission,@revision,@reviewer,@decision,@feedback)"
     );
     await revokeWrite(tx,sql,row.Id);
     return db.putReceipt(tx,'R8_REVIEW',row.Id,user.Id,cmd,receipt.payloadHash,{
       reviewId,taskId:row.Id,status:next,revision,
       workApproved:next==='APPROVED',businessResolved:false,deliveryConfirmed:false
     });
   });
 }

 async function findExisting({actorId,taskId,kind,sellerId,marketplace,
   provider,providerAccountId,externalCaseId,sourceAccountId,externalThreadId}){
   if(!['CASE','CONVERSATION'].includes(kind))
     throw invalid('Select case or conversation identity for duplicate lookup.');
   sellerId=contracts.id(sellerId);
   marketplace=policy.text(marketplace,'marketplace',{max:50});
   return transaction(null,async tx=>{
     const state=await authorized(tx,actorId,taskId,'view');
     assertBoundSeller(state,sellerId,marketplace);
     if((kind==='CASE'&&state.profileKey!=='SUPPORT_CASES')||
       (kind==='CONVERSATION'&&state.profileKey!=='SELLER_COMMUNICATION'))
       throw conflict('Provider identity lookup does not belong to this task profile.');
     const req=tx.request().input('seller',sql.VarChar(50),sellerId)
       .input('market',sql.VarChar(50),security.market(marketplace));
     let result;
     if(kind==='CASE'){
       if(!['AMAZON','FLIPKART','MYNTRA','AJIO','OTHER'].includes(provider))
         throw invalid('Provide a verified provider identifier.');
       result=(await req.input('provider',sql.VarChar(30),provider)
         .input('account',sql.NVarChar(100),
           policy.text(providerAccountId,'provider account',{max:100}))
         .input('external',sql.NVarChar(120),
           policy.text(externalCaseId,'external case number',{max:120})).query(
         "SELECT TOP(1) c.Id id,c.ExternalCaseId externalId,c.Subject subject,"+
         "c.Category category,c.Status status,c.OwnerId ownerId,"+
         "c.NextAction nextAction,c.NextFollowUpAtUtc nextFollowUpAtUtc "+
         "FROM dbo.PemsR8Cases c WHERE SellerId=@seller AND Marketplace=@market "+
         "AND Provider=@provider AND ProviderAccountId=@account AND ExternalCaseId=@external"
       )).recordset[0]||null;
     }else{
       result=(await req.input('account',sql.NVarChar(100),
         policy.text(sourceAccountId,'communication source account',{max:100}))
         .input('external',sql.NVarChar(120),
           policy.text(externalThreadId,'external query reference',{max:120})).query(
         "SELECT TOP(1) c.Id id,c.ExternalThreadId externalId,"+
         "c.Subject subject,c.Channel channel,c.Status status,c.OwnerId ownerId,"+
         "c.NextAction nextAction,c.NextFollowUpAtUtc nextFollowUpAtUtc "+
         "FROM dbo.PemsR8Conversations c WHERE SellerId=@seller AND Marketplace=@market "+
         "AND SourceAccountId=@account AND ExternalThreadId=@external"
       )).recordset[0]||null;
     }
     return {kind,found:Boolean(result),record:result||null,
       reuseRequiresCurrentOwner:true,verifiedExternalDelivery:false};
   });
 }

 // R8_METHODS
 return {status,publish,publishedPolicy,assign,list,detail,createCase,caseEvent,caseTimeline,createConversation,conversationEvent,conversationTimeline,sealedSubmission,command,review,findExisting};
}
let live;
function service(){
 if(!live){
   const db=require('../../database/db');
   live=makeR8({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
     security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
const METHODS=['status','publish','publishedPolicy','assign','list','detail','createCase','caseEvent','caseTimeline','createConversation','conversationEvent','conversationTimeline','sealedSubmission','command','review','findExisting'];
module.exports={enabled,makeR8,...Object.fromEntries(METHODS.map(name=>[name,args=>service()[name](args)]))};
