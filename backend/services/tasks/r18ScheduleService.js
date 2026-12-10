'use strict';
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const planner=require('./r4CalendarPlanner');
const rules=require('./r18SchedulePolicy');
const automation=require('./taskAutomationPolicy');
const portfolioRules=require('./portfolioScheduleService');
const {issue,requestIdentity}=require('./r18AdmissionContext');
const {assertAssignmentRouting}=require('./assignmentRouting');
const r25Scope=require('./r25Scope');
const {profiles}=require('./r14OperationsPolicy');
const {makePersistence,invalid,conflict,forbidden,missing,error,pagination,boundedText,normalizeError}=require('./corePersistence');
const {makeAccess,assertCapability,grant}=require('./currentAccess');
const {makeControl}=require('../taskRuntimeControl');
const {MIGRATION}=require('../../migrations/139_tasks_r18_recurring_dispatch');
const id=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R18_RECURRENCE_ENABLED==='true';
const engines={
 R4:['managementR4','makeManagementR4'],R5:['r5BuyBoxService','makeBuyBoxR5'],
 R6:['r6OosService','makeOosR6'],R7:['r7AspService','makeAspR7'],
 R8:['r8CasesCommunicationsService','makeR8'],R9:['r9DfService','makeDfR9'],
 R10:['r10PoService','makePoR10'],R11:['r11ListingService','makeListingR11'],
 R12:['r12PerformanceService','makePerformanceR12'],R13:['r13ReportService','makeReportR13']
};
const iso=v=>new Date(v).toISOString();
function diagnostic(cause){
 const e=normalizeError(cause);
 return typeof e?.code==='string'&&/^TASK[A-Z0-9_]{1,90}$/.test(e.code)?e.code:'TASKS_R18_DISPATCH_UNAVAILABLE';
}
function makeSchedules(deps){
 const {sql,getPool,security,resolveAccessProfile,explicitSeller,clock=()=>new Date(),generateId=id,isEnabled=enabled,env=process.env,control}=deps;
 const db=makePersistence({sql,getPool,generateId});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const adapters=new Map();
 function adapter(profile){
  const entry=engines[profile.phase];
  if(!entry)throw invalid('No specialist assignment adapter.');
  if(!adapters.has(profile.phase)){
   const [module,factory]=entry;
   adapters.set(profile.phase,require('./'+module)[factory](deps));
  }
  return adapters.get(profile.phase);
 }
 function profileFor(key){
  const p=profiles.find(x=>x.profileKey===key);
  if(!p)throw invalid('Unknown workflow profile.');
  return p;
 }
 const portfolio=portfolioRules.makePortfolioSchedules({db,sql,security,access,administrator,readVersion,readCalendar,activeProfile,adapter,runtime,clock,schema});
 function activeProfile(profile){if(env[profile.flag]!=='true')throw conflict('Specialist workflow is disabled.');}
 function gate(){if(!isEnabled())throw error('TASKS_R18_DISABLED','Recurring dispatch is disabled.',409);}
 async function schema(tx){
  await db.schemaReady(tx);
  const row=(await tx.request().input('migration',sql.NVarChar(200),MIGRATION).query(
   "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
   "AND EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='140_tasks_r18_schedule_collation_repair.js') "+
   "AND OBJECT_ID('dbo.PemsR18SchedulePlans','U') IS NOT NULL AND OBJECT_ID('dbo.PemsR18ScheduleSlots','U') IS NOT NULL "+
   "AND EXISTS(SELECT 1 FROM sys.triggers WHERE name='TR_R18SchedulePlan' AND parent_id=OBJECT_ID('dbo.PemsR18SchedulePlans') AND is_disabled=0) "+
   "AND EXISTS(SELECT 1 FROM sys.triggers WHERE name='TR_R18ScheduleSlot' AND parent_id=OBJECT_ID('dbo.PemsR18ScheduleSlots') AND is_disabled=0) "+
   "THEN 1 ELSE 0 END ready")).recordset[0];
  if(row?.ready!==1)throw error('TASKS_R18_SCHEMA_UNAVAILABLE','Schedule schema or guards unavailable.',503);
 }
 async function rollingReady(tx){
  const row=(await tx.request().query("SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='158_tasks_r18_ongoing_rules.js') AND OBJECT_ID('dbo.PemsR18SchedulePlanning','U') IS NOT NULL AND EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID('dbo.PemsR18SchedulePlanning') AND name='TR_R18SchedulePlanning' AND is_disabled=0) THEN 1 ELSE 0 END ready")).recordset[0];
  return row?.ready===1;
 }
 async function administrator(tx,actorId){
  const user=await access.administrator(tx,actorId);assertCapability(user,'tasks_view');return user;
 }
 async function readVersion(tx,versionId){
  const v=(await tx.request().input('id',sql.VarChar(50),contracts.id(versionId)).query(
   "SELECT v.Id,v.TemplateId,v.ProfileKey,v.DefinitionJson,v.DefinitionHash,v.Status,v.ContractSchemaVersion,t.IsActive,t.AutoAssign,t.RetiredAt "+
   "FROM dbo.PemsTaskTemplateVersions v WITH(HOLDLOCK) JOIN dbo.PemsTaskTemplates t WITH(HOLDLOCK) ON t.Id=v.TemplateId "+
   "JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id AND p.ProfileKey=v.ProfileKey WHERE v.Id=@id")).recordset[0];
  if(!v||v.Status!=='PUBLISHED'||v.ContractSchemaVersion!==1||v.IsActive||v.AutoAssign||v.RetiredAt)throw conflict('Select an inactive, published canonical execution version.');
  let definition;
  try{definition=contracts.definition(JSON.parse(v.DefinitionJson));}catch{throw conflict('Stored execution definition is malformed.');}
  if(definition.hash!==v.DefinitionHash||definition.value.profileKey!==v.ProfileKey||!contracts.readiness(definition.value).policyComplete)throw conflict('Published execution definition or policy is incomplete.');
  if(definition.value.oneOff===true)throw conflict('Custom one-time work cannot be scheduled.');
  let profile=profileFor(v.ProfileKey);
  if(profile.phase==='R12'){
   const saved=(await tx.request().input('version',sql.VarChar(50),v.Id).query('SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WITH(HOLDLOCK) WHERE VersionId=@version;')).recordset[0];
   const policy=require('./r12PerformancePolicy');let cfg;
   try{cfg=policy.policy(JSON.parse(saved.ConfigJson));}catch{throw conflict('Saved monitoring policy unavailable.');}
   if(policy.hash(cfg)!==saved.ConfigHash)throw conflict('Saved monitoring policy changed.');
   profile={...profile,permissions:[...new Set([...profile.permissions,...(cfg.includeAds?['adsreport_view']:[]),...(cfg.includeTargets?['targets_view']:[])])]};
  }
  return {row:v,definition:definition.value,profile};
 }
 async function readCalendar(tx,calendarId,revision){
  const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(calendarId)).input('rev',sql.Int,revision).query(
   "SELECT c.Id,c.Revision,c.DefinitionHash CurrentHash,v.DefinitionJson,v.DefinitionHash FROM dbo.PemsTaskBusinessCalendars c WITH(HOLDLOCK) "+
   "JOIN dbo.PemsTaskCalendarVersions v ON v.CalendarId=c.Id AND v.Revision=@rev WHERE c.Id=@id AND c.Revision=@rev")).recordset[0];
  if(!row)throw conflict('The business calendar revision changed or is unavailable.');
  const definition=planner.calendarDefinition(JSON.parse(row.DefinitionJson));
  if(planner.calendarHash(definition)!==row.DefinitionHash||row.CurrentHash!==row.DefinitionHash)throw conflict('Approved calendar integrity check failed.');
  return {id:row.Id,revision:row.Revision,definition,hash:row.DefinitionHash};
 }
 async function peopleAndSellers(tx,manager,p,profile){
  const worker=await access.actor(tx,p.assigneeId),reviewer=await access.actor(tx,p.reviewerId);
  assertCapability(worker,'tasks_view');assertCapability(worker,'tasks_execute');assertCapability(reviewer,'tasks_view');assertCapability(reviewer,'tasks_approve');
  if(p.teamId){if(profile.phase!=='R4')throw invalid('Only general tasks support team schedules.');await r25Scope.assertTeamRouting(tx,sql,p.teamId,p.assigneeId,p.reviewerId);return;}
  const rows=(await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(p.sellerIds)).query(
   "SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) JOIN OPENJSON(@ids) j ON j.value=s.Id ORDER BY s.Id")).recordset;
  if(rows.length!==p.sellerIds.length||rows.some(s=>!s.IsActive||security.market(s.Marketplace)!=='amazon.in'))throw forbidden();
  await assertAssignmentRouting(tx,sql,p.assigneeId,p.reviewerId,p.sellerIds);
  for(const user of [manager,worker,reviewer]){
   access.assertPortfolio(user,rows,{active:true});
   if(!profile.permissions.every(k=>grant(user,k)))throw forbidden();
  }
 }
 async function prepare(tx,manager,input){
  if(!input||typeof input!=='object')throw invalid('Reviewed schedule input required.');
  const v=await readVersion(tx,input.versionId);
  activeProfile(v.profile);
  const p=rules.normalizedInput(input,v.profile.profileKey);
  automation.assertRuleManager(manager,p);
  if(!p.endDate&&!await rollingReady(tx))throw conflict('Continuous task workflow planning storage is unavailable.');
  const calendar=await readCalendar(tx,p.calendarId,p.calendarRevision);
  const result=rules.buildPlan({input:p,definition:v.definition,templateId:v.row.TemplateId,calendar,now:clock()});
  await peopleAndSellers(tx,manager,p,v.profile);
  if(p.taskRule&&v.profile.phase==='R7')await automation.assertAspSource(tx,sql,p,clock());
  if(!p.teamId)await portfolioRules.assertNoPortfolioOverlap(tx,sql,v.profile.profileKey);
  await automation.assertNoRuleOverlap(tx,sql,{profileKey:v.profile.profileKey,config:result.config,slots:result.slots});
  const identity={templateId:v.row.TemplateId,profileKey:v.profile.profileKey,definitionHash:v.row.DefinitionHash,calendarHash:calendar.hash,config:result.config,slots:result.slots,...(result.plannedThrough&&{plannedThrough:result.plannedThrough})};
  return {...identity,previewHash:contracts.hash(identity)};
 }
 async function status({actorId}){
  return db.transaction(async tx=>{
   await administrator(tx,actorId);
   if(!isEnabled())return {enabled:false,automaticAdmission:false,liveProviderCertified:false};
   await schema(tx);
   const control=await runtime.currentState({transaction:tx,force:true});
   return {enabled:true,automaticAdmission:control.mode==='OPEN',ongoingSupported:await rollingReady(tx),portfolioSupported:await portfolioRules.ready(tx),escalationsSupported:await require('./portfolioScheduleEscalations').ready(tx,sql),resolutionSupported:await require('./portfolioScheduleResolution').ready(tx,sql),runtimeMode:control.mode,epoch:control.epoch,liveProviderCertified:false,profiles:profiles.map(p=>({profileKey:p.profileKey,label:p.label,enabled:env[p.flag]==='true'}))};
  });
 }
 async function preview({actorId,input}){
  gate();
  if(input?.sellerScope==='ALL_ASSIGNED')return portfolio.preview({actorId,input});
  return db.transaction(async tx=>{await schema(tx);const manager=await administrator(tx,actorId);return prepare(tx,manager,input);});
 }
 async function create({actorId,requestId,expectedRevision,input,previewHash}){
  gate();
  if(input?.sellerScope==='ALL_ASSIGNED')return portfolio.create({actorId,requestId,expectedRevision,input,previewHash});
  const cmd=contracts.command({requestId,expectedRevision});
  if(expectedRevision!==0||typeof previewHash!=='string'||!/^[a-f0-9]{64}$/.test(previewHash))throw invalid('Exact schedule preview and new command revision required.');
  return db.transaction(async tx=>{
   await schema(tx);const state=await runtime.assertAllowed('admit',{transaction:tx,force:true});
   const manager=await administrator(tx,actorId);
   // Validate current identity and seller scope even when retrying a committed enrollment.
   const v=await readVersion(tx,input?.versionId),p=rules.normalizedInput(input,v.profile.profileKey);
   automation.assertRuleManager(manager,p);
   await peopleAndSellers(tx,manager,p,v.profile);
   const receipt=await db.receipt(tx,'R18_PLAN_CREATE','global',manager.Id,cmd,{input:p,previewHash});
   if(receipt.replay)return receipt.replay;
   const planned=await prepare(tx,manager,p);
   if(planned.previewHash!==previewHash)throw conflict('Schedule preview changed. Review the current calendar, time and occurrences again.');
   if(!planned.slots.some(s=>s.state==='PENDING'))throw invalid('Schedule must include at least one future eligible occurrence.');
   const planId=generateId(),hash=contracts.hash(planned.config);
   await tx.request().input('id',sql.VarChar(50),planId).input('tid',sql.VarChar(50),planned.templateId)
    .input('profile',sql.VarChar(50),planned.profileKey).input('version',sql.VarChar(50),p.versionId)
    .input('assignee',sql.VarChar(50),p.assigneeId).input('reviewer',sql.VarChar(50),p.reviewerId)
    .input('calendar',sql.VarChar(50),p.calendarId).input('calRev',sql.Int,p.calendarRevision)
    .input('config',sql.NVarChar(sql.MAX),JSON.stringify(planned.config)).input('hash',sql.Char(64),hash)
    .input('calHash',sql.Char(64),planned.calendarHash).input('defHash',sql.Char(64),planned.definitionHash)
    .input('epoch',sql.Int,state.epoch).input('actor',sql.VarChar(50),manager.Id).query(
     "INSERT dbo.PemsR18SchedulePlans(Id,TemplateId,ProfileKey,VersionId,AssigneeId,ReviewerId,CalendarId,CalendarRevision,ConfigJson,ConfigHash,CalendarHash,DefinitionHash,RuntimeEpoch,State,Revision,CreatedBy) "+
     "VALUES(@id,@tid,@profile,@version,@assignee,@reviewer,@calendar,@calRev,@config,@hash,@calHash,@defHash,@epoch,'ACTIVE',0,@actor)");
   await putSlots(tx,planId,planned.templateId,p.assigneeId,planned.slots);
   if(planned.plannedThrough)await tx.request().input('plan',sql.VarChar(50),planId).input('through',sql.VarChar(10),planned.plannedThrough)
    .input('now',sql.DateTime2(3),clock()).query("INSERT dbo.PemsR18SchedulePlanning(PlanId,PlannedThrough,LastAttemptUtc) VALUES(@plan,CONVERT(date,@through,23),@now)");
   await db.audit(tx,{kind:'R18_PLAN',resourceId:planId,actorId:manager.Id,action:'R18_SCHEDULE_CREATED',details:{profileKey:planned.profileKey,configHash:hash,previewHash,slotCount:planned.slots.length,epoch:state.epoch}});
   return db.putReceipt(tx,'R18_PLAN_CREATE','global',manager.Id,cmd,receipt.payloadHash,{id:planId,revision:0,slotCount:planned.slots.length,profileKey:planned.profileKey,state:'ACTIVE'});
  });
 }
 async function putSlots(tx,planId,templateId,assigneeId,slots){
   for(const slot of slots){
    // Unique identity spans all versions and all plans for this template/employee/day.
    await tx.request().input('id',sql.VarChar(50),generateId()).input('plan',sql.VarChar(50),planId)
     .input('template',sql.VarChar(50),templateId).input('assignee',sql.VarChar(50),assigneeId)
     .input('date',sql.VarChar(10),slot.localDate).input('at',sql.DateTime2(3),new Date(slot.atUtc))
     .input('due',sql.DateTime2(3),new Date(slot.dueAtUtc)).input('request',sql.VarChar(50),slot.requestId)
     .input('state',sql.VarChar(12),slot.state).input('reason',sql.VarChar(100),slot.reason).query(
      "INSERT dbo.PemsR18ScheduleSlots(Id,PlanId,TemplateId,AssigneeId,LocalDate,ScheduledAtUtc,DueAtUtc,RequestId,State,NextAttemptAtUtc,Diagnostic) "+
      "VALUES(@id,@plan,@template,@assignee,CONVERT(date,@date,23),@at,@due,@request,@state,@at,@reason)");
   }
 }
 function checkedPlan(row){
  if(!row)throw missing('Schedule not found.');
  const p=rules.normalizedInput(JSON.parse(row.ConfigJson),row.ProfileKey);
  if(contracts.hash(p)!==row.ConfigHash||p.versionId!==row.VersionId||p.assigneeId!==row.AssigneeId||p.reviewerId!==row.ReviewerId||p.calendarId!==row.CalendarId||p.calendarRevision!==row.CalendarRevision)throw conflict('Schedule approval integrity check failed.');
  return p;
 }
 async function list({actorId,page=1,limit=25,scope}){
  if(scope==='ALL_ASSIGNED')return portfolio.list({actorId,page,limit});
  if(scope!==undefined)throw invalid('Unsupported recurring workflow scope.');
  const p=pagination(page,limit);
  return db.transaction(async tx=>{
   await administrator(tx,actorId);await schema(tx);
   const rolling=await rollingReady(tx);
   const result=await tx.request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
    "SELECT COUNT_BIG(*) total FROM dbo.PemsR18SchedulePlans;"+
    "SELECT p.Id id,p.ProfileKey profileKey,p.TemplateId templateId,p.VersionId versionId,p.AssigneeId assigneeId,p.ReviewerId reviewerId,p.State state,p.Revision revision,p.CreatedAtUtc createdAtUtc,"+
    "MAX(JSON_VALUE(p.ConfigJson,'$.taskRule.name')) ruleName,MAX(JSON_VALUE(p.ConfigJson,'$.taskRule.trigger')) ruleTrigger,MAX(JSON_VALUE(p.ConfigJson,'$.extras.onlyAffected')) onlyAffected,"+
    "MAX(JSON_VALUE(p.ConfigJson,'$.endDate')) endDate,"+(rolling?"MAX(CONVERT(char(10),q.PlannedThrough,23)) plannedThrough,MAX(q.FailureCode) planningFailureCode,":"")+
    "MAX(NULLIF(LTRIM(RTRIM(CONCAT(w.FirstName,' ',w.LastName))),'')) assigneeName,MAX(NULLIF(LTRIM(RTRIM(CONCAT(r.FirstName,' ',r.LastName))),'')) reviewerName,"+
    "COUNT(s.Id) slotCount,SUM(CASE WHEN s.State='PENDING' THEN 1 ELSE 0 END) pending,SUM(CASE WHEN s.State='LINKED' THEN 1 ELSE 0 END) linked,SUM(CASE WHEN s.State='BLOCKED' THEN 1 ELSE 0 END) blocked,"+
    "SUM(CASE WHEN s.State='MISSED' THEN 1 ELSE 0 END) missed,SUM(CASE WHEN s.State='DEFERRED' THEN 1 ELSE 0 END) deferred,MIN(CASE WHEN s.State='PENDING' THEN s.ScheduledAtUtc END) nextAtUtc "+
    "FROM dbo.PemsR18SchedulePlans p LEFT JOIN dbo.PemsR18ScheduleSlots s ON s.PlanId=p.Id LEFT JOIN dbo.Users w ON w.Id=p.AssigneeId LEFT JOIN dbo.Users r ON r.Id=p.ReviewerId "+(rolling?"LEFT JOIN dbo.PemsR18SchedulePlanning q ON q.PlanId=p.Id ":"")+"GROUP BY p.Id,p.ProfileKey,p.TemplateId,p.VersionId,p.AssigneeId,p.ReviewerId,p.State,p.Revision,p.CreatedAtUtc ORDER BY p.CreatedAtUtc DESC,p.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;");
   return {plans:result.recordsets[1].map(({onlyAffected,ruleTrigger,...row})=>({...row,ruleTrigger:ruleTrigger||(onlyAffected==='true'?'OPEN_OOS':'SCHEDULED')})),pagination:{page,limit,total:Number(result.recordsets[0][0].total)}};
  });
 }
 async function detail({actorId,planId,page=1,limit,runId,workPage,workState}){
  if(portfolioRules.isPortfolioId(planId))return portfolio.detail({actorId,planId,page,limit:limit??25,runId,workPage,workState});
  if(runId!==undefined||workPage!==undefined||workState!==undefined)throw invalid('Seller receipts are only available on all-seller workflows.');
  limit=limit??90;
  const bounds=pagination(page,limit);
  return db.transaction(async tx=>{
   await administrator(tx,actorId);await schema(tx);
   const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(planId)).query("SELECT * FROM dbo.PemsR18SchedulePlans WHERE Id=@id")).recordset[0];
   const config=checkedPlan(row);
   const result=await tx.request().input('id',sql.VarChar(50),planId).input('skip',sql.Int,bounds.skip).input('take',sql.Int,bounds.limit).query(
    "SELECT COUNT_BIG(*) total FROM dbo.PemsR18ScheduleSlots WHERE PlanId=@id;"+
    "SELECT Id id,CONVERT(char(10),LocalDate,23) localDate,ScheduledAtUtc atUtc,DueAtUtc dueAtUtc,State state,AttemptCount attempts,Diagnostic diagnostic,TaskInstanceId taskId FROM dbo.PemsR18ScheduleSlots WHERE PlanId=@id ORDER BY LocalDate "+(config.endDate?"ASC":"DESC")+",Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;");
   const planning=!config.endDate&&await rollingReady(tx)?(await tx.request().input('id',sql.VarChar(50),planId).query("SELECT CONVERT(char(10),PlannedThrough,23) plannedThrough,FailureCode planningFailureCode FROM dbo.PemsR18SchedulePlanning WHERE PlanId=@id")).recordset[0]:null;
   return {id:planId,profileKey:row.ProfileKey,templateId:row.TemplateId,state:row.State,revision:row.Revision,config,slots:result.recordsets[1],pagination:{page,limit,total:Number(result.recordsets[0][0].total)},...(planning||{}),createdBy:row.CreatedBy,stoppedBy:row.StoppedBy,stopReason:row.StopReason};
  });
 }
 async function stop({actorId,planId,requestId,expectedRevision,reason}){
  if(portfolioRules.isPortfolioId(planId))return portfolio.stop({actorId,planId,requestId,expectedRevision,reason});
  const cmd=contracts.command({requestId,expectedRevision});planId=contracts.id(planId);reason=boundedText(reason,'schedule stop reason',{min:5,max:1000});
  return db.transaction(async tx=>{
   await schema(tx);await runtime.assertAllowed('write',{transaction:tx,force:true});const manager=await administrator(tx,actorId);
   const row=(await tx.request().input('id',sql.VarChar(50),planId).query("SELECT * FROM dbo.PemsR18SchedulePlans WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id")).recordset[0];
   checkedPlan(row);
   const receipt=await db.receipt(tx,'R18_PLAN_STOP',planId,manager.Id,cmd,{reason});if(receipt.replay)return receipt.replay;
   if(row.State!=='ACTIVE'||row.Revision!==expectedRevision)throw conflict('Schedule changed. Refresh before stopping.');
   await tx.request().input('id',sql.VarChar(50),planId).input('actor',sql.VarChar(50),manager.Id).input('reason',sql.NVarChar(1000),reason).query(
    "UPDATE dbo.PemsR18ScheduleSlots SET State='DEFERRED',Diagnostic='PLAN_STOPPED',UpdatedAtUtc=SYSUTCDATETIME() WHERE PlanId=@id AND State='PENDING';"+
    "UPDATE dbo.PemsR18SchedulePlans SET State='STOPPED',Revision=1,StoppedBy=@actor,StoppedAtUtc=SYSUTCDATETIME(),StopReason=@reason WHERE Id=@id AND State='ACTIVE';");
   await db.audit(tx,{kind:'R18_PLAN',resourceId:planId,actorId:manager.Id,action:'R18_SCHEDULE_STOPPED',details:{reason}});
   return db.putReceipt(tx,'R18_PLAN_STOP',planId,manager.Id,cmd,receipt.payloadHash,{id:planId,state:'STOPPED',revision:1});
  });
 }
 async function settle(tx,row,state,reason,taskId=null,failed=false){
  await tx.request().input('id',sql.VarChar(50),row.Id).input('state',sql.VarChar(12),state).input('reason',sql.VarChar(100),reason) .input('task',sql.VarChar(50),taskId).input('inc',sql.Int,failed?1:0).query(
   "UPDATE dbo.PemsR18ScheduleSlots SET State=@state,Diagnostic=@reason,TaskInstanceId=@task,AttemptCount=AttemptCount+@inc,UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id AND State='PENDING';IF @@ROWCOUNT<>1 THROW 53901,'Schedule occurrence changed.',1;");
  await db.audit(tx,{kind:'R18_SLOT',resourceId:row.Id,taskId,actorId:'SYSTEM_R18',action:'R18_SLOT_'+state,details:{planId:row.PlanId,reason}});
  return {processed:true,slotId:row.Id,state,taskId,reason};
 }
 // Renew one eligible rolling plan in a bounded transaction. Persist failures
 // and rotate attempts, so a revoked actor or changed calendar cannot starve
 // the other plans. No work is assigned during planning.
 async function refreshOngoing(){
  if(!isEnabled())return {processed:false,disabled:true};
  return db.transaction(async tx=>{
   await schema(tx);
   if(!await rollingReady(tx))return {processed:false};
   const state=await runtime.currentState({transaction:tx,force:true});
   if(state.mode!=='OPEN')return {processed:false};
   const now=clock();
   const candidate=(await tx.request().input('now',sql.DateTime2(3),now).input('epoch',sql.Int,state.epoch).query(
    "SELECT TOP(1) p.*,CONVERT(char(10),q.PlannedThrough,23) ThroughDate FROM dbo.PemsR18SchedulePlans p WITH(UPDLOCK,HOLDLOCK) "+
    "JOIN dbo.PemsR18SchedulePlanning q WITH(UPDLOCK,HOLDLOCK) ON q.PlanId=p.Id "+
    "WHERE p.State='ACTIVE' AND p.RuntimeEpoch=@epoch AND q.PlannedThrough<DATEADD(day,21,CONVERT(date,@now)) AND q.LastAttemptUtc<=DATEADD(minute,-10,@now) "+
    "ORDER BY q.LastAttemptUtc,p.Id;")).recordset[0];
   if(!candidate)return {processed:false};
   let failure=null,planned;
   try{
    const p=checkedPlan(candidate);
    if(p.endDate||!p.taskRule)throw conflict('Continuous planning requires an ongoing named rule.');
    const manager=await administrator(tx,candidate.CreatedBy);automation.assertRuleManager(manager,p);
    const v=await readVersion(tx,candidate.VersionId);activeProfile(v.profile);
    if(v.row.TemplateId!==candidate.TemplateId||v.row.ProfileKey!==candidate.ProfileKey||v.row.DefinitionHash!==candidate.DefinitionHash)throw conflict('Execution version changed.');
    const calendar=await readCalendar(tx,candidate.CalendarId,candidate.CalendarRevision);
    if(calendar.hash!==candidate.CalendarHash)throw conflict('Calendar approval changed.');
    await peopleAndSellers(tx,manager,p,v.profile);
    const rangeStart=[rules.addDays(candidate.ThroughDate,1),rules.localDate(now,calendar.definition.timeZone)].sort().at(-1);
    planned=rules.buildPlan({input:p,definition:v.definition,templateId:candidate.TemplateId,calendar,now,rangeStart});
    await automation.assertNoRuleOverlap(tx,sql,{profileKey:candidate.ProfileKey,config:p,slots:planned.slots,planId:candidate.Id});
   }catch(e){
    if(![400,401,403,404,409,410].includes(e.status))throw e;
    failure=diagnostic(e);
   }
   if(!failure)await putSlots(tx,candidate.Id,candidate.TemplateId,candidate.AssigneeId,planned.slots);
   await tx.request().input('plan',sql.VarChar(50),candidate.Id).input('now',sql.DateTime2(3),now)
    .input('failure',sql.VarChar(100),failure).input('through',sql.VarChar(10),failure?candidate.ThroughDate:planned.plannedThrough).query(
     "UPDATE dbo.PemsR18SchedulePlanning SET LastAttemptUtc=@now,FailureCode=@failure,PlannedThrough=CONVERT(date,@through,23) WHERE PlanId=@plan;");
   return {processed:true,planId:candidate.Id,planningFailureCode:failure,plannedThrough:failure?candidate.ThroughDate:planned.plannedThrough};
  });
 }
 async function runOnce(){
  if(!isEnabled())return {processed:false,disabled:true};
  let attempted=null;
  try{
   return await db.transaction(async tx=>{
    attempted=null;
    await schema(tx);const state=await runtime.currentState({transaction:tx,force:true});
    if(state.mode!=='OPEN')return {processed:false,runtimeMode:state.mode};
    const now=clock();
    const slot=(await tx.request().input('now',sql.DateTime2(3),now).query(
     "SELECT TOP(1) s.*,CONVERT(char(10),s.LocalDate,23) SlotDate FROM dbo.PemsR18ScheduleSlots s WITH(UPDLOCK,HOLDLOCK) "+
     "JOIN dbo.PemsR18SchedulePlans p WITH(HOLDLOCK) ON p.Id=s.PlanId AND p.State='ACTIVE' "+
     "WHERE s.State='PENDING' AND s.ScheduledAtUtc<=@now AND s.NextAttemptAtUtc<=@now ORDER BY s.NextAttemptAtUtc,s.ScheduledAtUtc,s.Id")).recordset[0];
    if(!slot)return {processed:false};
    attempted={id:slot.Id,attempts:slot.AttemptCount};
    const plan=(await tx.request().input('id',sql.VarChar(50),slot.PlanId).query("SELECT * FROM dbo.PemsR18SchedulePlans WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id")).recordset[0];
    const p=checkedPlan(plan);
    if(plan.State!=='ACTIVE'||plan.RuntimeEpoch!==state.epoch)return settle(tx,slot,'BLOCKED','RUNTIME_EPOCH_OR_PLAN_CHANGED');
    const atUtc=iso(slot.ScheduledAtUtc),dueAtUtc=iso(slot.DueAtUtc),localDate=slot.SlotDate;
    const identity={templateId:plan.TemplateId,assigneeId:plan.AssigneeId,localDate,atUtc};
    if(slot.RequestId!==requestIdentity(identity))return settle(tx,slot,'BLOCKED','OCCURRENCE_IDENTITY_MISMATCH');
    const decision=rules.decision({atUtc,dueAtUtc},now,p.graceMinutes);
    if(decision==='WAIT')return {processed:false};
    if(decision==='MISSED')return settle(tx,slot,p.missedRun==='SKIP'?'MISSED':'DEFERRED',p.missedRun==='SKIP'?'OUTSIDE_ADMISSION_WINDOW':'MANUAL_REVIEW_REQUIRED');
    const manager=await administrator(tx,plan.CreatedBy);
    automation.assertRuleManager(manager,p);
    const v=await readVersion(tx,plan.VersionId);activeProfile(v.profile);
    if(v.row.TemplateId!==plan.TemplateId||v.row.ProfileKey!==plan.ProfileKey||v.row.DefinitionHash!==plan.DefinitionHash)throw conflict('Execution version changed.');
    const calendar=await readCalendar(tx,plan.CalendarId,plan.CalendarRevision);
    if(calendar.hash!==plan.CalendarHash)throw conflict('Calendar approval changed.');
    // Recompute the slot against the exact approved definition/calendar before any write.
    const validated=rules.buildPlan({input:p,definition:v.definition,templateId:plan.TemplateId,calendar,now:new Date(atUtc)});
    const approved=validated.slots.find(s=>s.localDate===localDate);
    if(!approved||approved.state!=='PENDING'||approved.atUtc!==atUtc||approved.dueAtUtc!==dueAtUtc)throw conflict('Stored slot differs from the reviewed schedule.');
    await peopleAndSellers(tx,manager,p,v.profile);
    const occupied=(await tx.request().input('template',sql.VarChar(50),plan.TemplateId).input('profile',sql.VarChar(50),plan.ProfileKey)
     .input('key',sql.NVarChar(200),'schedule:'+localDate).input('group',sql.NVarChar(200),plan.AssigneeId).query(
      "SELECT Id FROM dbo.PemsTaskOccurrenceIdentities WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@template AND ProfileKey=@profile AND OccurrenceKey=@key AND GroupKey=@group")).recordset[0];
    if(occupied)return settle(tx,slot,'BLOCKED','EXISTING_OCCURRENCE_IDENTITY');
    if(p.taskRule?.trigger==='NO_OPEN_TASK'&&await automation.hasOpenWork(tx,sql,{profileKey:v.profile.profileKey,sellerIds:p.sellerIds,teamId:p.teamId}))return settle(tx,slot,'DEFERRED','OPEN_WORK_ALREADY_ASSIGNED');
    let selectedSellers=p.sellerIds,extra=v.profile.phase==='R13'?{...p.extras,reportDate:localDate}:p.extras;
    if(v.profile.phase==='R6'&&p.extras.onlyAffected===true){
     // Approval covers the maximum portfolio. Recheck the full scope above,
     // then admit only the subset with current unassigned open incidents.
     // Never manufacture an empty recovery task or infer a recovered ASIN.
     const {openIncidentCatalog,affectedSellerIds}=require('./r6AssignmentSources');
     const catalog=await openIncidentCatalog(tx,sql,p.sellerIds,'amazon.in');
     selectedSellers=affectedSellerIds(p.sellerIds,catalog);extra={onlyAffected:true};
     if(!selectedSellers.length)return settle(tx,slot,'DEFERRED','NO_NEW_OPEN_OOS_INCIDENTS');
    }
    const result=await adapter(v.profile).assign({actorId:manager.Id,versionId:plan.VersionId,requestId:slot.RequestId,expectedRevision:0,assigneeId:p.assigneeId,reviewerId:p.reviewerId,sellerIds:selectedSellers,...(p.teamId?{teamId:p.teamId}:{}),dueAtUtc,...extra},issue(tx,identity));
    // The migration trigger independently checks exact task and occurrence identity.
    if(!result?.id||result.status!=='ASSIGNED'||result.replayed)throw conflict('Specialist admission did not create the expected occurrence.');
    return settle(tx,slot,'LINKED','SPECIALIST_ASSIGNMENT_CREATED',result.id);
   });
  }catch(cause){
   if(!attempted)throw cause;
   // Failed specialist writes and occurrence records roll back together. A new
   // serializable transaction records bounded retries without racing a committed link.
   return db.transaction(async tx=>{
    const state=await runtime.currentState({transaction:tx,force:true});if(state.mode!=='OPEN')return {processed:false,runtimeMode:state.mode};
    const row=(await tx.request().input('id',sql.VarChar(50),attempted.id).query("SELECT * FROM dbo.PemsR18ScheduleSlots WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id")).recordset[0];
    if(!row||row.State!=='PENDING'||row.AttemptCount!==attempted.attempts)return {processed:true,concurrent:true};
    const code=diagnostic(cause),e=normalizeError(cause);
    if([400,403,404,409,410].includes(e.status)||row.AttemptCount>=2)return settle(tx,row,'BLOCKED',code,null,true);
    await tx.request().input('id',sql.VarChar(50),row.Id).input('next',sql.DateTime2(3),new Date(clock().getTime()+5*60000)).input('code',sql.VarChar(100),code).query(
     "UPDATE dbo.PemsR18ScheduleSlots SET AttemptCount=AttemptCount+1,NextAttemptAtUtc=@next,Diagnostic=@code,UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id AND State='PENDING';");
    return {processed:true,slotId:row.Id,state:'PENDING',reason:code,retry:true};
   });
  }
 }
 return {status,preview,create,list,detail,stop,runOnce,refreshOngoing,runPortfolioOnce:portfolio.runOnce,failures:portfolio.failures,escalatePortfolioOnce:portfolio.escalateOnce,failureAction:async args=>{if(['RETRY_NOW','RECOVER'].includes(args.action))gate();return portfolio.failureAction(args);}};
}
let live;
function service(){
 if(!live){const db=require('../../database/db');live=makeSchedules({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}
 return live;
}
let timer,active=false;
function startWorker({logger=require('../../utils/logger'),intervalMs=60000}={}){
 if(timer||!enabled())return false;
 async function tick(){
  if(active||!enabled())return;
  active=true;
  try{try{for(let i=0;i<5;i++){const result=await service().refreshOngoing();if(!result.processed)break;}}catch(e){logger.error('R18 rolling planning unavailable',{code:diagnostic(e)});}for(let i=0;i<10;i++){const result=await service().runOnce();if(!result.processed)break;}try{for(let i=0;i<30;i++){const result=await service().runPortfolioOnce();if(!result.processed)break;}}catch(e){logger.error('R18 all-seller dispatch unavailable',{code:diagnostic(e)});}try{for(let i=0;i<20;i++){const result=await service().escalatePortfolioOnce();if(!result.processed)break;}}catch(e){logger.error('R18 failure escalation unavailable',{code:diagnostic(e)});}}
  catch(e){logger.error('R18 recurring dispatch unavailable',{code:diagnostic(e)});}
  finally{active=false;}
 }
 timer=setInterval(()=>void tick(),intervalMs);timer.unref?.();void tick();return true;
}
function stopWorker(){if(timer)clearInterval(timer);timer=null;}
const METHODS=['status','preview','create','list','detail','stop','runOnce','failures','failureAction'];
module.exports={enabled,makeSchedules,startWorker,stopWorker,...Object.fromEntries(METHODS.map(method=>[method,args=>service()[method](args)]))};
