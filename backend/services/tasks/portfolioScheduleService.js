'use strict';
// All-seller native workflow coordinator. It is called by the existing R18
// worker; it never creates a task itself. Each occurrence snapshots the whole
// authorized portfolio; each bounded assignment batch re-resolves ownership.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const policy=require('./portfolioSchedulePolicy');
const automation=require('./taskAutomationPolicy');
const escalations=require('./portfolioScheduleEscalations');
const resolution=require('./portfolioScheduleResolution');
const {candidateRoutes}=require('./assignmentRouting');
const {issuePortfolio}=require('./r18AdmissionContext');
const {managementDetails}=require('./ruleAdmission');
const {openIncidentCatalog}=require('./r6AssignmentSources');
const {grant,assertCapability}=require('./currentAccess');
const {conflict,invalid,forbidden,missing,error,pagination,boundedText,normalizeError}=require('./corePersistence');
const iso=x=>new Date(x).toISOString();
const uid=()=>randomUUID().replaceAll('-','').slice(0,24);
const isPortfolioId=id=>typeof id==='string'&&/^pa_[a-f0-9]{24}$/.test(id);
const known=e=>[400,401,403,404,409,410].includes(e?.status);
const diagnostic=e=>typeof e?.code==='string'&&/^[A-Z0-9_]{1,100}$/.test(e.code)?e.code:'PORTFOLIO_WORKFLOW_UNAVAILABLE';

// Retry bookkeeping runs only after the failed admission transaction rolled back.
// A competing worker may already have consumed the same attempt or settled the seller.
async function recordFailedAttempts(tx,sql,{ruleId,runId,sellers,terminal,code,next}){
 const result=await tx.request().input('rule',sql.VarChar(50),ruleId).input('run',sql.VarChar(50),runId).input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellers))
  .input('terminal',sql.Bit,terminal).input('code',sql.VarChar(100),code).input('next',sql.DateTime2(3),next).query(`
  DECLARE @changed TABLE(sellerId varchar(50),state varchar(12));
  UPDATE x SET AttemptCount=AttemptCount+1,State=CASE WHEN @terminal=1 OR AttemptCount>=2 THEN 'BLOCKED' ELSE 'PENDING' END,Diagnostic=@code,NextAttemptAtUtc=@next
  OUTPUT inserted.SellerId,inserted.State INTO @changed
  FROM dbo.PemsR18PortfolioWork x JOIN OPENJSON(@ids) WITH(sellerId varchar(50),attempts int) j
   ON j.sellerId COLLATE DATABASE_DEFAULT=x.SellerId AND j.attempts=x.AttemptCount
  JOIN dbo.PemsR18PortfolioRuns r ON r.Id=x.RunId AND r.RuleId=@rule AND r.State='RUNNING'
  WHERE x.RunId=@run AND x.State='PENDING' AND x.AttemptCount<3;
  SELECT COUNT(*) n FROM @changed;SELECT sellerId FROM @changed WHERE state='BLOCKED';`);
 return {count:Number(result.recordsets[0][0].n),blocked:result.recordsets[1].map(x=>x.sellerId)};
}

