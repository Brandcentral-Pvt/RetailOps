'use strict';
const contracts=require('./canonicalContracts');
const {invalid,missing,forbidden,conflict,error}=require('./corePersistence');
const {grant}=require('./currentAccess');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const storage=require('./evidenceStorage');
const filePolicy=require('./evidenceFilePolicy');
const scanner=require('./evidenceScanner');
function makeEvidence({sql,db,context,runtime,generateId,env=process.env,scanEvidence=bytes=>scanner.scanEvidence(bytes,env),scannerConfigured=()=>scanner.configured(env)}){
 const sealJoin="SELECT MAX(s.TaskRevision) sealedRevision FROM dbo.PemsTaskEvidenceSeals s CROSS APPLY OPENJSON(s.FileIdsJson) WITH(id varchar(50) '$.id') j WHERE s.TaskInstanceId=f.TaskInstanceId AND j.id COLLATE DATABASE_DEFAULT=f.Id";
 const sameFile="f.TaskInstanceId=@task AND f.VersionId=@version";
 async function authorize(tx,actorId,taskId,mode,write=false){
  const c=await context(tx,actorId,taskId,mode,write);
  await storage.schema(tx,sql);
  // A historical supervisor assignment must not grant fresh access after
  // the reporting relationship is removed. Management oversight is separate.
  if(mode==='review'){
   const r=(await tx.request().input('worker',sql.VarChar(50),c.row.AssignedTo).input('reviewer',sql.VarChar(50),c.user.Id).query(
    "SELECT UserId,SupervisorId FROM dbo.UserSupervisors WITH(HOLDLOCK) WHERE UserId=@worker AND SupervisorId=@reviewer;")).recordset;
   if(!r.some(x=>x.UserId===c.row.AssignedTo&&x.SupervisorId===c.user.Id))throw forbidden();
  }
  if(write){
   await runtime.assertAllowed('write',{transaction:tx,force:true});
   if(env[c.profile.flag]!=='true')throw conflict('This task workflow is disabled.');
  }
  return c;
 }
 function working(c,revision){
  if(c.row.Status!=='IN_PROGRESS'||c.row.ReplacementRevision!==revision)throw conflict('Start or refresh the task before changing evidence.');
 }
 function activity(c,key){
  if(key===null||key===undefined||key==='')return null;
  if(typeof key!=='string'||key.length>64||!c.definition.activities.some(a=>a.key===key))throw invalid('Choose an activity from the saved task template.');
  return key;
 }
 async function rows(tx,c,mode){
  return (await storage.req(tx,sql,c.row).input('employee',sql.Bit,mode==='employee').query(
   "SELECT f.Id id,f.ActivityKey activityKey,f.FileName name,f.MimeType mime,f.ByteSize size,f.ContentHash hash,f.UploadedBy uploadedBy,f.CreatedAtUtc createdAtUtc,"+
   "f.TaskRevision taskRevision,s.sealedRevision FROM dbo.PemsTaskEvidenceFiles f OUTER APPLY("+sealJoin+") s "+
   "WHERE "+sameFile+" AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id) "+
   "AND (s.sealedRevision IS NOT NULL OR (@employee=1 AND f.UploadedBy=@worker AND f.TaskRevision>=ISNULL((SELECT MAX(x.TaskRevision) FROM dbo.PemsTaskEvidenceSeals x WHERE x.TaskInstanceId=@task),0))) "+
   "ORDER BY f.CreatedAtUtc,f.Id;")).recordset;
 }
 async function limits(tx,c){
  const r=(await storage.req(tx,sql,c.row).query(
   "SELECT COUNT_BIG(*) totalFiles,COALESCE(SUM(CONVERT(bigint,ByteSize)),0) totalBytes FROM dbo.PemsTaskEvidenceFiles WHERE TaskInstanceId=@task;")).recordset[0];
  return {totalFiles:Number(r.totalFiles),totalBytes:Number(r.totalBytes)};
 }
 async function legacyRequirement(tx,c){
  if(c.profile.profileKey!=='MANAGEMENT_REQUEST')return {required:0,hashes:[]};
  const result=await storage.req(tx,sql,c.row).query(
   "SELECT MinimumEvidence required FROM dbo.PemsR4ManagementRequests WHERE TaskInstanceId=@task;"+
   "SELECT DISTINCT ContentHash hash FROM dbo.PemsR4ManagementEvidence WHERE TaskInstanceId=@task AND UploadedBy=@worker AND TaskRevision>ISNULL((SELECT MAX(s.TaskRevision) FROM dbo.PemsR4ManagementReviews r JOIN dbo.PemsR4ManagementSubmissions s ON s.Id=r.SubmissionId AND s.TaskInstanceId=r.TaskInstanceId WHERE r.TaskInstanceId=@task AND r.Decision='REWORK'),0);");
  const [req,hashes]=result.recordsets;
  return {required:req[0]?.required||0,hashes:hashes.map(x=>x.hash)};
 }
 async function listEvidence({actorId,taskId,mode='employee'}){
  return db.transaction(async tx=>{
   const c=await authorize(tx,actorId,taskId,mode);
   const state=await runtime.currentState({transaction:tx,force:true});
   const files=await rows(tx,c,mode),used=mode==='employee'?await limits(tx,c):null;
   const workingFiles=mode==='employee'?await storage.current(tx,sql,c.row):[];
   const legacy=mode==='employee'?await legacyRequirement(tx,c):{required:0,hashes:[]};
   const sharedCount=new Set(workingFiles.map(f=>f.hash)).size,sharedMinimum=c.definition.policy.evidence?.sharedFileMinimum||0;
   const scannerReady=Boolean(scannerConfigured());
   return {taskId:c.row.Id,mode,taskRevision:c.row.ReplacementRevision,files:files.map(f=>({
     ...f,canWithdraw:mode==='employee'&&c.row.Status==='IN_PROGRESS'&&state.mode!=='RETIRED'&&env[c.profile.flag]==='true'&&grant(c.user,'tasks_execute')&&f.sealedRevision===null&&f.uploadedBy===c.user.Id})),
    canUpload:mode==='employee'&&state.mode!=='RETIRED'&&env[c.profile.flag]==='true'&&c.row.Status==='IN_PROGRESS'&&grant(c.user,'tasks_execute')&&scannerReady,
    scannerConfigured:scannerReady,formats:filePolicy.FORMATS,maxFileBytes:filePolicy.MAX_FILE_BYTES,maxTaskBytes:filePolicy.MAX_TASK_BYTES,maxFiles:filePolicy.MAX_FILES,maxRoundFiles:filePolicy.MAX_ROUND_FILES,
    ...(used?{...used,roundFiles:workingFiles.length,requirements:{sharedMinimum,sharedCount,requiredFiles:legacy.required,combinedCount:new Set([...legacy.hashes,...workingFiles.map(f=>f.hash)]).size}}:{})};
  });
 }
 async function uploadEvidence({actorId,taskId,requestId,expectedRevision,activityKey=null,file}){
  const cmd=contracts.command({requestId,expectedRevision});
  // Bound and authorize task access before parsing Office/container content.
  if(!Buffer.isBuffer(file?.bytes)||!file.bytes.length||file.bytes.length>filePolicy.MAX_FILE_BYTES)throw invalid('Choose a nonempty file of at most 20 MiB.');
  await db.transaction(async tx=>{await authorize(tx,actorId,taskId,'employee',true);});
  const f=filePolicy.validateFile(file,{deferLegacy:true});
  const payload={name:f.name,mime:f.mime,hash:f.hash,size:f.size,activityKey:activityKey||null};
  async function preflight(tx){
   const c=await authorize(tx,actorId,taskId,'employee',true);
   activity(c,activityKey);
   const receipt=await db.receipt(tx,'R24_EVIDENCE_UPLOAD',taskId,c.user.Id,cmd,payload);
   if(receipt.replay)return {c,receipt};
   working(c,expectedRevision);
   const used=await limits(tx,c),active=await storage.current(tx,sql,c.row);
   if(used.totalFiles>=filePolicy.MAX_FILES||used.totalBytes+f.size>filePolicy.MAX_TASK_BYTES||active.length>=filePolicy.MAX_ROUND_FILES)
    throw conflict('Evidence storage limit reached for this task.');
   if(active.some(x=>x.hash===f.hash&&(x.activityKey||null)===(activityKey||null)))throw conflict('This file is already attached to the selected activity or task.');
   return {c,receipt};
  }
  const first=await db.transaction(preflight);
  if(first.receipt.replay)return first.receipt.replay;
  // No SQL locks are held while the scanner inspects content.
  if(await scanEvidence(f.bytes)!==true)throw error('TASKS_EVIDENCE_SCAN_UNAVAILABLE','File security screening could not be confirmed.',503);
  filePolicy.validateAfterScan(f);
  return db.transaction(async tx=>{
   const {c,receipt}=await preflight(tx);
   if(receipt.replay)return receipt.replay;
   const evidenceId=generateId();
   await grantWrite(tx,sql,taskId);
   await storage.req(tx,sql,c.row).input('id',sql.VarChar(50),evidenceId).input('activity',sql.NVarChar(64),activity(c,activityKey))
    .input('revision',sql.Int,expectedRevision).input('name',sql.NVarChar(160),f.name).input('mime',sql.VarChar(100),f.mime)
    .input('size',sql.Int,f.size).input('bytes',sql.VarBinary(sql.MAX),f.bytes).input('hash',sql.Char(64),f.hash).query(
     "INSERT dbo.PemsTaskEvidenceFiles(Id,TaskInstanceId,VersionId,ActivityKey,TaskRevision,FileName,MimeType,ByteSize,Content,ContentHash,UploadedBy) "+
     "VALUES(@id,@task,@version,@activity,@revision,@name,@mime,@size,@bytes,@hash,@worker);");
   await revokeWrite(tx,sql,taskId);
   await db.audit(tx,{kind:'TASK_EVIDENCE',resourceId:evidenceId,taskId,actorId:c.user.Id,action:'EVIDENCE_FILE_UPLOADED',details:{activityKey:activityKey||null,taskRevision:expectedRevision,hash:f.hash,size:f.size}});
   return db.putReceipt(tx,'R24_EVIDENCE_UPLOAD',taskId,c.user.Id,cmd,receipt.payloadHash,{id:evidenceId,name:f.name,mime:f.mime,size:f.size,taskRevision:expectedRevision,activityKey:activityKey||null});
  });
 }
 async function withdrawEvidence({actorId,taskId,evidenceId,requestId,expectedRevision}){
  contracts.id(evidenceId);const cmd=contracts.command({requestId,expectedRevision});
  return db.transaction(async tx=>{
   const c=await authorize(tx,actorId,taskId,'employee',true);
   const receipt=await db.receipt(tx,'R24_EVIDENCE_WITHDRAW',taskId,c.user.Id,cmd,{evidenceId});
   if(receipt.replay)return receipt.replay;
   working(c,expectedRevision);
   const active=await storage.current(tx,sql,c.row);
   if(!active.some(f=>f.id===evidenceId))throw missing('Unsubmitted evidence file not found.');
   await grantWrite(tx,sql,taskId);
   await storage.req(tx,sql,c.row).input('id',sql.VarChar(50),evidenceId).input('revision',sql.Int,expectedRevision).query(
    "INSERT dbo.PemsTaskEvidenceWithdrawals(EvidenceId,TaskInstanceId,TaskRevision,ActorId) VALUES(@id,@task,@revision,@worker);");
   await revokeWrite(tx,sql,taskId);
   await db.audit(tx,{kind:'TASK_EVIDENCE',resourceId:evidenceId,taskId,actorId:c.user.Id,action:'EVIDENCE_FILE_WITHDRAWN',details:{taskRevision:expectedRevision}});
   return db.putReceipt(tx,'R24_EVIDENCE_WITHDRAW',taskId,c.user.Id,cmd,receipt.payloadHash,{id:evidenceId,withdrawn:true,taskRevision:expectedRevision});
  });
 }
 async function downloadEvidence({actorId,taskId,evidenceId,mode='employee'}){
  contracts.id(evidenceId);
  return db.transaction(async tx=>{
   const c=await authorize(tx,actorId,taskId,mode);
   const f=(await storage.req(tx,sql,c.row).input('id',sql.VarChar(50),evidenceId).input('employee',sql.Bit,mode==='employee').query(
    "SELECT f.Id id,f.FileName name,f.MimeType mime,f.Content bytes,f.ByteSize size,f.ContentHash hash FROM dbo.PemsTaskEvidenceFiles f OUTER APPLY("+sealJoin+") s "+
    "WHERE "+sameFile+" AND f.Id=@id AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskEvidenceWithdrawals w WHERE w.EvidenceId=f.Id) "+
    "AND (s.sealedRevision IS NOT NULL OR (@employee=1 AND f.UploadedBy=@worker AND f.TaskRevision>=ISNULL((SELECT MAX(x.TaskRevision) FROM dbo.PemsTaskEvidenceSeals x WHERE x.TaskInstanceId=@task),0)));")).recordset[0];
   if(!f||f.id!==evidenceId)throw missing('Evidence file not found.');
   if(!Buffer.isBuffer(f.bytes)||f.bytes.length!==f.size||filePolicy.hash(f.bytes)!==f.hash)throw conflict('Evidence file integrity check failed.');
   return {name:f.name,mime:f.mime,bytes:f.bytes};
  });
 }
 return {listEvidence,uploadEvidence,withdrawEvidence,downloadEvidence};
}
module.exports={makeEvidence};
