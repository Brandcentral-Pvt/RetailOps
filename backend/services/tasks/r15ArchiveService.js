'use strict';
const crypto=require('node:crypto');
const {makeAccess,assertCapability,grant}=require('./currentAccess');
const contracts=require('./canonicalContracts');
const {makePersistence,pagination,invalid,forbidden,missing,conflict}=require('./corePersistence');
const {readSchema}=require('../../migrations/137_tasks_r15_legacy_cutover');
const policy=require('./r15CutoverPolicy'),cutover=require('./r15CutoverService');
const {profiles,route}=require('./r14OperationsPolicy');
const kinds=['PEMS','TASKS','TASK_INSTANCES','ACTIONS','TEMPLATES'];
const tables={PEMS:'PemsTaskInstances',TASKS:'Tasks',TASK_INSTANCES:'TaskInstances',ACTIONS:'Actions',TEMPLATES:'PemsTaskTemplates'};
const uuid=()=>crypto.randomUUID().replace(/-/g,'').slice(0,24);
function makeArchive({sql,getPool,resolveAccessProfile,security,explicitSeller}){
 const db=makePersistence({sql,getPool,generateId:uuid});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const manager=u=>security.globalUser(u)&&grant(u,'tasks_manage');
 const current=async(tx,actorId)=>{const u=await access.actor(tx,actorId);assertCapability(u,'tasks_view');return u;};
 async function status({actorId}){
   return db.transaction(async tx=>{const u=await current(tx,actorId),s=await cutover.currentState(tx);return {...s,archiveAvailable:!s.preMigration,canInspectRelease:manager(u)&&security.marketScope(u)===null};});
 }
 function kindSpec(schema,kind,user){
   if(!kinds.includes(kind))throw invalid('Unknown retained record type.');
   const table=tables[kind],columns=schema.get(table);
   if(!columns)return null;
   const col=(k,fallback='NULL')=>columns.has(k)?'t.['+k+']':fallback;
   const who=col(kind==='TASK_INSTANCES'?'AssigneeId':'AssignedTo'),reviewer=col('ReviewerId');
   const scope=kind==='TEMPLATES'?"NOT EXISTS(SELECT 1 FROM dbo.PemsTaskTemplateProfiles p WHERE p.TemplateId=t.Id)":kind==='PEMS'?'NOT '+policy.canonical('t'):kind==='ACTIONS'?policy.standalone('t',columns):'1=1';
   if(kind==='TEMPLATES'&&(!manager(user)||security.marketScope(user)!==null))throw forbidden();
   return {table,columns,scope,who,reviewer,projection:["t.Id id",col(kind==='TEMPLATES'?'Name':'Title')+' title',col('Status',kind==='TEMPLATES'?"CASE WHEN t.IsActive=1 THEN 'ACTIVE' ELSE 'INACTIVE' END":"NULL")+' status',col('SellerId')+' sellerId',who+' assignedTo',reviewer+' reviewerId',col('Priority')+' priority',col('CreatedAt')+' createdAt',col('DueDate')+' dueAt',col('Description')+' description'].join(',')};
 }
 function requestScope(tx,user,spec,kind){
   const req=tx.request().input('actor',sql.VarChar(50),user.Id).input('manager',sql.Bit,manager(user)).input('reviewAllowed',sql.Bit,grant(user,'tasks_approve')).input('unrestrictedMarket',sql.Bit,security.marketScope(user)===null);
   if(kind==='TEMPLATES')return {req,where:spec.scope};
   const sellers=security.bindScope(req,sql,user,{},'s');
   const allowSeller="SELECT s.Id,"+security.marketplaceSql('s')+" market FROM dbo.Sellers s"+sellers+" AND NULLIF(LTRIM(RTRIM(s.Marketplace)),'') IS NOT NULL";
   const single=spec.columns.has('SellerId')?"(t.SellerId IS NULL OR EXISTS(SELECT 1 FROM ("+allowSeller+") a WHERE a.Id=t.SellerId))":'1=1';
   const portfolio=kind==='PEMS'?" AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b LEFT JOIN ("+allowSeller+") a ON a.Id=b.SellerId WHERE b.TaskInstanceId=t.Id AND (a.Id IS NULL OR (b.MarketplaceSnapshot IS NOT NULL AND b.MarketplaceSnapshot<>a.market)))":"";
   const party="(@manager=1 OR "+spec.who+"=@actor OR "+"(@reviewAllowed=1 AND "+spec.reviewer+"=@actor))";
   const hasSeller=spec.columns.has('SellerId')?'t.SellerId IS NOT NULL':'1=0';
   const nonempty=kind==='PEMS'?"("+hasSeller+" OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=t.Id))":hasSeller;
   return {req,where:spec.scope+" AND "+single+portfolio+" AND "+party+" AND ("+nonempty+" OR (@unrestrictedMarket=1 AND (@manager=1 OR "+spec.who+"=@actor OR (@reviewAllowed=1 AND "+spec.reviewer+"=@actor))))"};
 }
 async function scopedRow(tx,user,kind,id,schema){
   const spec=kindSpec(schema,kind,user);if(!spec)throw missing('Retained record not found.');
   const {req,where}=requestScope(tx,user,spec,kind);
   const row=(await req.input('id',sql.VarChar(50),contracts.id(id)).query("SELECT "+spec.projection+" FROM dbo."+spec.table+" t WHERE t.Id=@id AND "+where)).recordset[0];
   if(!row||row.id!==id)throw missing('Retained record not found in your current scope.');
   return {row,spec};
 }
 async function list({actorId,kind='PEMS',page=1,limit=25,search=''}){
   const p=pagination(page,limit);
   if(typeof search!=='string'||search.length>120)throw invalid('Invalid archive search.');
   return db.transaction(async tx=>{
     const user=await current(tx,actorId),state=await cutover.currentState(tx,{force:true}),schema=await readSchema(tx),spec=kindSpec(schema,kind,user);
     if(!spec)return {kind,mode:state.mode,rows:[],pagination:{page,limit,total:0}};
     const {req,where}=requestScope(tx,user,spec,kind);
     const query=" FROM dbo."+spec.table+" t WHERE "+where+" AND (@search='' OR CHARINDEX(@search,CONVERT(nvarchar(200),t.Id))>0 OR CHARINDEX(@search,COALESCE(t."+(kind==='TEMPLATES'?'Name':'Title')+",''))>0)";
     const r=await req.input('search',sql.NVarChar(120),search.trim()).input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query("SELECT COUNT_BIG(*) total"+query+";SELECT "+spec.projection+query+" ORDER BY t.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;");
     return {kind,mode:state.mode,rows:r.recordsets[1].map(({description,...x})=>x),pagination:{page,limit,total:Number(r.recordsets[0][0].total)},readOnly:true};
   });
 }
 async function detail({actorId,kind,id,page=1,limit=25,section='evidence'}){
   const p=pagination(page,limit);
   if(!['evidence','reviews','history','activities','portfolio'].includes(section))throw invalid('Unsupported archive section.');
   return db.transaction(async tx=>{
     const u=await current(tx,actorId),s=await cutover.currentState(tx,{force:true}),schema=await readSchema(tx);
     if(kind==='PEMS'){
       // Old URLs can reference a canonical task. Resolve through the
       // current pinned profile and full current portfolio, never a title.
       const t=(await tx.request().input('id',sql.VarChar(50),contracts.id(id)).query("SELECT t.Id,t.AssignedTo,t.ReviewerId,v.ProfileKey FROM dbo.PemsTaskInstances t JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId WHERE t.Id=@id AND "+policy.canonical('t'))).recordset[0];
       if(t){const portfolio=await access.taskPortfolio(tx,t.Id);access.assertPortfolio(u,portfolio,{active:true});
         const profile=profiles.find(p=>p.profileKey===t.ProfileKey);
         if(!profile||!profile.permissions.every(k=>grant(u,k)))throw forbidden();
         const mode=t.AssignedTo===u.Id&&grant(u,'tasks_execute')?'employee':t.ReviewerId===u.Id&&grant(u,'tasks_approve')&&t.AssignedTo!==u.Id?'review':manager(u)?'management':null;
         if(!mode)throw forbidden();
         // Financial flags are pinned per version; the specialist endpoint
         // performs its additional exact source checks before data appears.
         return {canonical:true,link:route(profile,mode,t.Id)};
       }
     }
     const {row}=await scopedRow(tx,u,kind,id,schema);
     let source=null,columns=[],parent='TaskInstanceId';
     if(kind==='PEMS'){
       const map={evidence:['PemsEvidence',['Id','FileName','FileType','FileSize','MimeType','UploadedBy','UploadedAt']],reviews:['PemsTaskReviews',['Id','ReviewerId','Decision','Feedback','CreatedAt']],history:['PemsTaskAuditLogs',['Id','Action','FromStatus','ToStatus','ActorId','CreatedAt']],activities:['PemsActivities',['Id','Title','IsCompleted','OutputRevision','CompletedAt']],portfolio:['PemsTaskBrands',['Id','SellerId','SellerName','MarketplaceSnapshot']]};
       [source,columns]=map[section];
     }else if(kind==='TASK_INSTANCES'){
       const map={evidence:['TaskAttachments',['Id','FileName','MimeType','FileSize','CreatedAt']],history:['TaskAuditLogs',['Id','Action','FromStatus','ToStatus','ActorId','CreatedAt']],activities:['TaskActivities',['Id','Title','IsCompleted','CompletedAt']]};
       if(map[section])[source,columns]=map[section];parent='TaskId';
     }
     let rows=[],total=0;
     if(source&&schema.get(source)?.has(parent)&&schema.get(source)?.has('Id')){
       const available=schema.get(source),projection=columns.filter(k=>available.has(k)).map(k=>'x.['+k+']').join(',');
       const blob=source==='PemsEvidence'&&schema.has('PemsReplacementEvidenceBlobs')?",CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.PemsReplacementEvidenceBlobs b WHERE b.EvidenceId=x.Id) THEN 1 ELSE 0 END AS bit) downloadable":"";
       const q=await tx.request().input('id',sql.VarChar(50),id).input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query("SELECT COUNT_BIG(*) total FROM dbo."+source+" x WHERE x."+parent+"=@id;SELECT "+projection+blob+" FROM dbo."+source+" x WHERE x."+parent+"=@id ORDER BY x.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;");
       total=Number(q.recordsets[0][0].total);rows=q.recordsets[1];
     }
     return {canonical:false,kind,mode:s.mode,record:row,section,rows,pagination:{page,limit,total},readOnly:true,externalFileNotice:'External legacy file URLs are not exposed by this archive. Recover them through the approved source owner; stored private blobs remain available.'};
   });
 }
 async function download({actorId,taskId,evidenceId}){
   return db.transaction(async tx=>{
     const u=await current(tx,actorId);await cutover.currentState(tx,{force:true});
     const schema=await readSchema(tx);await scopedRow(tx,u,'PEMS',taskId,schema);
     const r=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).input('id',sql.VarChar(50),contracts.id(evidenceId)).query("SELECT e.FileName,e.MimeType,b.Content,b.ContentHash FROM dbo.PemsEvidence e JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.Id=@id AND e.TaskInstanceId=@task")).recordset[0];
     if(!r)throw missing('Stored private evidence not found.');
     if(!Buffer.isBuffer(r.Content)||r.Content.length>524288||crypto.createHash('sha256').update(r.Content).digest('hex')!==r.ContentHash)throw conflict('Stored evidence integrity check failed.');
     return {name:String(r.FileName||'evidence').replace(/[^A-Za-z0-9_. -]/g,'_').slice(0,120)||'evidence',bytes:r.Content};
   });
 }
 async function release({actorId}){
   // This is read-only; no web route can change the cutover mode.
   return db.transaction(async tx=>{const u=await current(tx,actorId);await access.administrator(tx,u.Id);const state=await cutover.currentState(tx,{force:true}),inventory=await cutover.inventory(tx,sql);const prior=(await tx.request().query("SELECT TOP(1) Epoch epoch,InventoryJson inventory FROM dbo.TasksR15CutoverAudit WHERE Mode='CANONICAL_ONLY' ORDER BY Epoch DESC")).recordset[0];return {state,inventory,reconciliation:prior?{baselineEpoch:prior.epoch,match:JSON.parse(prior.inventory).identityHash===inventory.identityHash}:null,independentCertification:false};});
 }
 return {status,list,detail,download,release};
}
let live;function service(){if(!live){const db=require('../../database/db');live=makeArchive({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
module.exports={makeArchive,...Object.fromEntries(['status','list','detail','download','release'].map(k=>[k,args=>service()[k](args)]))};
