'use strict';
const {createHash,randomUUID}=require('node:crypto');
const legacy=require('../legacyTaskAdmission');
const {makeControl}=require('../taskRuntimeControl');
const {makeAccess,assertCapability,grant}=require('./currentAccess');
const {makePersistence,invalid,conflict,forbidden}=require('./corePersistence');
const contracts=require('./canonicalContracts');
const {profiles}=require('./r14OperationsPolicy');
const {CHILDREN,standalone,canonical}=require('../../migrations/137_tasks_r15_legacy_admission');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const terminal="('APPROVED','CANCELLED','COMPLETED','RETIRED')";
const refFields=['revision','ciRun','backupRestore','rollbackRehearsal','operationsApproval','scopeReconciliation','sourceAcceptance','buyBoxLiveProof','schedulerDrain','historyAcceptance'];
const moves={COMPATIBLE:['PAUSED'],PAUSED:['COMPATIBLE','ARCHIVED'],ARCHIVED:['PAUSED']};
function transitionInput(x){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['mode','epoch','manifestHash','actor','reason','evidence'].includes(k)))throw invalid('Invalid cutover request.');
 if(!legacy.MODES.includes(x.mode)||!Number.isSafeInteger(x.epoch)||x.epoch<0||!/^[a-f0-9]{64}$/.test(x.manifestHash||''))throw invalid('Exact inspected epoch and manifest hash required.');
 if(typeof x.actor!=='string'||!x.actor.trim()||x.actor.length>200||typeof x.reason!=='string'||x.reason.trim().length<5||x.reason.length>1000)throw invalid('Operator and reason required.');
 const e=x.evidence;
 if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!refFields.includes(k)))throw invalid('Use reviewed release evidence references.');
 const required=x.mode==='ARCHIVED'?refFields:x.mode==='PAUSED'?['revision','ciRun','backupRestore','rollbackRehearsal','operationsApproval','scopeReconciliation']:['revision','rollbackRehearsal','operationsApproval','scopeReconciliation'];
 for(const k of required){if(typeof e[k]!=='string'||e[k].trim().length<5||e[k].length>1000)throw invalid('Missing reviewed reference: '+k);}
 if(!/^[a-f0-9]{40}$/i.test(e.revision))throw invalid('Exact deployed commit SHA required.');
 for(const k of Object.keys(e))if(typeof e[k]!=='string'||!e[k].trim()||e[k].length>1000)throw invalid('Invalid evidence reference: '+k);
 return {...x,actor:x.actor.trim(),reason:x.reason.trim(),evidence:Object.fromEntries(Object.keys(e).sort().map(k=>[k,e[k].trim()]))};
}
function assess(current,manifest,request,env=process.env){
 if(!moves[current.mode]?.includes(request.mode)||request.epoch!==current.epoch)throw conflict('Invalid transition or stale control epoch.');
 if(request.manifestHash!==hash(manifest))throw conflict('Reconciliation changed; inspect the current manifest again.');
 if(current.mode==='COMPATIBLE'&&request.mode==='PAUSED'&&!manifest.guardsReady)throw conflict('All legacy retention guards must be installed before pausing admission.');
 if(request.mode==='ARCHIVED'){
  if(manifest.openLegacy!==0)throw conflict('Unresolved legacy work blocks archive. Resolve or explicitly reconcile each record first.');
  if(manifest.runtime.mode!=='OPEN')throw conflict('Canonical runtime must remain OPEN.');
  if(!manifest.guardsReady||!manifest.allProfilesPresent)throw conflict('All canonical and legacy guard prerequisites must be present.');
  if(env.TASKS_R14_OPERATIONS_ENABLED!=='true'||profiles.some(p=>env[p.flag]!=='true'))throw conflict('All approved specialist workflows and the operational console must be enabled for final archival.');
 }
 return true;
}
async function tableMap(tx){
 const result=await tx.request().query("SELECT t.name TableName,c.name ColumnName FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id WHERE s.name='dbo'");
 const tables=new Map();for(const r of result.recordset){if(!tables.has(r.TableName))tables.set(r.TableName,new Set());tables.get(r.TableName).add(r.ColumnName);}return tables;
}
const fixedName=n=>'['+n+']';
async function population(tx,table,where,columns){
 // The digest covers exact ordered identities and selected state columns.
 // No row text, customer records or evidence contents leave the database.
 const select=columns.map(k=>'a.'+fixedName(k)+' AS '+fixedName(k)).join(',');
 const sql="SELECT COUNT_BIG(*) total,"+(columns.includes('Status')?"COUNT_BIG(CASE WHEN a.Status IS NULL OR UPPER(a.Status) NOT IN"+terminal+" THEN 1 END) unresolved,":"CAST(0 AS bigint) unresolved,")+"CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(nvarchar(max),(SELECT "+select+" FROM dbo."+fixedName(table)+" a WHERE "+where+" ORDER BY CONVERT(nvarchar(200),a.Id) COLLATE Latin1_General_100_BIN2 FOR JSON PATH,INCLUDE_NULL_VALUES))),2) digest FROM dbo."+fixedName(table)+" a WHERE "+where;
 const r=(await tx.request().query(sql)).recordset[0];const digest=String(r.digest).toLowerCase();if(!/^[a-f0-9]{64}$/.test(digest))throw conflict('Identity digest unavailable for '+table);return {total:Number(r.total),unresolved:Number(r.unresolved),digest};
}
function makeCutover({sql,getPool,resolveAccessProfile,security,explicitSeller,env=process.env}){
 const db=makePersistence({sql,getPool,generateId:()=>randomUUID().replace(/-/g,'').slice(0,24)});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=makeControl({sql,getPool,isEnabled:()=>true});
 async function manifest(tx){
  const control=await legacy.current(tx,{required:true}),shared=await runtime.currentState({transaction:tx,force:true}),tables=await tableMap(tx);
  const links=['GoalId','ObjectiveId','KeyResultId'].filter(k=>tables.get('Actions')?.has(k));
  const groups={legacyPems:await population(tx,'PemsTaskInstances','NOT '+canonical('a'),['Id','Status','ReplacementVersionId']),canonicalPems:await population(tx,'PemsTaskInstances',canonical('a'),['Id','Status','ReplacementVersionId'])};
  for(const table of ['Tasks','Actions'])if(tables.has(table))groups[table]=await population(tx,table,table==='Actions'?standalone('a',links):'1=1',['Id','Status']);
  if(tables.has('Actions'))groups.objectiveActions=await population(tx,'Actions','NOT ('+standalone('a',links)+')',['Id','Status']);
  for(const table of [...new Set(['PemsTaskTemplates','PemsTaskTemplateVersions',...CHILDREN,'PemsReplacementEvidenceBlobs','PemsTaskCoreAudit','PemsTaskHandoffEvents',...Array.from(tables.keys()).filter(k=>/^PemsR(?:[4-9]|1[0-3])[A-Za-z]+$/.test(k)).sort()])]){
   if(tables.get(table)?.has('Id')&&!Object.hasOwn(groups,table))groups[table]=await population(tx,table,'1=1',['Id',...(tables.get(table).has('TaskInstanceId')?['TaskInstanceId']:[])]);
  }
  const guards=['TR_R15LegacyControl','TR_R15LegacyPemsAdmission','TR_R15ArchivedLegacyTemplates','TR_R15ArchivedLegacyVersions','TR_R15Immutable_TasksLegacyAdmissionAudit','TR_R15Immutable_TasksR15ReleaseEvidence',...CHILDREN.filter(t=>tables.get(t)?.has('TaskInstanceId')).map(t=>'TR_R15Archived_'+t),...(tables.has('PemsRecurrenceLog')?['TR_R15LegacyRecurrence']:[]),...(tables.has('Tasks')?['TR_R15LegacyTasksAdmission','TR_R15RetainLegacyTasks']:[]),...(tables.has('Actions')?['TR_R15LegacyActionsAdmission','TR_R15RetainLegacyActions']:[])];
  const g=(await tx.request().input('names',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query("SELECT COUNT(*) n FROM sys.triggers WHERE is_disabled=0 AND name IN(SELECT value FROM OPENJSON(@names))")).recordset[0];
  const stored=(await tx.request().query("SELECT ProfileKey FROM dbo.PemsTaskProfiles ORDER BY ProfileKey")).recordset.map(r=>r.ProfileKey);
  return {control,runtime:shared,groups,openLegacy:groups.legacyPems.unresolved+(groups.Tasks?.unresolved||0)+(groups.Actions?.unresolved||0),guardsReady:Number(g.n)===guards.length,allProfilesPresent:stored.length===14&&profiles.every(p=>stored.includes(p.profileKey))};
 }
 async function inspect(){return db.transaction(async tx=>{const m=await manifest(tx);return {manifest:m,manifestHash:hash(m),certification:'OPERATOR_EVIDENCE_REQUIRED'};});}
 async function transition(raw){
  const x=transitionInput(raw);
  return db.transaction(async tx=>{
   // Serialize cutover decisions; all guard readers share this singleton.
   await tx.request().query('SELECT Id FROM dbo.TasksLegacyAdmission WITH(UPDLOCK,HOLDLOCK) WHERE Id=1');
   const m=await manifest(tx);assess(m.control,m,x,env);
   const r=tx.request().input('epoch',sql.Int,x.epoch+1).input('from',sql.VarChar(12),m.control.mode).input('to',sql.VarChar(12),x.mode).input('actor',sql.NVarChar(200),x.actor)
    .input('reason',sql.NVarChar(1000),x.reason).input('manifestHash',sql.Char(64),x.manifestHash).input('manifest',sql.NVarChar(sql.MAX),JSON.stringify(m)).input('evidence',sql.NVarChar(sql.MAX),JSON.stringify(x.evidence));
   await r.query("INSERT dbo.TasksR15ReleaseEvidence(Epoch,FromMode,ToMode,Actor,ManifestHash,ManifestJson,EvidenceJson) VALUES(@epoch,@from,@to,@actor,@manifestHash,@manifest,@evidence);UPDATE dbo.TasksLegacyAdmission SET Mode=@to,Epoch=@epoch,Actor=@actor,Reason=@reason,ChangedAtUtc=SYSUTCDATETIME() WHERE Id=1 AND Epoch=@epoch-1;IF @@ROWCOUNT<>1 THROW 53702,'Stale cutover revision.',1;");
   return {mode:x.mode,epoch:x.epoch+1,manifestHash:x.manifestHash,externalCertification:'OPERATOR_ATTESTED_NOT_INDEPENDENTLY_VERIFIED'};
  });
 }
 async function status({actorId}){
  return db.transaction(async tx=>{const user=await access.actor(tx,actorId);assertCapability(user,'tasks_view');return legacy.current(tx);});
 }
 async function archive({actorId,page=1,limit=25,search='',taskId=null}){
  if(!Number.isInteger(page)||page<1||page>100000||!Number.isInteger(limit)||limit<1||limit>100||typeof search!=='string'||search.length>120)throw invalid('Invalid archive filters.');
  if(taskId!==null){contracts.id(taskId);if(page!==1||search)throw invalid('Use an exact task ID without list filters.');}
  return db.transaction(async tx=>{
   const user=await access.actor(tx,actorId);assertCapability(user,'tasks_view');
   const state=await legacy.current(tx,{required:true});
   const req=tx.request().input('actor',sql.VarChar(50),user.Id).input('global',sql.Bit,security.globalUser(user)&&grant(user,'tasks_manage')).input('search',sql.NVarChar(120),search.trim()).input('exact',sql.VarChar(50),taskId).input('skip',sql.Int,(page-1)*limit).input('take',sql.Int,limit);
   const where=security.bindScope(req,sql,user,{},'s');
   const scope="SELECT s.Id,"+security.marketplaceSql('s')+" Marketplace INTO #R15Allowed FROM dbo.Sellers s"+where+";"+
    "SELECT t.Id,t.Title,t.Status,t.AssignedTo,t.ReviewerId,t.DueDate,t.ReplacementVersionId INTO #R15History FROM dbo.PemsTaskInstances t WHERE NOT "+canonical('t')+" AND (@global=1 OR t.AssignedTo=@actor OR (t.ReviewerId=@actor AND t.AssignedTo<>@actor AND "+(grant(user,'tasks_approve')?'1=1':'1=0')+")) "+
    "AND (t.SellerId IS NULL OR EXISTS(SELECT 1 FROM #R15Allowed a WHERE a.Id=t.SellerId)) "+
    "AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b LEFT JOIN #R15Allowed a ON a.Id=b.SellerId WHERE b.TaskInstanceId=t.Id AND (a.Id IS NULL OR (b.MarketplaceSnapshot IS NOT NULL AND (a.Marketplace IS NULL OR b.MarketplaceSnapshot<>a.Marketplace)))) "+
    "AND (t.SellerId IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=t.Id) OR (@global=1 AND "+(security.marketScope(user)===null?'1=1':'1=0')+")) "+
    "AND (@exact IS NULL OR t.Id=@exact) AND (@search='' OR CHARINDEX(@search,COALESCE(t.Title,''))>0 OR CHARINDEX(@search,t.Id)>0);";
   const result=await req.query(scope+
    "SELECT COUNT_BIG(*) total FROM #R15History;SELECT h.Id id,h.Title title,h.Status status,h.AssignedTo assignedTo,h.ReviewerId reviewerId,h.DueDate dueAtUtc,CASE WHEN h.ReplacementVersionId IS NULL THEN 'EXISTING' ELSE 'FOUNDATION' END generation,(SELECT COUNT_BIG(*) FROM dbo.PemsEvidence e WHERE e.TaskInstanceId=h.Id) evidenceCount,(SELECT COUNT_BIG(*) FROM dbo.PemsTaskReviews r WHERE r.TaskInstanceId=h.Id) reviewCount FROM #R15History h ORDER BY h.DueDate DESC,h.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;"+
    "SELECT TOP(501) e.Id id,e.FileName fileName,e.MimeType mimeType,e.FileSize fileSize FROM dbo.PemsEvidence e JOIN #R15History h ON h.Id=e.TaskInstanceId WHERE @exact IS NOT NULL ORDER BY e.Id;"+
    "SELECT TOP(501) r.Id id,r.ReviewerId reviewerId,r.Decision decision,r.CreatedAt createdAt FROM dbo.PemsTaskReviews r JOIN #R15History h ON h.Id=r.TaskInstanceId WHERE @exact IS NOT NULL ORDER BY r.CreatedAt,r.Id;DROP TABLE #R15History;DROP TABLE #R15Allowed;");
   if(taskId&&Number(result.recordsets[0][0].total)!==1)throw forbidden();
   if(result.recordsets[2].length>500||result.recordsets[3].length>500)throw conflict('Historical record exceeds the bounded detail view; use an authorized historical export procedure.');
   return {state,rows:result.recordsets[1],pagination:{page,limit,total:Number(result.recordsets[0][0].total)},evidence:result.recordsets[2],reviews:result.recordsets[3],readOnly:true};
  });
 }
 return {inspect,transition,status,archive};
}
let live;function service(){if(!live){const db=require('../../database/db');live=makeCutover({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
module.exports={makeCutover,hash,transitionInput,assess,status:args=>service().status(args),archive:args=>service().archive(args),inspect:()=>service().inspect(),transition:args=>service().transition(args)};
