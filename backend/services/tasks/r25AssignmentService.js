'use strict';
const contracts=require('./canonicalContracts');
const {invalid,conflict,forbidden,missing,boundedText,pagination}=require('./corePersistence');
const {assertCapability,grant}=require('./currentAccess');
const scope=require('./r25Scope');
const routing=require('./r25RoutingPolicy');
const {candidateRoutes,assertAssignmentRouting}=require('./assignmentRouting');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {profiles}=require('./r14OperationsPolicy');
const pending=task=>['ASSIGNED','ACCEPTED'].includes(task.Status);
function makeAssignmentManagement({sql,db,access,context,runtime,env=process.env}){
 async function admin(tx,actorId){
  const u=await access.administrator(tx,actorId);assertCapability(u,'tasks_view');await db.schemaReady(tx);await scope.schema(tx,sql);return u;
 }
 async function teams({actorId,page=1,limit=25,search=''}){
  const p=pagination(page,limit);if(typeof search!=='string'||search.length>100)throw invalid('Invalid team search.');
  return db.transaction(async tx=>{
   await admin(tx,actorId);
   const request=()=>tx.request().input('search',sql.NVarChar(100),search.trim());
   const where=" FROM dbo.Teams t WHERE @search='' OR CHARINDEX(@search,t.Name)>0";
   const total=(await request().query("SELECT COUNT_BIG(*) total"+where)).recordset[0].total;
   const rows=(await request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query("SELECT t.Id id,t.Name name"+where+" ORDER BY t.Name,t.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;")).recordset;
   return {teams:rows,pagination:{page,limit,total:Number(total)}};
  });
 }
 async function candidates(tx,c){
  const {row,user,scope:team,portfolio,profile,definition}=c;
  if(!pending(row))return [];
  const result=team?await scope.teamCandidates(tx,sql,access,user,team.id,definition):
   await candidateRoutes(tx,sql,access,user,portfolio.map(s=>s.Id),profile,definition);
  // Optional source permissions beyond the profile registry must also hold.
  let cfg=null;
  if(profile.phase==='R12'){
   const v=(await tx.request().input('version',sql.VarChar(50),row.ReplacementVersionId).query("SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WHERE VersionId=@version;")).recordset[0];
   const policy=require('./r12PerformancePolicy');
   try{cfg=policy.policy(JSON.parse(v.ConfigJson));}catch{throw conflict('Saved monitoring policy unavailable.');}
   if(policy.hash(cfg)!==v.ConfigHash)throw conflict('Saved monitoring policy changed.');
  }
  const routes=[];
  for(const pair of result.routes){
   if(pair.assigneeId===row.AssignedTo&&pair.reviewerId===row.ReviewerId)continue;
   if(cfg){
    const w=await access.actor(tx,pair.assigneeId),r=await access.actor(tx,pair.reviewerId);
    if([w,r].some(u=>cfg.includeAds&&!grant(u,'adsreport_view')||cfg.includeTargets&&!grant(u,'targets_view')))continue;
   }
   routes.push(pair);
  }
  return routes;
 }
 async function pristine(tx,row){
  // Work already started or delegated is not transferable. Never expose an
  // earlier employee's notes, attachments, drafts or handoff to a new employee.
  const r=(await tx.request().input('id',sql.VarChar(50),row.Id).query(
   "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.PemsTaskHandoffs WHERE TaskInstanceId=@id) OR EXISTS(SELECT 1 FROM dbo.PemsTaskActivityUpdates WHERE TaskInstanceId=@id) "+
   "OR EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceFiles WHERE TaskInstanceId=@id) OR EXISTS(SELECT 1 FROM dbo.PemsR4ManagementEvidence WHERE TaskInstanceId=@id) "+
   "OR EXISTS(SELECT 1 FROM dbo.PemsR4ManagementDrafts WHERE TaskInstanceId=@id AND Revision>0) "+
   "OR EXISTS(SELECT 1 FROM dbo.PemsTaskInstances WHERE Id=@id AND (StartedAt IS NOT NULL OR SubmittedAt IS NOT NULL)) THEN 0 ELSE 1 END pristine;")).recordset[0];
  return r?.pristine===1;
 }
 async function options({actorId,taskId}){
  return db.transaction(async tx=>{
   await admin(tx,actorId);const c=await context(tx,actorId,taskId,'management');
   const state=await runtime.currentState({transaction:tx,force:true});
   const allowed=state.mode==='OPEN'&&env[c.profile.flag]==='true'&&pending(c.row)&&await pristine(tx,c.row);
   return {taskId,revision:c.row.ReplacementRevision,canCancel:allowed,canTransfer:allowed,routes:allowed?await candidates(tx,c):[],scope:c.scope||null,
    reason:allowed?null:'Only pending, unstarted work without attachments, drafts or handoffs may be transferred or cancelled.'};
  });
 }
 async function history({actorId,taskId,mode='employee'}){
  return db.transaction(async tx=>{
   const c=await context(tx,actorId,taskId,mode);await scope.schema(tx,sql);
   // Only global management receives private routing reasons and old people.
   // A newly assigned employee should not receive another user's history.
   if(mode!=='management')return {events:[]};
   const events=(await tx.request().input('id',sql.VarChar(50),c.row.Id).query(
    "SELECT TaskRevision revision,Action action,PreviousAssigneeId previousAssigneeId,PreviousReviewerId previousReviewerId,NewAssigneeId assigneeId,NewReviewerId reviewerId,ActorId actorId,Reason reason,CreatedAtUtc createdAtUtc FROM dbo.PemsTaskRoutingEvents WHERE TaskId=@id ORDER BY TaskRevision DESC;")).recordset;
   return {events};
  });
 }
 async function change({actorId,taskId,requestId,expectedRevision,action,assigneeId=null,reviewerId=null,reason}){
  const cmd=contracts.command({requestId,expectedRevision});
  if(!['TRANSFER','CANCEL'].includes(action))throw invalid('Choose reassignment or cancellation.');
  reason=boundedText(reason,'routing reason',{min:5,max:1000});
  if(action==='TRANSFER'){contracts.id(assigneeId);contracts.id(reviewerId);if(assigneeId===reviewerId)throw invalid('Independent reviewer required.');}
  else if(assigneeId!==null||reviewerId!==null)throw invalid('Cancellation cannot change people.');
  return db.transaction(async tx=>{
   await admin(tx,actorId);await runtime.assertAllowed('admit',{transaction:tx,force:true});
   const c=await context(tx,actorId,taskId,'management'),{row,user,scope:team,portfolio,profile,definition}=c;
   const receipt=await db.receipt(tx,'R25_ASSIGNMENT',row.Id,user.Id,cmd,{action,assigneeId,reviewerId,reason});
   if(receipt.replay)return receipt.replay;
   if(env[profile.flag]!=='true'||row.ReplacementRevision!==expectedRevision||!pending(row)||!await pristine(tx,row))throw conflict('Only current unstarted work can be reassigned or cancelled.');
   if(action==='TRANSFER'){
    if(!routing.matches(definition.policy,assigneeId,reviewerId,team?.id||null))throw conflict('The destination must comply with the pinned routing policy.');
    if(!(await candidates(tx,c)).some(x=>x.assigneeId===assigneeId&&x.reviewerId===reviewerId))throw forbidden();
    if(team)await scope.assertTeamRouting(tx,sql,team.id,assigneeId,reviewerId);else await assertAssignmentRouting(tx,sql,assigneeId,reviewerId,portfolio.map(s=>s.Id));
   }
   const next=expectedRevision+1,status=action==='TRANSFER'?'ASSIGNED':'CANCELLED';
   await grantWrite(tx,sql,row.Id);
   await tx.request().input('id',sql.VarChar(50),row.Id).input('rev',sql.Int,expectedRevision).input('action',sql.VarChar(10),action)
    .input('worker',sql.VarChar(50),assigneeId).input('reviewer',sql.VarChar(50),reviewerId).query(
     "INSERT dbo.PemsTaskRoutingGrants(TransactionId,TaskId,OldRevision,Action,NewAssigneeId,NewReviewerId) VALUES(CURRENT_TRANSACTION_ID(),@id,@rev,@action,@worker,@reviewer);");
   const changed=(await tx.request().input('id',sql.VarChar(50),row.Id).input('rev',sql.Int,expectedRevision).input('status',sql.VarChar(30),status)
    .input('worker',sql.VarChar(50),assigneeId||row.AssignedTo).input('reviewer',sql.VarChar(50),reviewerId||row.ReviewerId).query(
     "UPDATE dbo.PemsTaskInstances SET AssignedTo=@worker,ReviewerId=@reviewer,Status=@status,AcceptedAt=CASE WHEN @status='ASSIGNED' THEN NULL ELSE AcceptedAt END,AssignedAt=CASE WHEN @status='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,AssigneeName=CASE WHEN @status='ASSIGNED' THEN NULL ELSE AssigneeName END,ReviewerName=CASE WHEN @status='ASSIGNED' THEN NULL ELSE ReviewerName END,UpdatedAt=dbo.GetEnvDate(),ReplacementRevision=ReplacementRevision+1 "+
     "WHERE Id=@id AND ReplacementRevision=@rev AND Status IN('ASSIGNED','ACCEPTED');SELECT @@ROWCOUNT n;")).recordset[0]?.n;
   if(changed!==1)throw conflict('Task changed before routing committed.');
   await tx.request().input('task',sql.VarChar(50),row.Id).input('revision',sql.Int,next).input('action',sql.VarChar(10),action)
    .input('oldWorker',sql.VarChar(50),row.AssignedTo).input('oldReviewer',sql.VarChar(50),row.ReviewerId)
    .input('worker',sql.VarChar(50),assigneeId).input('reviewer',sql.VarChar(50),reviewerId).input('actor',sql.VarChar(50),user.Id).input('reason',sql.NVarChar(1000),reason).query(
     "INSERT dbo.PemsTaskRoutingEvents(TaskId,TaskRevision,Action,PreviousAssigneeId,PreviousReviewerId,NewAssigneeId,NewReviewerId,ActorId,Reason) VALUES(@task,@revision,@action,@oldWorker,@oldReviewer,@worker,@reviewer,@actor,@reason);");
   await db.audit(tx,{kind:'TASK_ROUTING',resourceId:row.Id,taskId:row.Id,actorId:user.Id,action:action==='TRANSFER'?'TASK_REASSIGNED':'TASK_CANCELLED',details:{revision:next,previousAssigneeId:row.AssignedTo,previousReviewerId:row.ReviewerId,assigneeId,reviewerId,reason}});
   await outbox.append(tx,sql,{Id:row.Id,AssignedTo:assigneeId||row.AssignedTo,ReviewerId:reviewerId||row.ReviewerId},next,action==='TRANSFER'?'TASK_REASSIGNED':'TASK_CANCELLED');
   await tx.request().input('task',sql.VarChar(50),row.Id).query("DELETE dbo.PemsTaskRoutingGrants WHERE TransactionId=CURRENT_TRANSACTION_ID() AND TaskId=@task;");
   await revokeWrite(tx,sql,row.Id);
   return db.putReceipt(tx,'R25_ASSIGNMENT',row.Id,user.Id,cmd,receipt.payloadHash,{taskId:row.Id,status,revision:next,assigneeId:assigneeId||row.AssignedTo,reviewerId:reviewerId||row.ReviewerId});
  });
 }
 async function availability({actorId,userId}){
  contracts.id(userId);
  return db.transaction(async tx=>{
   await admin(tx,actorId);const u=await access.actor(tx,userId);if(u.Id!==userId)throw forbidden();
   const row=(await tx.request().input('id',sql.VarChar(50),userId).query("SELECT UntilUtc untilUtc,Revision revision FROM dbo.PemsTaskAssignmentPauses WHERE UserId=@id;")).recordset[0];
   return {userId,revision:row?.revision||0,untilUtc:row&&new Date(row.untilUtc).getTime()>Date.now()?new Date(row.untilUtc).toISOString():null};
  });
 }
 async function setAvailability({actorId,userId,requestId,expectedRevision,untilUtc=null,reason}){
  contracts.id(userId);const cmd=contracts.command({requestId,expectedRevision});
  if(untilUtc!==null)untilUtc=contracts.utc(untilUtc);
  reason=boundedText(reason,'availability reason',{min:5,max:1000});
  return db.transaction(async tx=>{
   const manager=await admin(tx,actorId);await runtime.assertAllowed('write',{transaction:tx,force:true});
   const u=await access.actor(tx,userId);if(u.Id!==userId)throw forbidden();
   if(!(grant(u,'tasks_execute')||grant(u,'tasks_approve')))throw forbidden();
   const receipt=await db.receipt(tx,'R25_AVAILABILITY',userId,manager.Id,cmd,{untilUtc,reason});
   if(receipt.replay)return receipt.replay;
   if(untilUtc!==null&&(Date.parse(untilUtc)<=Date.now()||Date.parse(untilUtc)>Date.now()+90*86400000))throw invalid('Choose a future date within 90 days.');
   const current=(await tx.request().input('id',sql.VarChar(50),userId).query("SELECT Revision FROM dbo.PemsTaskAssignmentPauses WITH(UPDLOCK,HOLDLOCK) WHERE UserId=@id;")).recordset[0];
   if((current?.Revision||0)!==expectedRevision)throw conflict('Assignment availability changed. Reload before retrying.');
   const next=expectedRevision+1;
   await tx.request().input('id',sql.VarChar(50),userId).input('until',sql.DateTime2(3),new Date(untilUtc||'1970-01-01T00:00:00.000Z'))
    .input('actor',sql.VarChar(50),manager.Id).input('revision',sql.Int,next).query(
     "IF EXISTS(SELECT 1 FROM dbo.PemsTaskAssignmentPauses WHERE UserId=@id) UPDATE dbo.PemsTaskAssignmentPauses SET UntilUtc=@until,Revision=@revision,UpdatedBy=@actor,UpdatedAtUtc=SYSUTCDATETIME() WHERE UserId=@id;"+
     "ELSE INSERT dbo.PemsTaskAssignmentPauses(UserId,UntilUtc,Revision,UpdatedBy) VALUES(@id,@until,@revision,@actor);");
   await db.audit(tx,{kind:'ASSIGNMENT_AVAILABILITY',resourceId:userId,actorId:manager.Id,action:'ASSIGNMENT_AVAILABILITY_CHANGED',details:{untilUtc,revision:next,reason}});
   return db.putReceipt(tx,'R25_AVAILABILITY',userId,manager.Id,cmd,receipt.payloadHash,{userId,untilUtc,revision:next});
  });
 }
 return {teams,options,history,change,availability,setAvailability};
}
module.exports={makeAssignmentManagement};