async function ready(tx){
 const r=(await tx.request().query(`
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='159_tasks_r18_all_seller_rules.js')
  AND OBJECT_ID('dbo.PemsR18PortfolioRules','U') IS NOT NULL
  AND OBJECT_ID('dbo.PemsR18PortfolioRuns','U') IS NOT NULL
  AND OBJECT_ID('dbo.PemsR18PortfolioWork','U') IS NOT NULL
  AND (SELECT COUNT(*) FROM sys.triggers WHERE name IN('TR_R18PortfolioRule','TR_R18PortfolioRun','TR_R18PortfolioWork') AND is_disabled=0)=3
  AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsR18PortfolioRules') AND name='UX_R18PortfolioActiveProfile' AND is_unique=1 AND is_disabled=0)
 THEN 1 ELSE 0 END ready;`)).recordset[0];
 return r?.ready===1;
}
async function assertNoPortfolioOverlap(tx,sql,profileKey){
 if(!await ready(tx))return;
 const row=(await tx.request().input('profile',sql.VarChar(50),profileKey).query(
  "SELECT TOP(1) Id FROM dbo.PemsR18PortfolioRules WITH(UPDLOCK,HOLDLOCK) WHERE ProfileKey=@profile AND State='ACTIVE'")).recordset[0];
 if(row)throw conflict('An all-seller rule already covers this workflow. Review or stop it before approving another recurring plan.');
}
function makePortfolioSchedules({db,sql,security,access,administrator,readVersion,readCalendar,activeProfile,adapter,runtime,clock,schema}){
 async function gate(tx){if(!await ready(tx))throw error('TASKS_R18_PORTFOLIO_SCHEMA_UNAVAILABLE','All-seller workflow migration is unavailable.',503);await schema(tx);}
 async function manager(tx,actorId){
  const user=await administrator(tx,actorId);
  for(const key of ['rules_view','rules_manage','asinmanager_view'])assertCapability(user,key);
  if(security.marketScope(user)!==null)throw forbidden();
  return user;
 }
 async function portfolio(tx,user){
  const q=tx.request(),where=security.bindScope(q,sql,user,{marketplace:'amazon.in',status:'Active'},'s');
  const rows=(await q.query("SELECT s.Id,s.Name,s.Marketplace,s.IsActive FROM dbo.Sellers s WITH(HOLDLOCK) "+where+" ORDER BY s.Id")).recordset;
  if(rows.length)access.assertPortfolio(user,rows,{active:true});
  return rows;
 }
 async function noLegacyOverlap(tx,profileKey,startDate){
  const found=(await tx.request().input('profile',sql.VarChar(50),profileKey).input('start',sql.VarChar(10),startDate).query(
   "SELECT TOP(1) p.Id FROM dbo.PemsR18SchedulePlans p WITH(UPDLOCK,HOLDLOCK) WHERE p.ProfileKey=@profile AND JSON_QUERY(p.ConfigJson,'$.sellerIds') IS NOT NULL AND JSON_VALUE(p.ConfigJson,'$.teamId') IS NULL "+
   "AND ((p.State='ACTIVE' AND (JSON_VALUE(p.ConfigJson,'$.endDate') IS NULL OR EXISTS(SELECT 1 FROM dbo.PemsR18ScheduleSlots s WITH(HOLDLOCK) WHERE s.PlanId=p.Id AND s.LocalDate>=CONVERT(date,@start,23)))) OR EXISTS(SELECT 1 FROM dbo.PemsR18ScheduleSlots s WITH(HOLDLOCK) WHERE s.PlanId=p.Id AND s.LocalDate>=CONVERT(date,@start,23) AND s.State='LINKED'))")).recordset[0];
  if(found)throw conflict('Stop overlapping existing seller-selected recurring plans for this workflow before approving its all-seller rule.');
 }
 async function versionAndCalendar(tx,user,input){
  const v=await readVersion(tx,input.versionId);activeProfile(v.profile);
  if(!v.profile.permissions.every(k=>grant(user,k)))throw forbidden();
  const config=policy.normalize(input,v.profile.profileKey);
  const calendar=await readCalendar(tx,config.calendarId,config.calendarRevision);
  if(v.profile.profileKey==='MANAGEMENT_REQUEST')managementDetails(v.definition);
  return {v,config,calendar};
 }
 async function reportPolicy(tx,v){
  if(!policy.REPORTS.has(v.profile.profileKey))return null;
  const row=(await tx.request().input('version',sql.VarChar(50),v.row.Id).query('SELECT ConfigJson,ConfigHash FROM dbo.PemsR13ReportPolicies WITH(HOLDLOCK) WHERE VersionId=@version')).recordset[0];
  const p=require('./r13ReportPolicy');let config;
  try{config=p.policy(JSON.parse(row.ConfigJson));}catch{throw conflict('Published report policy unavailable.');}
  if(p.hash(config)!==row.ConfigHash)throw conflict('Published report policy changed.');
  return config;
 }
 async function prepare(tx,user,input){
  const {v,config,calendar}=await versionAndCalendar(tx,user,input);
  const projected=policy.forecast(config,v.definition,calendar,clock());
  await assertNoPortfolioOverlap(tx,sql,v.profile.profileKey);
  await noLegacyOverlap(tx,v.profile.profileKey,projected.slots[0].localDate);
  const prior=(await tx.request().input('profile',sql.VarChar(50),v.profile.profileKey).input('date',sql.VarChar(10),projected.slots[0].localDate).query("SELECT TOP(1) r.Id FROM dbo.PemsR18PortfolioRuns r WITH(HOLDLOCK) JOIN dbo.PemsR18PortfolioRules p ON p.Id=r.RuleId WHERE p.ProfileKey=@profile AND r.LocalDate>=CONVERT(date,@date,23)")).recordset[0];
  if(prior)throw conflict('This workflow already has execution history on the proposed start date. Choose a later start date.');
  const rows=await portfolio(tx,user),ids=new Set(rows.map(s=>s.Id));
  if((config.reportSettings||[]).some(s=>!ids.has(s.sellerId)))throw forbidden();
  const rp=await reportPolicy(tx,v);
  const identity={templateId:v.row.TemplateId,profileKey:v.profile.profileKey,definitionHash:v.row.DefinitionHash,calendarHash:calendar.hash,config,slots:projected.slots};
  const missingSettings=rp?rows.filter(s=>{const b=policy.reportConfig(config,s.Id,v.profile.profileKey);return !b||(rp.distributionRequired&&!b.destinationId);}).length:0;
  return {...identity,previewHash:contracts.hash(identity),sellerScope:policy.SCOPE,sellerCount:rows.length,missingReportSettings:missingSettings};
 }
 async function preview({actorId,input}){
  return db.transaction(async tx=>{await gate(tx);return prepare(tx,await manager(tx,actorId),input);});
 }
 async function create({actorId,input,requestId,expectedRevision,previewHash}){
  const cmd=contracts.command({requestId,expectedRevision});
  if(expectedRevision!==0||typeof previewHash!=='string'||!/^[a-f0-9]{64}$/.test(previewHash))throw invalid('Review the exact all-seller preview first.');
  return db.transaction(async tx=>{
   await gate(tx);const user=await manager(tx,actorId);
   const state=await runtime.assertAllowed('admit',{transaction:tx,force:true});
   const {config}=await versionAndCalendar(tx,user,input);
   const receipt=await db.receipt(tx,'R18_PORTFOLIO_CREATE','global',user.Id,cmd,{input:config,previewHash});
   if(receipt.replay)return receipt.replay;
   const planned=await prepare(tx,user,config);
   if(planned.previewHash!==previewHash)throw conflict('The reviewed workflow schedule changed. Preview again.');
   const slot=planned.slots[0],id='pa_'+uid();
   await tx.request().input('id',sql.VarChar(50),id).input('template',sql.VarChar(50),planned.templateId)
    .input('version',sql.VarChar(50),config.versionId).input('profile',sql.VarChar(50),planned.profileKey)
    .input('calendar',sql.VarChar(50),config.calendarId).input('revision',sql.Int,config.calendarRevision)
    .input('config',sql.NVarChar(sql.MAX),JSON.stringify(config)).input('hash',sql.Char(64),contracts.hash(config))
    .input('definition',sql.Char(64),planned.definitionHash).input('calendarHash',sql.Char(64),planned.calendarHash)
    .input('epoch',sql.Int,state.epoch).input('date',sql.VarChar(10),slot.localDate).input('at',sql.DateTime2(3),new Date(slot.atUtc))
    .input('due',sql.DateTime2(3),new Date(slot.dueAtUtc)).input('actor',sql.VarChar(50),user.Id).query(
    "INSERT dbo.PemsR18PortfolioRules(Id,TemplateId,VersionId,ProfileKey,CalendarId,CalendarRevision,ConfigJson,ConfigHash,DefinitionHash,CalendarHash,RuntimeEpoch,State,NextLocalDate,NextAtUtc,NextDueAtUtc,CreatedBy) VALUES(@id,@template,@version,@profile,@calendar,@revision,@config,@hash,@definition,@calendarHash,@epoch,'ACTIVE',CONVERT(date,@date,23),@at,@due,@actor)");
   await db.audit(tx,{kind:'R18_PLAN',resourceId:id,actorId:user.Id,action:'R18_ALL_SELLER_RULE_APPROVED',details:{profileKey:planned.profileKey,configHash:contracts.hash(config),sellerScope:policy.SCOPE}});
   return db.putReceipt(tx,'R18_PORTFOLIO_CREATE','global',user.Id,cmd,receipt.payloadHash,{id,state:'ACTIVE',revision:0,profileKey:planned.profileKey,sellerScope:policy.SCOPE});
  });
 }
 function checked(row){
  if(!row)throw missing('All-seller workflow not found.');
  const config=policy.normalize(JSON.parse(row.ConfigJson),row.ProfileKey);
  if(contracts.hash(config)!==row.ConfigHash||config.versionId!==row.VersionId||config.calendarId!==row.CalendarId||config.calendarRevision!==row.CalendarRevision)throw conflict('All-seller workflow approval integrity failed.');
  return config;
 }
 async function readRule(tx,id){return (await tx.request().input('id',sql.VarChar(50),id).query('SELECT *,CONVERT(char(10),NextLocalDate,23) NextDate FROM dbo.PemsR18PortfolioRules WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id')).recordset[0];}
 async function list({actorId,page=1,limit=25}){
  const p=pagination(page,limit);
  return db.transaction(async tx=>{
   await gate(tx);await manager(tx,actorId);
   const result=await tx.request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(`
    SELECT COUNT_BIG(*) total FROM dbo.PemsR18PortfolioRules;
    SELECT p.Id id,p.TemplateId templateId,p.VersionId versionId,p.ProfileKey profileKey,p.State state,p.Revision revision,
      JSON_VALUE(p.ConfigJson,'$.taskRule.name') ruleName,JSON_VALUE(p.ConfigJson,'$.taskRule.trigger') ruleTrigger,
      p.NextAtUtc nextAtUtc,p.Diagnostic planningFailureCode,
      (SELECT COUNT(*) FROM dbo.PemsR18PortfolioRuns r WHERE r.RuleId=p.Id) slotCount,
      COALESCE(w.pending,0) pending,COALESCE(w.linked,0) linked,COALESCE(w.blocked,0) blocked,COALESCE(w.deferred,0) deferred,
      (SELECT COUNT(*) FROM dbo.PemsR18PortfolioRuns r WHERE r.RuleId=p.Id AND r.State='MISSED') missed
    FROM dbo.PemsR18PortfolioRules p
    OUTER APPLY(SELECT SUM(CASE WHEN x.State='PENDING' THEN 1 ELSE 0 END) pending,COUNT(DISTINCT x.TaskId) linked,
       SUM(CASE WHEN x.State='BLOCKED' THEN 1 ELSE 0 END) blocked,SUM(CASE WHEN x.State='DEFERRED' THEN 1 ELSE 0 END) deferred
       FROM dbo.PemsR18PortfolioWork x JOIN dbo.PemsR18PortfolioRuns r ON r.Id=x.RunId WHERE r.RuleId=p.Id) w
    ORDER BY p.CreatedAtUtc DESC,p.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
   return {plans:result.recordsets[1].map(row=>({...row,sellerScope:policy.SCOPE,nextAtUtc:row.state==='ACTIVE'?row.nextAtUtc:null})),pagination:{page,limit,total:Number(result.recordsets[0][0].total)}};
  });
 }
 async function authorizeHistory(tx,user,row){
   const profile=require('./r14OperationsPolicy').profiles.find(p=>p.profileKey===row.ProfileKey);
   if(!profile||!profile.permissions.every(k=>grant(user,k)))throw forbidden();
   if(profile.phase==='R12'){
    const saved=(await tx.request().input('version',sql.VarChar(50),row.VersionId).query('SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WHERE VersionId=@version')).recordset[0];
    const performance=require('./r12PerformancePolicy');
    let cfg;try{cfg=performance.policy(JSON.parse(saved.ConfigJson));}catch{throw forbidden();}
    if(performance.hash(cfg)!==saved.ConfigHash||cfg.includeAds&&!grant(user,'adsreport_view')||cfg.includeTargets&&!grant(user,'targets_view'))throw forbidden();
   }
 }
 async function detail({actorId,planId,page=1,limit=25,runId,workPage=1,workState='ALL'}){
  const p=pagination(page,limit),w=pagination(workPage,50);
  if(!['ALL','BLOCKED','DEFERRED','PENDING','ASSIGNED'].includes(workState))throw invalid('Unsupported seller result filter.');
  return db.transaction(async tx=>{
   await gate(tx);const user=await manager(tx,actorId);const row=await readRule(tx,planId),config=checked(row);
   await authorizeHistory(tx,user,row);
   const result=await tx.request().input('id',sql.VarChar(50),planId).input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(`
    SELECT COUNT_BIG(*) total FROM dbo.PemsR18PortfolioRuns WHERE RuleId=@id;
    SELECT r.Id id,CONVERT(char(10),r.LocalDate,23) localDate,r.AtUtc atUtc,r.DueAtUtc dueAtUtc,r.State state,r.Diagnostic diagnostic,
      COALESCE(w.pending,0) pending,COALESCE(w.assigned,0) assigned,COALESCE(w.blocked,0) blocked,COALESCE(w.deferred,0) deferred,COALESCE(w.tasks,0) tasks
    FROM dbo.PemsR18PortfolioRuns r OUTER APPLY(SELECT SUM(CASE WHEN x.State='PENDING' THEN 1 ELSE 0 END) pending,
       SUM(CASE WHEN x.State='ASSIGNED' THEN 1 ELSE 0 END) assigned,SUM(CASE WHEN x.State='BLOCKED' THEN 1 ELSE 0 END) blocked,
       SUM(CASE WHEN x.State='DEFERRED' THEN 1 ELSE 0 END) deferred,COUNT(DISTINCT x.TaskId) tasks
       FROM dbo.PemsR18PortfolioWork x WHERE x.RunId=r.Id) w
    WHERE r.RuleId=@id ORDER BY r.LocalDate DESC,r.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
   const target=runId===undefined?result.recordsets[1][0]?.id:contracts.id(runId);
   let work=[],total=0;
   if(target){
    const exists=(await tx.request().input('rule',sql.VarChar(50),planId).input('run',sql.VarChar(50),target).query('SELECT Id FROM dbo.PemsR18PortfolioRuns WHERE Id=@run AND RuleId=@rule')).recordset[0];
    if(!exists)throw missing('All-seller occurrence not found.');
    const request=tx.request().input('run',sql.VarChar(50),target).input('skip',sql.Int,w.skip).input('take',sql.Int,w.limit).input('state',sql.VarChar(12),workState);
    const scope=security.bindScope(request,sql,user,{marketplace:'amazon.in'},'s');
    const filter=scope+" AND x.RunId=@run AND (@state='ALL' OR x.State=@state)";
    const records=await request.query(`
     SELECT COUNT_BIG(*) total FROM dbo.PemsR18PortfolioWork x JOIN dbo.Sellers s ON s.Id=x.SellerId ${filter};
     SELECT x.SellerId sellerId,x.SellerName sellerName,x.State state,x.Diagnostic diagnostic,x.TaskId taskId,x.AttemptCount attempts,CASE WHEN x.State='PENDING' THEN CONVERT(varchar(23),x.NextAttemptAtUtc,126)+'Z' END nextAttemptAtUtc,
       NULLIF(LTRIM(RTRIM(CONCAT(a.FirstName,' ',a.LastName))),'') assigneeName,
       NULLIF(LTRIM(RTRIM(CONCAT(r.FirstName,' ',r.LastName))),'') reviewerName
     FROM dbo.PemsR18PortfolioWork x JOIN dbo.Sellers s ON s.Id=x.SellerId LEFT JOIN dbo.Users a ON a.Id=x.AssigneeId LEFT JOIN dbo.Users r ON r.Id=x.ReviewerId
     ${filter} ORDER BY CASE x.State WHEN 'BLOCKED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END,x.SellerName,x.SellerId
     OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
    work=records.recordsets[1];total=Number(records.recordsets[0][0].total);
   }
   return {id:row.Id,profileKey:row.ProfileKey,state:row.State,revision:row.Revision,sellerScope:policy.SCOPE,config,slots:result.recordsets[1],pagination:{page,limit,total:Number(result.recordsets[0][0].total)},workRunId:target,work,workState,workPagination:{page:workPage,limit:50,total},planningFailureCode:row.Diagnostic,stopReason:row.StopReason};
  });
 }
 async function stop({actorId,planId,requestId,expectedRevision,reason}){
  const cmd=contracts.command({requestId,expectedRevision});reason=boundedText(reason,'stop reason',{min:5,max:1000});
  return db.transaction(async tx=>{
   await gate(tx);const user=await manager(tx,actorId);await runtime.assertAllowed('write',{transaction:tx,force:true});
   const row=await readRule(tx,planId);checked(row);
   const receipt=await db.receipt(tx,'R18_PORTFOLIO_STOP',planId,user.Id,cmd,{reason});
   if(receipt.replay)return receipt.replay;
   if(row.State!=='ACTIVE'||row.Revision!==expectedRevision)throw conflict('Rule changed. Refresh before stopping.');
   await tx.request().input('id',sql.VarChar(50),planId).input('actor',sql.VarChar(50),user.Id).input('reason',sql.NVarChar(1000),reason).query(`
    UPDATE x SET State='DEFERRED',Diagnostic='RULE_STOPPED' FROM dbo.PemsR18PortfolioWork x JOIN dbo.PemsR18PortfolioRuns r ON r.Id=x.RunId WHERE r.RuleId=@id AND r.State='RUNNING' AND x.State='PENDING';
    UPDATE dbo.PemsR18PortfolioRuns SET State='STOPPED',Diagnostic='RULE_STOPPED',CompletedAtUtc=SYSUTCDATETIME() WHERE RuleId=@id AND State='RUNNING';
    UPDATE dbo.PemsR18PortfolioRules SET State='STOPPED',Revision=1,StoppedBy=@actor,StoppedAtUtc=SYSUTCDATETIME(),StopReason=@reason WHERE Id=@id;`);
   await db.audit(tx,{kind:'R18_PLAN',resourceId:planId,actorId:user.Id,action:'R18_ALL_SELLER_RULE_STOPPED',details:{reason}});
   return db.putReceipt(tx,'R18_PORTFOLIO_STOP',planId,user.Id,cmd,receipt.payloadHash,{id:planId,state:'STOPPED',revision:1});
  });
 }
 async function finishIfDone(tx,runId){
  await tx.request().input('run',sql.VarChar(50),runId).query(`
   UPDATE dbo.PemsR18PortfolioRuns SET State='COMPLETE',CompletedAtUtc=SYSUTCDATETIME()
   WHERE Id=@run AND State='RUNNING' AND NOT EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioWork x WHERE x.RunId=@run AND x.State='PENDING');`);
 }
 async function disposition(tx,runId,sellers,state,code,task=null){
  if(!sellers.length)return;
  const result=(await tx.request().input('run',sql.VarChar(50),runId).input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellers))
   .input('state',sql.VarChar(12),state).input('code',sql.VarChar(100),code).input('task',sql.VarChar(50),task?.id||null)
   .input('assignee',sql.VarChar(50),task?.assigneeId||null).input('reviewer',sql.VarChar(50),task?.reviewerId||null).query(`
    UPDATE x SET State=@state,Diagnostic=@code,TaskId=@task,AssigneeId=@assignee,ReviewerId=@reviewer
    FROM dbo.PemsR18PortfolioWork x JOIN OPENJSON(@ids) j ON j.value COLLATE DATABASE_DEFAULT=x.SellerId WHERE x.RunId=@run AND x.State='PENDING';
    SELECT @@ROWCOUNT n;`)).recordset[0];
  if(Number(result.n)!==sellers.length)throw conflict('All-seller work changed during dispatch.');
  if(state==='BLOCKED')await escalations.enqueue(tx,sql,runId,sellers);
 }
 async function blockRun(tx,runId,code,state='BLOCKED'){
  const changed=(await tx.request().input('run',sql.VarChar(50),runId).input('code',sql.VarChar(100),code).input('state',sql.VarChar(12),state).query(`
   DECLARE @blocked TABLE(sellerId varchar(50));
   UPDATE dbo.PemsR18PortfolioWork SET State='BLOCKED',Diagnostic=@code OUTPUT inserted.SellerId INTO @blocked WHERE RunId=@run AND State='PENDING';
   UPDATE dbo.PemsR18PortfolioRuns SET State=@state,Diagnostic=@code,CompletedAtUtc=SYSUTCDATETIME() WHERE Id=@run AND State='RUNNING';
   SELECT sellerId FROM @blocked;`)).recordset;
  await escalations.enqueue(tx,sql,runId,changed.map(x=>x.sellerId));
 }
 async function recheck(tx,row){
  const config=checked(row),user=await manager(tx,row.CreatedBy);
  const {v,calendar}=await versionAndCalendar(tx,user,config);
  if(v.row.TemplateId!==row.TemplateId||v.profile.profileKey!==row.ProfileKey||v.row.DefinitionHash!==row.DefinitionHash||calendar.hash!==row.CalendarHash)throw conflict('Published workflow or calendar approval changed.');
  return {config,user,v,calendar};
 }
 async function planOnce(tx,row,state,now){
  let current;
  try{current=await recheck(tx,row);}catch(e){
   if(!known(e))throw e;
   await tx.request().input('id',sql.VarChar(50),row.Id).input('now',sql.DateTime2(3),now).input('code',sql.VarChar(100),diagnostic(e)).query('UPDATE dbo.PemsR18PortfolioRules SET Diagnostic=@code,LastAttemptUtc=@now WHERE Id=@id');
   return {processed:true,blocked:true};
  }
  const {config,user,v,calendar}=current;
  let next;
  try{
   const approved=policy.forecast(config,v.definition,calendar,new Date(row.NextAtUtc)).slots[0];
   if(approved.localDate!==row.NextDate||approved.atUtc!==iso(row.NextAtUtc)||approved.dueAtUtc!==iso(row.NextDueAtUtc))throw conflict('Stored next occurrence differs from the approved calendar.');
   next=policy.forecast(config,v.definition,calendar,now,row.NextDate).slots[0];
  }catch(e){
   if(!known(e))throw e;
   await tx.request().input('id',sql.VarChar(50),row.Id).input('now',sql.DateTime2(3),now).input('code',sql.VarChar(100),diagnostic(e)).query('UPDATE dbo.PemsR18PortfolioRules SET Diagnostic=@code,LastAttemptUtc=@now WHERE Id=@id');
   return {processed:true,blocked:true};
  }
  const missed=now.getTime()>Date.parse(iso(row.NextAtUtc))+config.graceMinutes*60000||now.getTime()>=Date.parse(iso(row.NextDueAtUtc));
  const runId=uid();
  await tx.request().input('run',sql.VarChar(50),runId).input('rule',sql.VarChar(50),row.Id).input('date',sql.VarChar(10),row.NextDate)
   .input('at',sql.DateTime2(3),row.NextAtUtc).input('due',sql.DateTime2(3),row.NextDueAtUtc).input('state',sql.VarChar(12),missed?'MISSED':'RUNNING').query(
    "INSERT dbo.PemsR18PortfolioRuns(Id,RuleId,LocalDate,AtUtc,DueAtUtc,State,Diagnostic,CompletedAtUtc) VALUES(@run,@rule,CONVERT(date,@date,23),@at,@due,@state,CASE WHEN @state='MISSED' THEN 'ADMISSION_WINDOW_EXPIRED' END,CASE WHEN @state='MISSED' THEN SYSUTCDATETIME() END)");
  if(!missed){
   // Resolve the seller universe from the current authorized scope, not any
   // saved seller list. New sellers participate in their next due run.
   const q=tx.request().input('run',sql.VarChar(50),runId).input('now',sql.DateTime2(3),now);
   const where=security.bindScope(q,sql,user,{marketplace:'amazon.in',status:'Active'},'s');
   await q.query("INSERT dbo.PemsR18PortfolioWork(RunId,SellerId,SellerName,State,NextAttemptAtUtc) SELECT @run,s.Id,LEFT(COALESCE(s.Name,s.Id),200),'PENDING',@now FROM dbo.Sellers s WITH(HOLDLOCK) "+where);
   await finishIfDone(tx,runId);
  }
  await tx.request().input('id',sql.VarChar(50),row.Id).input('date',sql.VarChar(10),next.localDate).input('at',sql.DateTime2(3),new Date(next.atUtc)).input('due',sql.DateTime2(3),new Date(next.dueAtUtc)).input('now',sql.DateTime2(3),now)
   .query("UPDATE dbo.PemsR18PortfolioRules SET NextLocalDate=CONVERT(date,@date,23),NextAtUtc=@at,NextDueAtUtc=@due,LastAttemptUtc=@now,Diagnostic=NULL WHERE Id=@id");
  return {processed:true,runId,planned:true};
 }
 async function freeInstant(tx,templateId,assigneeId,now){
  const row=(await tx.request().input('template',sql.VarChar(50),templateId).input('worker',sql.VarChar(50),assigneeId).input('start',sql.DateTime2(3),now).query(`
   DECLARE @slot datetime2(3)=@start;
   WHILE EXISTS(SELECT 1 FROM dbo.PemsTaskInstances WITH(UPDLOCK,HOLDLOCK) WHERE TemplateId=@template AND ReplacementOriginalAssigneeId=@worker AND ReplacementOccurrenceUtc=@slot)
     SET @slot=DATEADD(millisecond,1,@slot);
   SELECT DATEDIFF(millisecond,@start,@slot) offsetMs;`)).recordset[0];
  return new Date(now.getTime()+Number(row.offsetMs)).toISOString();
 }
 async function workOnce(tx,row,run,state,now,setAttempt){
  let current;
  try{current=await recheck(tx,row);}catch(e){if(!known(e))throw e;await blockRun(tx,run.Id,diagnostic(e));return {processed:true,blocked:true};}
  const {config,user,v}=current;
  if(now.getTime()>Date.parse(iso(run.AtUtc))+config.graceMinutes*60000||now.getTime()>=Date.parse(iso(run.DueAtUtc))){
   await blockRun(tx,run.Id,'ADMISSION_WINDOW_EXPIRED');return {processed:true,blocked:true};
  }
  const hasResolution=await resolution.ready(tx,sql);
  const candidates=(await tx.request().input('run',sql.VarChar(50),run.Id).input('now',sql.DateTime2(3),now).query(`
   SELECT TOP(20) x.SellerId sellerId,x.AttemptCount attempts FROM dbo.PemsR18PortfolioWork x WITH(UPDLOCK,HOLDLOCK)
   LEFT JOIN dbo.SellerTaskOwners o ON o.SellerId COLLATE DATABASE_DEFAULT=x.SellerId COLLATE DATABASE_DEFAULT WHERE x.RunId=@run AND x.State='PENDING' AND ${resolution.retryDue('x',hasResolution)}
   ORDER BY o.AssigneeId,o.ReviewerId,x.SellerId;`)).recordset;
  if(!candidates.length){await finishIfDone(tx,run.Id);return {processed:false};}
  // Do not charge untouched sellers when a single candidate fails before admission.
  setAttempt(null);
  const eligible=[],cache={actors:new Map()},limit=policy.batchLimit(v.profile.profileKey);
  let rp;try{rp=await reportPolicy(tx,v);}catch(e){if(!known(e))throw e;await blockRun(tx,run.Id,diagnostic(e));return {processed:true,blocked:true};}
  for(const {sellerId,attempts} of candidates){
   setAttempt({ruleId:row.Id,runId:run.Id,sellers:[{sellerId,attempts}]});
   let result;
   try{
    result=await candidateRoutes(tx,sql,access,user,[sellerId],v.profile,v.definition,{ruleTask:true,rulePreview:cache});
   }catch(e){if(!known(e))throw e;await disposition(tx,run.Id,[sellerId],'BLOCKED','SELLER_SCOPE_CHANGED');continue;}
   if(result.routes.length!==1){await disposition(tx,run.Id,[sellerId],'BLOCKED',result.routes.length?'OWNER_AMBIGUOUS':result.reason||'OWNER_OR_SUPERVISOR_UNAVAILABLE');continue;}
   const pair=result.routes[0];
   // Never suppress another seller's work because one seller has open tasks.
   if(config.taskRule.trigger==='NO_OPEN_TASK'&&await automation.hasOpenWork(tx,sql,{profileKey:v.profile.profileKey,sellerIds:[sellerId]})){
    await disposition(tx,run.Id,[sellerId],'DEFERRED','OPEN_WORK_ALREADY_ASSIGNED');continue;
   }
   if(v.profile.profileKey==='OOS_REPLENISHMENT'){
    const open=await openIncidentCatalog(tx,sql,[sellerId],'amazon.in',201);
    if(!open.length){await disposition(tx,run.Id,[sellerId],'DEFERRED','NO_NEW_OPEN_OOS_INCIDENTS');continue;}
    if(open.length>200){await disposition(tx,run.Id,[sellerId],'BLOCKED','NATIVE_WORKFLOW_CAPACITY');continue;}
   }
   if(v.profile.profileKey==='ASP_RECONCILIATION'){
    try{await automation.assertAspSource(tx,sql,{versionId:v.row.Id,sellerIds:[sellerId]},now);}catch(e){if(!known(e))throw e;await disposition(tx,run.Id,[sellerId],'BLOCKED','APPROVED_PRICE_SOURCE_REQUIRED');continue;}
   }
   const brand=rp?policy.reportConfig(config,sellerId,v.profile.profileKey):null;
   if(rp&&(!brand||(rp.distributionRequired&&!brand.destinationId))){await disposition(tx,run.Id,[sellerId],'BLOCKED','REPORT_SETTINGS_REQUIRED');continue;}
   if(!eligible.length||eligible[0].pair.assigneeId===pair.assigneeId&&eligible[0].pair.reviewerId===pair.reviewerId){
    eligible.push({sellerId,pair,brand,attempts});if(eligible.length>=limit)break;
   }
  }
  if(!eligible.length){await finishIfDone(tx,run.Id);return {processed:true};}
  const sellers=eligible.map(x=>x.sellerId).sort(),pair=eligible[0].pair;
  setAttempt({ruleId:row.Id,runId:run.Id,sellers:eligible.map(({sellerId,attempts})=>({sellerId,attempts}))});
  const atUtc=await freeInstant(tx,v.row.TemplateId,pair.assigneeId,now);
  const context=issuePortfolio(tx,{runId:run.Id,assigneeId:pair.assigneeId,reviewerId:pair.reviewerId,sellerIds:sellers,atUtc});
  const extra=v.profile.phase==='R4'?managementDetails(v.definition):v.profile.phase==='R6'?{onlyAffected:true}:v.profile.phase==='R13'?{reportDate:run.LocalDateText,brandConfigs:eligible.map(x=>x.brand)}:{};
  const task=await adapter(v.profile).assign({actorId:user.Id,requestId:context.requestId,expectedRevision:0,versionId:v.row.Id,assigneeId:pair.assigneeId,reviewerId:pair.reviewerId,sellerIds:sellers,dueAtUtc:iso(run.DueAtUtc),...extra},context);
  if(!task?.id||task.status!=='ASSIGNED'||task.replayed)throw conflict('Native workflow did not return a new exact assignment.');
  await disposition(tx,run.Id,sellers,'ASSIGNED',null,{id:task.id,assigneeId:pair.assigneeId,reviewerId:pair.reviewerId});
  await finishIfDone(tx,run.Id);
  return {processed:true,taskId:task.id,sellerCount:sellers.length};
 }
 async function runOnce(){
  let attempted=null;
  try{return await db.transaction(async tx=>{
   attempted=null;
   if(!await ready(tx))return {processed:false};
   await schema(tx);
   const state=await runtime.currentState({transaction:tx,force:true});if(state.mode!=='OPEN')return {processed:false};
   const now=clock();
   const hasResolution=await resolution.ready(tx,sql);
   // Existing pending work is drained in bounded batches before planning more.
   const run=(await tx.request().input('now',sql.DateTime2(3),now).input('epoch',sql.Int,state.epoch).query(`
    SELECT TOP(1) r.*,CONVERT(char(10),r.LocalDate,23) LocalDateText FROM dbo.PemsR18PortfolioRuns r WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.PemsR18PortfolioRules p WITH(UPDLOCK,HOLDLOCK) ON p.Id=r.RuleId AND p.State='ACTIVE' AND p.RuntimeEpoch=@epoch
    WHERE r.State='RUNNING' AND EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioWork x WHERE x.RunId=r.Id AND x.State='PENDING' AND ${resolution.retryDue('x',hasResolution)})
    ORDER BY r.AtUtc,r.Id;`)).recordset[0];
   if(run){const row=await readRule(tx,run.RuleId);return workOnce(tx,row,run,state,now,a=>{attempted=a;});}
   const row=(await tx.request().input('now',sql.DateTime2(3),now).input('epoch',sql.Int,state.epoch).query(`
    SELECT TOP(1) p.*,CONVERT(char(10),p.NextLocalDate,23) NextDate FROM dbo.PemsR18PortfolioRules p WITH(UPDLOCK,HOLDLOCK)
    WHERE p.State='ACTIVE' AND p.RuntimeEpoch=@epoch AND p.NextAtUtc<=@now AND (p.Diagnostic IS NULL OR p.LastAttemptUtc<=DATEADD(minute,-10,@now))
     AND NOT EXISTS(SELECT 1 FROM dbo.PemsR18PortfolioRuns r WHERE r.RuleId=p.Id AND r.State='RUNNING')
    ORDER BY p.NextAtUtc,p.Id;`)).recordset[0];
   if(!row)return {processed:false};
   return planOnce(tx,row,state,now);
  });}catch(e){
   if(!attempted||e.code==='TASKS_COMMIT_OUTCOME_UNKNOWN')throw e;
   const normalized=normalizeError(e),a=attempted;
   return db.transaction(async tx=>{
    const row=await readRule(tx,a.ruleId),state=await runtime.currentState({transaction:tx,force:true});
    if(row?.State!=='ACTIVE'||state.mode!=='OPEN'||row.RuntimeEpoch!==state.epoch)return {processed:false};
    const result=await recordFailedAttempts(tx,sql,{...a,terminal:known(normalized),code:diagnostic(normalized),next:new Date(clock().getTime()+60000)});
    await escalations.enqueue(tx,sql,a.runId,result.blocked);
    await finishIfDone(tx,a.runId);
    return {processed:result.count>0,diagnostic:diagnostic(normalized)};
   });
  }
 }
 async function escalateOnce(){
  return db.transaction(async tx=>{
   if(!await ready(tx))return {processed:false};
   await schema(tx);
   const state=await runtime.currentState({transaction:tx,force:true});
   if(state.mode!=='OPEN')return {processed:false};
   return escalations.processOne(tx,sql,async receipt=>{
    const row=await readRule(tx,receipt.ruleId);
    if(!row||row.State!=='ACTIVE'||row.RuntimeEpoch!==state.epoch)return {reason:'RULE_NOT_CURRENT'};
    try{
     const {user,v}=await recheck(tx,row);
     const result=await candidateRoutes(tx,sql,access,user,[receipt.sellerId],v.profile,v.definition,{ruleTask:true,rulePreview:{actors:new Map()}});
     if(result.routes.length!==1)return {reason:result.routes.length?'OWNER_AMBIGUOUS':'NO_AUTHORIZED_SUPERVISOR'};
     return {recipientId:result.routes[0].reviewerId};
    }catch(e){if(!known(e))throw e;return {reason:'APPROVAL_OR_SELLER_ACCESS_CHANGED'};}
   });
  });
 }
 async function failureAction({actorId,planId,runId,sellerId,...input}){
  const cmd=resolution.command(input);
  for(const value of [planId,runId,sellerId])contracts.id(value);
  return db.transaction(async tx=>{
   await gate(tx);await resolution.requireReady(tx,sql);
   const user=await manager(tx,actorId);
   const row=await readRule(tx,planId);const config=checked(row);
   await authorizeHistory(tx,user,row);
   const state=await runtime.assertAllowed('write',{transaction:tx,force:true});
   const q=tx.request().input('plan',sql.VarChar(50),planId).input('run',sql.VarChar(50),runId).input('seller',sql.VarChar(50),sellerId);
   const scope=security.bindScope(q,sql,user,{marketplace:'amazon.in'},'s');
   const work=(await q.query(`
    SELECT x.*,r.State RunState,r.AtUtc,r.DueAtUtc,CONVERT(char(10),r.LocalDate,23) LocalDateText,s.Id,s.Name,s.IsActive,s.Marketplace
    FROM dbo.PemsR18PortfolioWork x WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.PemsR18PortfolioRuns r WITH(UPDLOCK,HOLDLOCK) ON r.Id=x.RunId
    JOIN dbo.Sellers s WITH(HOLDLOCK) ON s.Id=x.SellerId
    ${scope} AND r.RuleId=@plan AND r.Id=@run AND x.SellerId=@seller;`)).recordset[0];
   if(!work)throw missing('Authorized seller failure not found.');
   access.assertPortfolio(user,[{Id:work.Id,Name:work.Name,Marketplace:work.Marketplace,IsActive:work.IsActive}]);
   const payload={sellerId,action:cmd.action,expectedAttempts:cmd.expectedAttempts,reason:cmd.reason,...(cmd.taskId&&{taskId:cmd.taskId})};
   const receipt=await db.receipt(tx,'R18_FAILURE_ACTION',runId,user.Id,cmd,payload);
   if(receipt.replay){
    if(receipt.replay.taskId)access.assertPortfolio(user,await access.taskPortfolio(tx,receipt.replay.taskId));
    return receipt.replay;
   }
   if(row.Revision!==cmd.expectedRevision)throw conflict('Workflow approval changed. Refresh the failure queue.');
   const now=clock(),history=await resolution.actions(tx,sql,runId,sellerId);
   resolution.checkAction(work,cmd,history,now);
   let taskId=null,action=cmd.action;
   if(cmd.action==='LINK_TASK'){
    // This links an existing canonical assignment, not a claim of completion
    // or marketplace recovery. Do not accept a task for another seller/profile.
    const task=(await tx.request().input('id',sql.VarChar(50),cmd.taskId).input('profile',sql.VarChar(50),row.ProfileKey)
     .input('seller',sql.VarChar(50),sellerId).input('at',sql.DateTime2(3),work.AtUtc).query(`
     SELECT t.Id FROM dbo.PemsTaskInstances t WITH(HOLDLOCK)
     JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId
     JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id AND b.SellerId=@seller
     WHERE t.Id=@id AND v.ProfileKey=@profile AND v.ContractSchemaVersion=1
       AND t.ReplacementOccurrenceUtc>=@at AND t.Status<>'CANCELLED';`)).recordset[0];
    if(!task)throw conflict('Select a current canonical task for the same seller and workflow, created for this or a later occurrence.');
    access.assertPortfolio(user,await access.taskPortfolio(tx,task.Id));
    taskId=task.Id;action='LINKED_TASK';
   }else if(cmd.action!=='REVIEWED'){
    await runtime.assertAllowed('admit',{transaction:tx,force:true});
    if(row.State!=='ACTIVE'||row.RuntimeEpoch!==state.epoch||!work.IsActive||!resolution.withinWindow(work,config,now))throw conflict('The original admission window or approval is no longer current. Review or link a new authorized task instead.');
    const current=await recheck(tx,row),{v}=current;
    if(!v.profile.permissions.every(k=>grant(user,k)))throw forbidden();
    const newer=(await tx.request().input('plan',sql.VarChar(50),planId).input('at',sql.DateTime2(3),work.AtUtc)
     .query('SELECT TOP(1) Id FROM dbo.PemsR18PortfolioRuns WITH(UPDLOCK,HOLDLOCK) WHERE RuleId=@plan AND AtUtc>@at;')).recordset[0];
    if(newer)throw conflict('A newer occurrence already exists. Review its seller results instead.');
    if(cmd.action==='RETRY_NOW'){
     if(work.RunState!=='RUNNING')throw conflict('The original occurrence is no longer running.');
    }else{
     if(!['RUNNING','COMPLETE','BLOCKED'].includes(work.RunState))throw conflict('This occurrence cannot admit recovery work.');
     // The same native adapter, pinned template and seller-only context are
     // reused. A terminal receipt never returns to PENDING. The new task and
     // immutable action commit together, even if the HTTP response is lost.
     const routes=await candidateRoutes(tx,sql,access,current.user,[sellerId],v.profile,v.definition,{ruleTask:true,rulePreview:{actors:new Map()}});
     if(routes.routes.length!==1)throw conflict('Resolve the seller owner and direct supervisor before recovery.');
     if(await automation.hasOpenWork(tx,sql,{profileKey:v.profile.profileKey,sellerIds:[sellerId]}))throw conflict('This seller already has open work for the workflow. Link or review the existing task.');
     if(v.profile.profileKey==='OOS_REPLENISHMENT'){
      const open=await openIncidentCatalog(tx,sql,[sellerId],'amazon.in',201);
      if(!open.length||open.length>200)throw conflict('Review current unassigned inventory incidents before recovery.');
     }
     if(v.profile.profileKey==='ASP_RECONCILIATION')await automation.assertAspSource(tx,sql,{versionId:v.row.Id,sellerIds:[sellerId]},now);
     const rp=await reportPolicy(tx,v),brand=rp?policy.reportConfig(config,sellerId,v.profile.profileKey):null;
     if(rp&&(!brand||(rp.distributionRequired&&!brand.destinationId)))throw conflict('Approved seller report settings are unavailable.');
     const pair=routes.routes[0],atUtc=await freeInstant(tx,v.row.TemplateId,pair.assigneeId,now);
     const context=issuePortfolio(tx,{runId,assigneeId:pair.assigneeId,reviewerId:pair.reviewerId,sellerIds:[sellerId],atUtc});
     const extra=v.profile.phase==='R4'?managementDetails(v.definition):v.profile.phase==='R6'?{onlyAffected:true}:v.profile.phase==='R13'?{reportDate:work.LocalDateText,brandConfigs:[brand]}:{};
     const task=await adapter(v.profile).assign({actorId:current.user.Id,requestId:context.requestId,expectedRevision:0,versionId:v.row.Id,assigneeId:pair.assigneeId,reviewerId:pair.reviewerId,sellerIds:[sellerId],dueAtUtc:iso(work.DueAtUtc),...extra},context);
     if(!task?.id||task.status!=='ASSIGNED'||task.replayed)throw conflict('Recovery did not create the exact canonical assignment.');
     taskId=task.id;action='RECOVERED';
    }
   }
   await resolution.append(tx,sql,{runId,sellerId,attempts:work.AttemptCount,actorId:user.Id,requestId:cmd.requestId,action,reason:cmd.reason,taskId});
   await db.audit(tx,{kind:'R18_FAILURE',resourceId:runId,taskId,actorId:user.Id,action:'R18_FAILURE_'+action,details:{planId,sellerId,attempts:work.AttemptCount,reason:cmd.reason}});
   return db.putReceipt(tx,'R18_FAILURE_ACTION',runId,user.Id,cmd,receipt.payloadHash,{planId,runId,sellerId,action,taskId});
  });
 }
 async function failures({actorId,...input}){
  return db.transaction(async tx=>{await gate(tx);const user=await manager(tx,actorId);
   return require('./portfolioScheduleFailures').listFailures(tx,sql,security,user,input);});
 }
 return {preview,create,list,detail,stop,runOnce,failures,escalateOnce,failureAction};
}
module.exports={ready,isPortfolioId,assertNoPortfolioOverlap,makePortfolioSchedules,recordFailedAttempts};
