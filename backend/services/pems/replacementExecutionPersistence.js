'use strict';
const {createHash}=require('node:crypto');
const {projectExecution,planActivityCommand}=require('./replacementExecutionPlan');
const bbx=require('./replacementBuyBoxContract');
const bbxService=require('./replacementBuyBoxService');
const outbox=require('./replacementOutbox');
const hash=v=>createHash('sha256').update(v).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const err=(code,message,status=409)=>Object.assign(new Error(message),{code,status});
const invalid=message=>err('TASK_EXECUTION_INPUT_INVALID',message,400);
const conflict=message=>err('TASK_EXECUTION_REVISION_CONFLICT',message);
function strictObject(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw invalid('Unsupported command properties.');
}
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,50}$/.test(v);
function evidenceFile(file){
  strictObject(file,['name','mime','base64']);
  if(typeof file.name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,119}$/.test(file.name)||file.name.includes('..'))throw invalid('Use a simple evidence filename.');
  if(typeof file.base64!=='string'||file.base64.length>699052||!/^[A-Za-z0-9+/]+={0,2}$/.test(file.base64))throw invalid('Invalid or oversized evidence content.');
  const bytes=Buffer.from(file.base64,'base64');
  if(!bytes.length||bytes.length>524288||bytes.toString('base64')!==file.base64)throw invalid('Evidence must be at most 512 KiB.');
  const lower=file.name.toLowerCase();
  const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg=bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes.at(-2)===255&&bytes.at(-1)===217;
  const pdf=bytes.subarray(0,5).toString('ascii')==='%PDF-';
  if(!((file.mime==='image/png'&&lower.endsWith('.png')&&png)||(file.mime==='image/jpeg'&&/\.jpe?g$/.test(lower)&&jpeg)||(file.mime==='application/pdf'&&lower.endsWith('.pdf')&&pdf)))throw invalid('Only matching PDF, PNG or JPEG evidence is supported.');
  return {name:file.name,mime:file.mime,bytes,hash:hash(bytes)};
}
function commandInput(raw){
  strictObject(raw,['requestId','expectedRevision','command','activityId','activityRevision','output','file','buyBoxAction']);
  if(!validId(raw.requestId)||!Number.isSafeInteger(raw.expectedRevision)||raw.expectedRevision<0||raw.expectedRevision>2147483646)throw invalid('A request ID and task revision are required.');
  const activity=['SAVE','COMPLETE','REOPEN','EVIDENCE'].includes(raw.command);
  if(!activity&&!['ACCEPT','START','START_REWORK','SUBMIT','BBX_ACTION'].includes(raw.command))throw invalid('Unsupported task command.');
  if(activity&&(!validId(raw.activityId)||!Number.isSafeInteger(raw.activityRevision)||raw.activityRevision<0||raw.activityRevision>2147483646))throw invalid('An activity ID and revision are required.');
  if(!activity&&(raw.activityId!==undefined||raw.activityRevision!==undefined))throw invalid('Task commands cannot specify an activity.');
  if(raw.command!=='SAVE'&&raw.output!==undefined)throw invalid('Only save can include activity output.');
  if(raw.command!=='EVIDENCE'&&raw.file!==undefined)throw invalid('Unexpected evidence file.');
  if(raw.command==='BBX_ACTION')bbx.action(raw.buyBoxAction);
  else if(raw.buyBoxAction!==undefined)throw invalid('Unexpected Buy Box action.');
  const file=raw.command==='EVIDENCE'?evidenceFile(raw.file):null;
  // File bytes never enter receipts or audit JSON.
  const content={...raw,...(file?{file:{name:file.name,mime:file.mime,hash:file.hash}}:{})};
  const encoded=JSON.stringify(canonical(content));
  if(encoded.length>20000)throw invalid('Command payload is too large.');
  return {raw,file,commandHash:hash(encoded)};
}
async function grantWrite(tx,sql,taskId){
  await tx.request().input('tid',sql.VarChar(50),taskId).query('INSERT dbo.PemsReplacementWriteGrants(TransactionId,TaskInstanceId) VALUES(CURRENT_TRANSACTION_ID(),@tid);');
}
async function revokeWrite(tx,sql,taskId){
  const r=await tx.request().input('tid',sql.VarChar(50),taskId).query('DELETE dbo.PemsReplacementWriteGrants WHERE TransactionId=CURRENT_TRANSACTION_ID() AND TaskInstanceId=@tid;');
  if(r.rowsAffected[0]!==1)throw err('TASK_EXECUTION_STATE_INVALID','Missing execution transaction grant.');
}
async function audit(tx,sql,generateId,taskId,actorId,action,details,from=null,to=null){
  await tx.request().input('id',sql.VarChar(50),generateId()).input('tid',sql.VarChar(50),taskId).input('actor',sql.VarChar(50),actorId)
    .input('action',sql.VarChar(50),action).input('from',sql.VarChar(30),from).input('to',sql.VarChar(30),to).input('details',sql.NVarChar(sql.MAX),JSON.stringify(details))
    .query('INSERT dbo.PemsTaskAuditLogs(Id,TaskInstanceId,Action,ActorId,FromStatus,ToStatus,Details) VALUES(@id,@tid,@action,@actor,@from,@to,@details);');
}
async function loadRows(tx,sql,taskId){
  return (await tx.request().input('tid',sql.VarChar(50),taskId).query(`SELECT a.Id,a.WorkflowActivityKey,a.ActivityType,a.OutputJson,a.OutputRevision,a.IsCompleted,a.ReplacementEvidenceEpoch,p.WorkflowPhaseKey,
    (SELECT COUNT(*) FROM dbo.PemsEvidence e JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.TaskInstanceId=@tid AND e.ActivityId=a.Id AND e.ReplacementEvidenceEpoch=a.ReplacementEvidenceEpoch) EvidenceCount
    FROM dbo.PemsActivities a JOIN dbo.PemsSubTasks p ON p.Id=a.SubTaskId AND p.TaskInstanceId=a.TaskInstanceId WHERE a.TaskInstanceId=@tid;`)).recordset;
}
async function receipt(tx,sql,taskId,actorId,input){
  const r=(await tx.request().input('tid',sql.VarChar(50),taskId).input('rid',sql.VarChar(50),input.raw.requestId)
    .query('SELECT ActorId,CommandHash,ResultJson FROM dbo.PemsReplacementCommandReceipts WHERE TaskInstanceId=@tid AND RequestId=@rid;')).recordset[0];
  if(!r)return null;
  if(r.ActorId!==actorId||r.CommandHash!==input.commandHash)throw conflict('Request ID already belongs to a different command.');
  return {...JSON.parse(r.ResultJson),replayed:true};
}
async function putReceipt(tx,sql,taskId,actorId,input,result){
  await tx.request().input('tid',sql.VarChar(50),taskId).input('rid',sql.VarChar(50),input.raw.requestId).input('actor',sql.VarChar(50),actorId)
    .input('hash',sql.Char(64),input.commandHash).input('json',sql.NVarChar(sql.MAX),JSON.stringify(result))
    .query('INSERT dbo.PemsReplacementCommandReceipts(TaskInstanceId,RequestId,ActorId,CommandHash,ResultJson) VALUES(@tid,@rid,@actor,@hash,@json);');
}
async function updateTask(tx,sql,task,status,progress){
  const result=await tx.request().input('tid',sql.VarChar(50),task.Id).input('rev',sql.Int,task.ReplacementRevision).input('status',sql.VarChar(30),status)
    .input('percent',sql.Decimal(5,2),progress.percent).input('done',sql.Int,progress.donePhases)
    .query(`DECLARE @changed TABLE(Id varchar(50)); UPDATE dbo.PemsTaskInstances SET Status=@status,ReplacementRevision=ReplacementRevision+1,
      ProgressPct=@percent,WeightedProgressPct=@percent,CompletedSubTasks=@done,UpdatedAt=dbo.GetEnvDate(),
      AssignedAt=CASE WHEN Status='DRAFT' AND @status='ASSIGNED' THEN dbo.GetEnvDate() ELSE AssignedAt END,
      AcceptedAt=CASE WHEN Status='ASSIGNED' AND @status='ACCEPTED' THEN dbo.GetEnvDate() ELSE AcceptedAt END,
      StartedAt=CASE WHEN Status='ACCEPTED' AND @status='IN_PROGRESS' THEN dbo.GetEnvDate() ELSE StartedAt END,
      SubmittedAt=CASE WHEN Status='IN_PROGRESS' AND @status='SUBMITTED' THEN dbo.GetEnvDate() ELSE SubmittedAt END,
      ReviewStatus=CASE WHEN @status='SUBMITTED' THEN 'PENDING_REVIEW' ELSE ReviewStatus END
      OUTPUT inserted.Id INTO @changed WHERE Id=@tid AND ReplacementRevision=@rev AND ReplacementVersionId IS NOT NULL;
      SELECT Id FROM @changed;`);
  if(result.recordset.length!==1)throw conflict('Task changed before execution committed.');
}
async function release(tx,sql,generateId,task,actorId){
  if(task.Status!=='DRAFT')return;
  await updateTask(tx,sql,task,'ASSIGNED',{percent:0,donePhases:0});
  await audit(tx,sql,generateId,task.Id,actorId,'REPLACEMENT_RELEASED',{},'DRAFT','ASSIGNED');
}
async function mutateActivity(tx,sql,generateId,task,actorId,input,plan){
  const raw=input.raw,all=plan.phases.flatMap(p=>p.activities),a=all.find(x=>x.activityId===raw.activityId);
  if(!a)throw err('TASK_EXECUTION_ACTIVITY_NOT_FOUND','Activity not found on task.',404);
  if(a.revision!==raw.activityRevision)throw conflict('Activity revision changed.');
  const request=()=>tx.request().input('tid',sql.VarChar(50),task.Id).input('aid',sql.VarChar(50),a.activityId).input('rev',sql.Int,a.revision).input('actor',sql.VarChar(50),actorId);
  if(raw.command==='EVIDENCE'){
    if(a.visibility!=='VISIBLE'||a.completed||a.requiresReopen||a.output===null)throw invalid('Save a visible incomplete activity output before attaching evidence.');
    if(a.evidenceCount>=5)throw invalid('At most five current evidence files per activity.');
    const total=(await tx.request().input('tid',sql.VarChar(50),task.Id).query('SELECT COUNT(*) n FROM dbo.PemsEvidence WHERE TaskInstanceId=@tid AND ReplacementEvidenceEpoch IS NOT NULL;')).recordset[0].n;
    if(total>=100)throw invalid('Task evidence limit reached.');
    const file=input.file,eid=generateId();
    await request().input('id',sql.VarChar(50),eid).input('name',sql.NVarChar(500),file.name).input('url',sql.NVarChar(1000),'/api/pems/replacement/employee/tasks/'+task.Id+'/evidence/'+eid)
      .input('size',sql.BigInt,file.bytes.length).input('mime',sql.NVarChar(100),file.mime).query(`INSERT dbo.PemsEvidence(Id,TaskInstanceId,SubTaskId,ActivityId,FileName,FileUrl,FileType,FileSize,MimeType,UploadedBy,ReplacementEvidenceEpoch)
      SELECT @id,a.TaskInstanceId,a.SubTaskId,a.Id,@name,@url,'FILE',@size,@mime,@actor,a.ReplacementEvidenceEpoch FROM dbo.PemsActivities a WHERE a.Id=@aid AND a.TaskInstanceId=@tid AND a.OutputRevision=@rev;`);
    await tx.request().input('id',sql.VarChar(50),eid).input('bytes',sql.VarBinary(sql.MAX),file.bytes).input('hash',sql.Char(64),file.hash)
      .query('INSERT dbo.PemsReplacementEvidenceBlobs(EvidenceId,Content,ContentHash) VALUES(@id,@bytes,@hash);');
    await request().query('UPDATE dbo.PemsActivities SET OutputRevision=OutputRevision+1,OutputUpdatedBy=@actor,OutputUpdatedAt=dbo.GetEnvDate() WHERE Id=@aid AND TaskInstanceId=@tid AND OutputRevision=@rev;');
    return {evidenceId:eid};
  }
  const command=planActivityCommand(plan,{activityId:a.activityId,expectedRevision:raw.activityRevision,command:raw.command,output:raw.output});
  if(command.alreadyCompleted)return {};
  if(raw.command==='SAVE'){
    await request().input('output',sql.NVarChar(sql.MAX),JSON.stringify(command.output)).query('UPDATE dbo.PemsActivities SET OutputJson=@output,OutputRevision=OutputRevision+1,ReplacementEvidenceEpoch=ReplacementEvidenceEpoch+1,OutputUpdatedBy=@actor,OutputUpdatedAt=dbo.GetEnvDate(),IsCompleted=0,CompletedAt=NULL,CompletedBy=NULL WHERE Id=@aid AND TaskInstanceId=@tid AND OutputRevision=@rev;');
  }else if(raw.command==='COMPLETE'){
    await request().query('UPDATE dbo.PemsActivities SET IsCompleted=1,CompletedAt=dbo.GetEnvDate(),CompletedBy=@actor,OutputRevision=OutputRevision+1 WHERE Id=@aid AND TaskInstanceId=@tid AND OutputRevision=@rev;');
  }else{
    await request().query('UPDATE dbo.PemsActivities SET IsCompleted=0,CompletedAt=NULL,CompletedBy=NULL,OutputRevision=OutputRevision+1,ReplacementEvidenceEpoch=ReplacementEvidenceEpoch+1 WHERE Id=@aid AND TaskInstanceId=@tid AND OutputRevision=@rev;');
  }
  if(command.reopenKeys?.length){
    await tx.request().input('tid',sql.VarChar(50),task.Id).input('keys',sql.NVarChar(sql.MAX),JSON.stringify(command.reopenKeys))
      .query('UPDATE dbo.PemsActivities SET IsCompleted=0,CompletedAt=NULL,CompletedBy=NULL,OutputRevision=OutputRevision+1,ReplacementEvidenceEpoch=ReplacementEvidenceEpoch+1 WHERE TaskInstanceId=@tid AND WorkflowActivityKey IN(SELECT value FROM OPENJSON(@keys));');
  }
  return {reopened:command.reopenKeys||[]};
}
async function reconcile(tx,sql,task,plan){
  const phases=plan.phases.map(p=>({key:p.key,done:p.ready&&p.activities.some(a=>a.completed),skipped:p.activities.every(a=>a.visibility==='SKIPPED')}));
  await tx.request().input('tid',sql.VarChar(50),task.Id).input('phases',sql.NVarChar(sql.MAX),JSON.stringify(phases))
    .query(`UPDATE p SET IsCompleted=j.done,Status=CASE WHEN j.done=1 THEN 'COMPLETED' ELSE 'PENDING' END,
      CompletedAt=CASE WHEN j.done=1 THEN COALESCE(p.CompletedAt,dbo.GetEnvDate()) ELSE NULL END
      FROM dbo.PemsSubTasks p JOIN OPENJSON(@phases) WITH([key] varchar(50),done bit,skipped bit) j ON j.[key]=p.WorkflowPhaseKey WHERE p.TaskInstanceId=@tid;`);
  return {...plan.progress,donePhases:phases.filter(p=>p.done).length};
}
async function sealSubmission(tx,sql,generateId,task,actorId,plan){
  if(!plan.progress.readyForSubmission)throw err('TASK_EXECUTION_INCOMPLETE','Complete all required visible activities before submission.');
  const evidence=(await tx.request().input('tid',sql.VarChar(50),task.Id).query(`SELECT e.Id id,e.ActivityId activityId,b.ContentHash hash FROM dbo.PemsEvidence e
    JOIN dbo.PemsActivities a ON a.Id=e.ActivityId AND a.TaskInstanceId=e.TaskInstanceId AND a.ReplacementEvidenceEpoch=e.ReplacementEvidenceEpoch
    JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.TaskInstanceId=@tid ORDER BY e.Id;`)).recordset;
  const activities=plan.phases.flatMap(p=>p.activities).map(a=>({id:a.activityId,key:a.key,visibility:a.visibility,completed:a.completed,revision:a.revision,output:a.completed?a.output:null,evidence:a.completed?evidence.filter(e=>e.activityId===a.activityId):[]}));
  const prepared=bbxService.isBuyBox(task)?await bbxService.prepareSubmission(tx,sql,task):null;
  const snapshot=JSON.stringify({versionId:task.ReplacementVersionId,revision:task.ReplacementRevision+1,activities,progress:plan.progress,...(prepared?{buyBox:{asOf:prepared.asOf.toISOString(),summary:prepared.summary,policyVersionId:task.ReplacementVersionId}}:{})});
  const sid=generateId();
  await tx.request().input('id',sql.VarChar(50),sid).input('tid',sql.VarChar(50),task.Id).input('vid',sql.VarChar(50),task.ReplacementVersionId)
    .input('actor',sql.VarChar(50),actorId).input('rev',sql.Int,task.ReplacementRevision+1).input('json',sql.NVarChar(sql.MAX),snapshot).input('hash',sql.Char(64),hash(snapshot))
    .query('INSERT dbo.PemsReplacementSubmissions(Id,TaskInstanceId,VersionId,SubmittedBy,Revision,SnapshotJson,SnapshotHash) VALUES(@id,@tid,@vid,@actor,@rev,@json,@hash);');
  if(prepared)await bbxService.sealItems(tx,sql,task,sid,prepared);
  return sid;
}
async function execute(tx,sql,generateId,task,actorId,input,rows){
  const replay=await receipt(tx,sql,task.Id,actorId,input);if(replay)return replay;
  if(task.ReplacementRevision!==input.raw.expectedRevision)throw conflict('Task changed. Refresh before editing.');
  const cmd=input.raw.command;
  const transitions={ACCEPT:['ASSIGNED','ACCEPTED'],START:['ACCEPTED','IN_PROGRESS'],START_REWORK:[task.Status,'IN_PROGRESS'],SUBMIT:['IN_PROGRESS','SUBMITTED']};
  const transition=transitions[cmd];
  if(cmd==='START_REWORK'&&!['REWORK','REJECTED'].includes(task.Status))throw err('TASK_EXECUTION_STATE_INVALID','Only returned work can begin rework.');
  if(transition?task.Status!==transition[0]:task.Status!=='IN_PROGRESS')throw err('TASK_EXECUTION_STATE_INVALID','Task is not in the required execution state.');
  let plan=projectExecution(task.ViewDefinitionSnapshot,rows),extra={};
  await grantWrite(tx,sql,task.Id);
  if(cmd==='START_REWORK'){
    // Typed values remain editable drafts, but old completion/evidence cannot
    // certify a new submission. Sealed revisions keep their original content.
    await tx.request().input('tid',sql.VarChar(50),task.Id).input('actor',sql.VarChar(50),actorId)
      .query(`UPDATE dbo.PemsActivities SET IsCompleted=0,CompletedAt=NULL,CompletedBy=NULL,
        OutputRevision=OutputRevision+1,ReplacementEvidenceEpoch=ReplacementEvidenceEpoch+1,
        OutputUpdatedBy=@actor,OutputUpdatedAt=dbo.GetEnvDate() WHERE TaskInstanceId=@tid;`);
  }
  if(cmd==='BBX_ACTION')extra=await bbxService.itemAction(tx,sql,generateId,task,actorId,input.raw.buyBoxAction);
  else if(!transition)extra=await mutateActivity(tx,sql,generateId,task,actorId,input,plan);
  plan=projectExecution(task.ViewDefinitionSnapshot,await loadRows(tx,sql,task.Id));
  if(cmd==='SUBMIT')extra.submissionId=await sealSubmission(tx,sql,generateId,task,actorId,plan);
  const progress=await reconcile(tx,sql,task,plan),status=transition?transition[1]:task.Status;
  await updateTask(tx,sql,task,status,progress);
  const result={taskId:task.Id,status,revision:task.ReplacementRevision+1,progress:plan.progress,...extra};
  await audit(tx,sql,generateId,task.Id,actorId,'REPLACEMENT_'+cmd,{requestId:input.raw.requestId,activityId:input.raw.activityId,revision:result.revision,...extra},task.Status,status);
  await putReceipt(tx,sql,task.Id,actorId,input,result);
  if(['SUBMIT','START_REWORK'].includes(cmd))await outbox.append(tx,sql,task,result.revision,cmd==='SUBMIT'?'TASK_SUBMITTED':'TASK_REWORK_STARTED');
  await revokeWrite(tx,sql,task.Id);
  return result;
}
module.exports={commandInput,evidenceFile,grantWrite,revokeWrite,release,loadRows,execute,receipt,putReceipt,audit};
