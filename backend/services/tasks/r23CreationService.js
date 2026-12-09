'use strict';
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const {makePersistence,invalid,conflict,forbidden,pagination,boundedText}=require('./corePersistence');
const {makeAccess,assertCapability,grant}=require('./currentAccess');
const {makeTemplates}=require('./coreTemplates');
const {makeControl}=require('../taskRuntimeControl');
const {profiles}=require('./r14OperationsPolicy');
const {sellerIds,candidateRoutes}=require('./assignmentRouting');
const {issueManual,assertAdmissionContext}=require('./r18AdmissionContext');
const {calendarDefinition,calendarHash}=require('./r4CalendarPlanner');
const guided=require('./guidedActivityPolicy');
const routingPolicy=require('./r25RoutingPolicy');
const r25Scope=require('./r25Scope');
const {PROFILES: ruleProfiles}=require('./ruleTaskScope');
const engines={R4:['managementR4','makeManagementR4'],R5:['r5BuyBoxService','makeBuyBoxR5'],R6:['r6OosService','makeOosR6'],R7:['r7AspService','makeAspR7'],R8:['r8CasesCommunicationsService','makeR8'],R9:['r9DfService','makeDfR9'],R10:['r10PoService','makePoR10'],R11:['r11ListingService','makeListingR11'],R12:['r12PerformanceService','makePerformanceR12'],R13:['r13ReportService','makeReportR13']};
const uid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const own=(v,keys,label)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw invalid('Invalid '+label+' fields.');return v;};
function extrasFor(profile,raw={}){
 const keys=profile.phase==='R4'?['category','objective','successCriteria','deliverableKind','deliverableLabel','minimumEvidence']:profile.phase==='R13'?['reportDate','brandConfigs']:[];
 own(raw,keys,'workflow details');
 return raw;
}
function customDefinition(raw,{managerId,assigneeId,reviewerId,calendar,teamId=null}){
 own(raw,['name','description','priority','criteria','activities','calendarId','workingMinutes','minimumEvidence','deliverableKind','deliverableLabel'],'custom task');
 const minutes=raw.workingMinutes,minimum=raw.minimumEvidence;
 if(!Number.isInteger(minutes)||minutes<1||minutes>525600||!Number.isInteger(minimum)||minimum<0||minimum>5)throw invalid('Enter a valid time limit and number of proof files (0 to 5).');
 if(!['TEXT','DECIMAL','BOOLEAN','DATE'].includes(raw.deliverableKind))throw invalid('Choose a final deliverable type.');
 const objective=boundedText(raw.description,'task instructions',{min:8,max:1500});
 const criteria=boundedText(raw.criteria,'completion requirements',{min:8,max:3000});
 const label=boundedText(raw.deliverableLabel,'final result label',{min:5,max:180});
 if(!Array.isArray(raw.activities)||raw.activities.length<1||raw.activities.length>50)throw invalid('Add 1 to 50 activities.');
 const activities=raw.activities.map((a,i)=>{
  own(a,['title','instructions','outputKind','required'],'custom activity');
  if(!guided.KINDS.includes(a.outputKind)||typeof a.required!=='boolean')throw invalid('Choose an answer type and whether each activity is required.');
  return {key:'STEP_'+(i+1),title:a.title,instructions:a.instructions,outputKind:a.outputKind,required:a.required,dependsOn:[]};
 });
 const d=contracts.definition({schemaVersion:1,profileKey:'MANAGEMENT_REQUEST',oneOff:true,activityExecution:guided.MODE,
  name:raw.name,description:objective,priority:raw.priority,source:null,activities,policy:{
   assignment:{strategy:teamId?'MANAGER_ASSIGNMENT':'SELLER_OWNER',assigneeIds:null,ownerId:managerId},
   schedule:{frequency:'MANUAL',timeZone:calendar.timeZone,calendarId:calendar.id},
   deadlines:{workingMinutes:minutes},sources:{mode:'MANUAL',allowedSourceKeys:['MANUAL'],minimumCoveragePct:0},
   evidence:{requiredKinds:minimum?['FILE']:[],minimumCount:minimum},
   completion:{mode:'DELIVERABLES',requiredOutputKeys:activities.filter(a=>a.required).map(a=>a.key),criteria},
   review:{mode:'HUMAN',routing:'SUPERVISOR'},escalation:{ownerId:managerId,afterMinutes:minutes}
  }}).value;
 return {definition:d,extras:{category:'GENERAL',objective,successCriteria:criteria,deliverableKind:raw.deliverableKind,deliverableLabel:label,minimumEvidence:minimum}};
}
function makeCreation(deps){
 const {sql,getPool,security,resolveAccessProfile,explicitSeller,generateId=uid,env=process.env,control}=deps;
 const db=makePersistence({sql,getPool,generateId}),access=makeAccess({sql,security,resolveAccessProfile,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 const templates=makeTemplates({sql,generateId,access,db});
 const adapters=new Map();
 function profileFor(key){
  const p=profiles.find(x=>x.profileKey===key);
  if(!p||env[p.flag]!=='true')throw conflict('This task workflow is not enabled.');
  return p;
 }
 function engine(p){
  if(!adapters.has(p.phase)){const [module,factory]=engines[p.phase];adapters.set(p.phase,require('./'+module)[factory](deps));}
  return adapters.get(p.phase);
 }
 async function manager(tx,actorId){
  const u=await access.administrator(tx,actorId);assertCapability(u,'tasks_view');
  await db.schemaReady(tx);return u;
 }
 function checked(row){
  let d;try{d=contracts.definition(JSON.parse(row.DefinitionJson));}catch{throw conflict('The saved template is unavailable.');}
  if(d.hash!==row.DefinitionHash||d.value.profileKey!==row.ProfileKey||d.value.oneOff===true||
     !contracts.readiness(d.value).policyComplete||d.value.policy.schedule?.frequency!=='MANUAL'||
     !routingPolicy.valid(d.value.policy))throw conflict('Choose a published reusable execution version.');
  return d.value;
 }
 async function version(tx,versionId){
  const row=(await tx.request().input('version',sql.VarChar(50),contracts.id(versionId)).query(
   "SELECT v.Id,v.TemplateId,v.ProfileKey,v.DefinitionJson,v.DefinitionHash FROM dbo.PemsTaskTemplateVersions v WITH(HOLDLOCK) "+
   "JOIN dbo.PemsTaskTemplates t WITH(HOLDLOCK) ON t.Id=v.TemplateId JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id AND p.ProfileKey=v.ProfileKey "+
   "WHERE v.Id=@version AND v.Status='PUBLISHED' AND v.ContractSchemaVersion=1 AND t.IsActive=0 AND t.AutoAssign=0 AND t.RetiredAt IS NULL;")).recordset[0];
  if(!row||row.Id!==versionId)throw conflict('The published task template is no longer available.');
  const definition=checked(row),profile=profileFor(row.ProfileKey);
  // Performance work can request additional sources beyond its registry permissions.
  // The pinned specialist policy must be checked before offering assignment choices.
  if(profile.phase==='R12'){
   const saved=(await tx.request().input('version',sql.VarChar(50),row.Id).query('SELECT ConfigJson,ConfigHash FROM dbo.PemsR12PerformancePolicies WITH(HOLDLOCK) WHERE VersionId=@version;')).recordset[0];
   const policy=require('./r12PerformancePolicy');let cfg;
   try{cfg=policy.policy(JSON.parse(saved.ConfigJson));}catch{throw conflict('Saved monitoring policy unavailable.');}
   if(policy.hash(cfg)!==saved.ConfigHash)throw conflict('Saved monitoring policy changed.');
   const permissions=[...new Set([...profile.permissions,...(cfg.includeAds?['adsreport_view']:[]),...(cfg.includeTargets?['targets_view']:[])])];
   return {row,definition,profile:{...profile,permissions}};
  }
  return {row,definition,profile};
 }
 async function listInTransaction(tx, { actorId, page = 1, limit = 25, search = '', ids = null, profileKeys = null, baselineVersionId = undefined, scope = undefined }, forRules = false) {
  const { skip } = pagination(page, limit);
  if (typeof search !== 'string' || search.length > 100) throw invalid('Invalid template search.');
  const user = await manager(tx, actorId);
  if(scope!==undefined&&scope!=='ALL_ASSIGNED')throw invalid('Unsupported workflow template scope.');
  if(scope==='ALL_ASSIGNED'){assertCapability(user,'rules_view');assertCapability(user,'rules_manage');}
  const keys = profiles.filter(profile =>
    env[profile.flag] === 'true' && profile.permissions.every(key => grant(user, key))
    && (!forRules || (ruleProfiles.includes(profile.profileKey) && (profileKeys===null || profileKeys.includes(profile.profileKey))))).map(profile => profile.profileKey);
  const request = tx.request()
    .input('profiles', sql.NVarChar(sql.MAX), JSON.stringify(keys))
    .input('search', sql.NVarChar(100), search.trim())
    .input('skip', sql.Int, skip).input('take', sql.Int, limit);

  let from = `FROM dbo.PemsTaskTemplateVersions v
    JOIN dbo.PemsTaskTemplates t ON t.Id = v.TemplateId
    JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId = t.Id AND p.ProfileKey = v.ProfileKey
    WHERE v.Status = 'PUBLISHED' AND v.ContractSchemaVersion = 1
      AND t.IsActive = 0 AND t.AutoAssign = 0 AND t.RetiredAt IS NULL
      AND ISNULL(JSON_VALUE(v.DefinitionJson, '$.oneOff'), 'false') <> 'true'
      AND JSON_VALUE(v.DefinitionJson, '$.policy.schedule.frequency') = 'MANUAL'
      AND ((JSON_VALUE(v.DefinitionJson, '$.policy.assignment.strategy') = 'EXPLICIT'
        AND JSON_VALUE(v.DefinitionJson, '$.policy.review.reviewerId') IS NOT NULL)
        OR JSON_VALUE(v.DefinitionJson, '$.policy.review.routing') = 'SUPERVISOR')
      AND v.ProfileKey IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@profiles))
      AND (@search = '' OR CHARINDEX(@search, t.Name) > 0 OR CHARINDEX(@search, JSON_VALUE(v.DefinitionJson, '$.name')) > 0)`;
  if(scope==='ALL_ASSIGNED')from += " AND JSON_VALUE(v.DefinitionJson,'$.policy.assignment.strategy')='SELLER_OWNER' AND JSON_VALUE(v.DefinitionJson,'$.policy.review.routing')='SUPERVISOR' AND EXISTS(SELECT 1 FROM dbo.PemsTaskBusinessCalendars c WHERE c.Id=JSON_VALUE(v.DefinitionJson,'$.policy.schedule.calendarId') COLLATE Latin1_General_100_BIN2 AND JSON_VALUE(c.DefinitionJson,'$.timeZone')=JSON_VALUE(v.DefinitionJson,'$.policy.schedule.timeZone') COLLATE Latin1_General_100_BIN2)";
  if (forRules) {
    request.input('ids', sql.NVarChar(sql.MAX), ids === null ? null : JSON.stringify(ids));
    if(baselineVersionId!==undefined) {
      request.input('ruleBaseline',sql.VarChar(50),baselineVersionId);
      from += " AND (v.ProfileKey<>'ASP_RECONCILIATION' OR v.Id=@ruleBaseline)";
    }
    if(keys.includes('OOS_REPLENISHMENT'))from += " AND (v.ProfileKey<>'OOS_REPLENISHMENT' OR EXISTS(SELECT 1 FROM dbo.PemsR6OosPolicies o WHERE o.VersionId=v.Id AND JSON_VALUE(o.ConfigJson,'$.marketplace')='amazon.in'))";
    if(keys.includes('ASP_RECONCILIATION'))from += " AND (v.ProfileKey<>'ASP_RECONCILIATION' OR EXISTS(SELECT 1 FROM dbo.PemsR7AspPolicies a WHERE a.VersionId=v.Id))";
    if(keys.some(key=>['LISTING_MANUAL','LISTING_BULK'].includes(key)))from += " AND (v.ProfileKey NOT IN('LISTING_MANUAL','LISTING_BULK') OR EXISTS(SELECT 1 FROM dbo.PemsR11ListingPolicies l WHERE l.VersionId=v.Id))";
    // Rule admission requires seller routing, a calendar in the template's zone, and R4 form limits.
    // Apply these conditions before counting and paging the general creation catalog.
    from += ` AND JSON_VALUE(v.DefinitionJson, '$.policy.assignment.strategy') IN ('SELLER_OWNER', 'EXPLICIT')
      AND EXISTS (
        SELECT 1 FROM dbo.PemsTaskBusinessCalendars c
        WHERE c.Id = JSON_VALUE(v.DefinitionJson, '$.policy.schedule.calendarId') COLLATE Latin1_General_100_BIN2
          AND JSON_VALUE(c.DefinitionJson, '$.timeZone') = JSON_VALUE(v.DefinitionJson, '$.policy.schedule.timeZone') COLLATE Latin1_General_100_BIN2
      )
      AND (v.ProfileKey <> 'MANAGEMENT_REQUEST' OR (
        TRY_CONVERT(int, JSON_VALUE(v.DefinitionJson, '$.policy.evidence.minimumCount')) BETWEEN 0 AND 5
        AND ISNULL(DATALENGTH(JSON_VALUE(v.DefinitionJson, '$.description')), 0) <= 3000
        AND NULLIF(LTRIM(RTRIM(JSON_VALUE(v.DefinitionJson, '$.policy.completion.criteria'))), '') IS NOT NULL
      ))
      AND (@ids IS NULL OR v.Id IN (
        SELECT id COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@ids) WITH (id varchar(50) '$')
      ))`;
  }
  const result = await request.query(`SELECT COUNT_BIG(*) AS total ${from};
    SELECT v.Id, v.TemplateId, v.ProfileKey, v.DefinitionJson, v.DefinitionHash, v.VersionNumber ${from}
    ORDER BY t.Name, v.VersionNumber DESC, v.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
  const templates = result.recordsets[1].map(row => {
    const definition = checked(row);
    const option = { id: row.Id, name: definition.name, profileKey: row.ProfileKey, version: row.VersionNumber };
    if (forRules) return option;
    return { ...option, templateId: row.TemplateId, priority: definition.priority, description: definition.description,
      criteria: definition.policy.completion?.criteria, minimumEvidence: definition.policy.evidence?.minimumCount || 0,
      activities: definition.activities.length, scope: routingPolicy.internal(definition.policy) ? 'TEAM' : 'SELLER',
      dynamicRouting: routingPolicy.dynamic(definition.policy) };
  });
  return { templates, pagination: { page, limit, total: Number(result.recordsets[0][0].total) } };
 }
 function list(params) {
  return db.transaction(tx => listInTransaction(tx, params));
 }
 function listRuleTemplates(tx, params) {
  return listInTransaction(tx, params, true);
 }
 async function routing({actorId,sellerIds:ids,versionId=null,teamId=null}){
  if(teamId){contracts.id(teamId);if(ids&&ids.length)throw invalid('Choose a team or sellers, not both.');ids=[];}else ids=sellerIds(typeof ids==='string'?ids.split(','):ids);
  return db.transaction(async tx=>{
   const u=await manager(tx,actorId),v=versionId?await version(tx,versionId):null,p=v?.profile||profileFor('MANAGEMENT_REQUEST');
   if(teamId){if(p.phase!=='R4')throw invalid('Only general tasks use an internal team.');return r25Scope.teamCandidates(tx,sql,access,u,teamId,v?.definition,{diagnose:true});}
   return candidateRoutes(tx,sql,access,u,ids,p,v?.definition,{diagnose:true});
  });
 }
 async function getCalendar(tx,calendarId){
  const r=(await tx.request().input('id',sql.VarChar(50),contracts.id(calendarId)).query(
   "SELECT Id,DefinitionJson,DefinitionHash FROM dbo.PemsTaskBusinessCalendars WITH(HOLDLOCK) WHERE Id=@id;")).recordset[0];
  if(!r||r.Id!==calendarId)throw conflict('Choose an available business calendar.');
  const d=calendarDefinition(JSON.parse(r.DefinitionJson));
  if(calendarHash(d)!==r.DefinitionHash)throw conflict('Business calendar integrity check failed.');
  return {id:r.Id,timeZone:d.timeZone,definition:d};
 }
 async function create({actorId,requestId,expectedRevision,mode,versionId=null,sellerIds:ids,teamId=null,assigneeId,reviewerId,dueAtUtc,custom=null,extras={}}){
  let creationStage='VALIDATE_REQUEST',creationProfile=null;
  try{
  assertAdmissionContext(null,requestId);
  const command=contracts.command({requestId,expectedRevision});if(expectedRevision!==0)throw invalid('New tasks start at revision zero.');
  if(!['TEMPLATE','CUSTOM'].includes(mode)||mode==='TEMPLATE'&&(!versionId||custom!==null)||mode==='CUSTOM'&&(versionId!==null||!custom))throw invalid('Choose template or custom task creation.');
  if(teamId){contracts.id(teamId);if(!Array.isArray(ids)||ids.length)throw invalid('Internal tasks require a team without sellers.');}else ids=sellerIds(ids);assigneeId=contracts.id(assigneeId);reviewerId=contracts.id(reviewerId);dueAtUtc=contracts.utc(dueAtUtc);
  creationStage='CHECK_RUNTIME';
  return await db.transaction(async tx=>{
   creationStage='CHECK_RUNTIME';creationProfile=null;
   const u=await manager(tx,actorId);await runtime.assertAllowed('admit',{transaction:tx,force:true});
   creationStage='CHECK_TEMPLATE';
   const v=mode==='TEMPLATE'?await version(tx,versionId):null,p=v?.profile||profileFor('MANAGEMENT_REQUEST');
   creationProfile=p.profileKey;
   creationStage='CHECK_ASSIGNMENT';
   if(teamId&&p.phase!=='R4')throw invalid('Only general tasks use an internal team.');
   const routes=teamId?await r25Scope.teamCandidates(tx,sql,access,u,teamId,v?.definition):await candidateRoutes(tx,sql,access,u,ids,p,v?.definition);
   if(!routes.routes.some(r=>r.assigneeId===assigneeId&&r.reviewerId===reviewerId))throw forbidden();
   creationStage='CHECK_WORKFLOW_DETAILS';
   if(mode==='CUSTOM')own(extras,[],'custom workflow details');else extrasFor(p,extras);
   const payload={mode,versionId,sellerIds:ids,...(teamId?{teamId}:{}),assigneeId,reviewerId,dueAtUtc,custom,extras};
   creationStage='CHECK_REQUEST_RECEIPT';
   const receipt=await db.receipt(tx,'R23_CREATE',u.Id,u.Id,command,payload);
   if(receipt.replay)return receipt.replay;
   creationStage='CHECK_DUE_DATE';
   if(Date.parse(dueAtUtc)<=Date.now())throw invalid('Choose a future due date and time.');
   const context=issueManual(tx,requestId,mode==='CUSTOM'?'CUSTOM':'MANUAL');
   if(mode==='CUSTOM'){
    creationStage='PREPARE_CUSTOM_TEMPLATE';
    if(env.TASKS_TEMPLATE_STUDIO_ENABLED==='false')throw conflict('Task authoring is disabled.');
    if(env.TASKS_R4_CALENDAR_ENABLED!=='true')throw conflict('Business calendar access is disabled.');
    const calendar=await getCalendar(tx,custom.calendarId);
    const prepared=customDefinition(custom,{managerId:u.Id,assigneeId,reviewerId,calendar,teamId});
    const draft=await templates.createDraftInTransaction(tx,u,{definition:prepared.definition});
    await engine(p).publish({actorId:u.Id,templateId:draft.templateId,versionId:draft.id,requestId,expectedRevision:0},context);
    versionId=draft.id;extras=prepared.extras;
   }
   creationStage='ADMIT_WORKFLOW';
   const created=await engine(p).assign({actorId:u.Id,versionId,requestId,expectedRevision:0,assigneeId,reviewerId,sellerIds:ids,...(teamId?{teamId}:{}),dueAtUtc,...extras},context);
   if(!created?.id||created.status!=='ASSIGNED')throw conflict('Assignment did not create an executable task.');
   creationStage='RECORD_CREATION';
   const result={id:created.id,versionId,profileKey:p.profileKey,assigneeId,reviewerId,status:created.status,revision:created.revision};
   await db.audit(tx,{kind:'R23_CREATE',resourceId:created.id,taskId:created.id,actorId:u.Id,action:'MANUAL_TASK_CREATED',details:{mode,versionId,assigneeId,reviewerId,sellerIds:ids,...(teamId?{teamId}:{})}});
   return db.putReceipt(tx,'R23_CREATE',u.Id,u.Id,command,receipt.payloadHash,result);
  });
  }catch(err){
   if(err instanceof Error){err.creationStage=creationStage;err.creationProfile=creationProfile;}
   throw err;
  }
 }
 const ruleAdmission=require('./ruleAdmission').makeRuleAdmission({sql,manager,version,getCalendar,runtime,engine,
  routes:(tx,user,ids,profile,definition,options)=>candidateRoutes(tx,sql,access,user,ids,profile,definition,options)});
 return {list, routing, create, ruleAdmission, listRuleTemplates};
}
let live;
function service(){if(!live){const db=require('../../database/db');live=makeCreation({...db,security:require('../sellerSecurity'),resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
module.exports={makeCreation,customDefinition,extrasFor,list:a=>service().list(a),routing:a=>service().routing(a),create:a=>service().create(a)};
