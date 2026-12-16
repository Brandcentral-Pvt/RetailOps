'use strict';
// Disposable SQL acceptance only. Exercise the real specialist publisher,
// all-seller scheduler, transaction admission and canonical task identities.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const security=require('../services/sellerSecurity');
const {explicitSeller}=require('../services/adsCanonicalScope');
const {makeSchedules}=require('../services/tasks/r18ScheduleService');
const {makeBusinessCalendars}=require('../services/tasks/r4BusinessCalendars');
const {localDate,addDays}=require('../services/tasks/r18SchedulePolicy');
const migrations=[
 '139_tasks_r18_recurring_dispatch','140_tasks_r18_schedule_collation_repair',
 '141_tasks_activity_updates','142_tasks_guided_results','143_tasks_private_evidence',
 '144_tasks_scope_routing','154_seller_task_owner','158_tasks_r18_ongoing_rules','159_tasks_r18_all_seller_rules'
];
const requestId=()=> 'rs24-'+randomUUID().replaceAll('-','');
async function acceptPortfolio({deps,studio,definition,publish,prepare,reportSettings,exerciseLifecycle}){
 const {sql}=deps,pool=await deps.getPool();
 const q=(statement,params={})=>{const req=pool.request();for(const [name,value] of Object.entries(params))req.input(name,value);return req.query(statement);};
 const rows=async(statement,params)=>(await q(statement,params)).recordset;
 const name=(await rows('SELECT DB_NAME() name'))[0].name;
 assert.match(name,/^TasksR(?:[5-9]|1[0-3])_[a-f0-9]+$/i,'Only disposable specialist SQL fixtures may run this acceptance');
 for(const file of migrations){
  const exists=await rows('SELECT Id FROM dbo.SchemaMigrations WHERE Name=@name',{name:file+'.js'});
  if(exists.length)continue;
  await require('../migrations/'+file).up(pool,sql);
  await q('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',{id:file.slice(0,3),name:file+'.js'});
 }
 const oldCalendar=process.env.TASKS_R4_CALENDAR_ENABLED;
 process.env.TASKS_R4_CALENDAR_ENABLED='true';
 try{
  let time=new Date();
  const scoped={...deps,security,explicitSeller,clock:()=>time,
   resolveAccessProfile:async(row,tx)=>{
    const current=await deps.resolveAccessProfile(row,tx);
    const membership=await tx.request().input('id',sql.VarChar(50),row.Id).query('SELECT SellerId FROM dbo.UserSellers WHERE UserId=@id');
    return {...current,role:{Name:row.RoleName},assignedSellers:membership.recordset.map(s=>s.SellerId)};
   }};
  const schedules=makeSchedules({...scoped,isEnabled:()=>true});
  const calendars=makeBusinessCalendars(scoped),manager={actorId:'admin'};
  const calendar=await calendars.create({...manager,requestId:requestId(),expectedRevision:0,definition:{
   name:'RS24 specialist acceptance calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6,7],
   startLocal:'09:00',endLocal:'18:00',closedDates:[]
  }});
  // JSON is the actual API input contract and creates objects in the Jest VM realm.
  const d=JSON.parse(JSON.stringify(definition)),profile=d.profileKey;
  d.name='RS24 '+profile;
  d.policy.assignment={strategy:'SELLER_OWNER',ownerId:'admin',assigneeIds:null};
  delete d.policy.review.reviewerId;
  d.policy.review.routing='SUPERVISOR';
  d.policy.schedule.calendarId=calendar.id;
  const draft=await studio.createDraft({...manager,requestId:requestId(),expectedRevision:0,definition:d});
  assert.equal(draft.readiness.policyComplete,true);
  const publication={...manager,versionId:draft.id,requestId:requestId(),expectedRevision:0};
  const published=await publish(publication);
  assert.equal(published.status,'PUBLISHED');
  assert.equal((await publish(publication)).replayed,true);
  if(prepare)await prepare({versionId:draft.id,requestId,q});
  const ownership=await rows("SELECT AssigneeId,ReviewerId FROM dbo.SellerTaskOwners WHERE SellerId='s1'");
  if(ownership.length)assert.deepEqual(ownership[0],{AssigneeId:'worker',ReviewerId:'reviewer'});
  else await q("INSERT dbo.SellerTaskOwners(SellerId,AssigneeId,ReviewerId,UpdatedBy) VALUES('s1','worker','reviewer','admin')");
  assert.ok((await rows("SELECT SellerId FROM dbo.UserSellers WHERE UserId='worker' AND SellerId='s1'")).length);
  assert.ok((await rows("SELECT UserId FROM dbo.UserSupervisors WHERE UserId='worker' AND SupervisorId='reviewer'")).length);
  const input={sellerScope:'ALL_ASSIGNED',versionId:draft.id,calendarId:calendar.id,calendarRevision:calendar.revision,
   frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,startDate:addDays(localDate(time,'Asia/Kolkata'),2),
   graceMinutes:60,reason:'RS24 approved recurring specialist acceptance',
   taskRule:{name:'RS24 '+profile,trigger:profile==='OOS_REPLENISHMENT'?'OPEN_OOS':'SCHEDULED'},
   ...(reportSettings?{reportSettings}:{})};
  assert.equal((await schedules.status(manager)).portfolioSupported,true);
  await assert.rejects(schedules.preview({actorId:'worker',input}),{status:403});
  await assert.rejects(schedules.preview({...manager,input:{...input,sellerIds:['s1']}}),{status:400});
  const preview=await schedules.preview({...manager,input});
  assert.equal(preview.profileKey,profile);
  for(const field of ['sellerIds','assigneeId','reviewerId','endDate'])assert.equal(Object.hasOwn(preview.config,field),false);
  const body={...manager,requestId:requestId(),expectedRevision:0,input:preview.config,previewHash:preview.previewHash};
  const plan=await schedules.create(body);
  assert.equal((await schedules.create(body)).id,plan.id);
  await assert.rejects(schedules.preview({...manager,input}),{status:409});
  const newSeller='rs24-'+randomUUID().replaceAll('-','').slice(0,18);
  await q("INSERT dbo.Sellers(Id,Name,Marketplace,IsActive) VALUES(@id,N'RS24 unowned seller','amazon.in',1)",{id:newSeller});
  const expected=(await rows("SELECT Id FROM dbo.Sellers s WHERE s.IsActive=1 AND "+security.marketplaceSql('s')+"='amazon.in' ORDER BY s.Id")).map(x=>x.Id);
  assert.equal(expected.length,preview.sellerCount+1);
  time=new Date(preview.slots[0].atUtc);
  assert.equal((await schedules.runPortfolioOnce()).planned,true);
  for(let i=0;i<100;i++){const result=await schedules.runPortfolioOnce();if(!result.processed)break;}
  const history=await schedules.detail({...manager,planId:plan.id});
  assert.equal(history.slots.length,1);
  const run=history.slots[0];
  assert.equal(run.state,'COMPLETE',JSON.stringify(history.work));
  assert.equal(history.workPagination.total,expected.length);
  assert.deepEqual(history.work.map(s=>s.sellerId).sort(),expected.sort());
  const work=history.work.find(s=>s.sellerId==='s1');
  assert.equal(work.state,'ASSIGNED',JSON.stringify(history.work));
  assert.ok(work.taskId);
  const blocked=history.work.find(s=>s.sellerId===newSeller);
  assert.equal(blocked.state,'BLOCKED');
  assert.equal(blocked.taskId,null);
  const assigned=history.work.filter(s=>s.state==='ASSIGNED');
  for(const taskId of [...new Set(assigned.map(s=>s.taskId))]){
   const task=(await rows('SELECT Id,AssignedTo,ReviewerId,Status,ReplacementVersionId FROM dbo.PemsTaskInstances WHERE Id=@id',{id:taskId}))[0];
   assert.deepEqual([task.Status,task.ReplacementVersionId],['ASSIGNED',draft.id]);
   assert.notEqual(task.AssignedTo,task.ReviewerId);
   const occurrence=await rows('SELECT OccurrenceKey,VersionId FROM dbo.PemsTaskOccurrenceIdentities WHERE TaskInstanceId=@id',{id:taskId});
   assert.equal(occurrence.length,1);
   assert.match(occurrence[0].OccurrenceKey,/^portfolio:/);
   assert.equal(occurrence[0].VersionId,draft.id);
   const brands=await rows('SELECT SellerId FROM dbo.PemsTaskBrands WHERE TaskInstanceId=@id ORDER BY SellerId',{id:taskId});
   assert.deepEqual(brands.map(s=>s.SellerId),assigned.filter(s=>s.taskId===taskId).map(s=>s.sellerId).sort());
   if(taskId===work.taskId)assert.deepEqual([task.AssignedTo,task.ReviewerId],['worker','reviewer']);
  }
  // Drive the actual generated assignment through the specialist execution API,
  // never through a substitute fixture task or a legacy operational endpoint.
  const profileMeta=require('../services/tasks/r14OperationsPolicy').profiles.find(p=>p.profileKey===profile);
  const factories={
   R5:['r5BuyBoxService','makeBuyBoxR5'],R6:['r6OosService','makeOosR6'],R7:['r7AspService','makeAspR7'],
   R8:['r8CasesCommunicationsService','makeR8'],R9:['r9DfService','makeDfR9'],
   R10:['r10PoService','makePoR10'],R11:['r11ListingService','makeListingR11'],
   R12:['r12PerformanceService','makePerformanceR12'],R13:['r13ReportService','makeReportR13']
  };
  const [file,factory]=factories[profileMeta.phase];
  const executor=require('../services/tasks/'+file)[factory](scoped);
  const taskRow=(await rows('SELECT ReplacementRevision FROM dbo.PemsTaskInstances WHERE Id=@id',{id:work.taskId}))[0];
  const accept={actorId:'worker',taskId:work.taskId,requestId:requestId(),expectedRevision:taskRow.ReplacementRevision,action:'ACCEPT'};
  await assert.rejects(executor.command({...accept,actorId:'reviewer'}),{status:403});
  const accepted=await executor.command(accept);
  assert.equal(accepted.status,'ACCEPTED');
  assert.equal((await executor.command(accept)).revision,accepted.revision);
  const start={...accept,requestId:requestId(),expectedRevision:accepted.revision,action:'START'};
  const started=await executor.command(start);
  assert.equal(started.status,'IN_PROGRESS');
  assert.equal((await executor.command(start)).revision,started.revision);
  assert.equal((await rows('SELECT Status FROM dbo.PemsTaskInstances WHERE Id=@id',{id:work.taskId}))[0].Status,'IN_PROGRESS');
  if(exerciseLifecycle)await exerciseLifecycle({executor,taskId:work.taskId,revision:started.revision,requestId,now:()=>new Date(time),advanceMinutes:minutes=>{time=new Date(time.getTime()+minutes*60000);},rows});
  await assert.rejects(schedules.detail({actorId:'worker',planId:plan.id}),{status:403});
  assert.equal((await schedules.runPortfolioOnce()).processed,false);
  const stopped=await schedules.stop({...manager,planId:plan.id,requestId:requestId(),expectedRevision:0,reason:'Finish RS24 specialist acceptance'});
  assert.equal(stopped.state,'STOPPED');
  time=new Date(preview.slots[1].atUtc);
  assert.equal((await schedules.runPortfolioOnce()).processed,false);
  const after=await schedules.detail({...manager,planId:plan.id});
  assert.equal(after.state,'STOPPED');
  assert.equal(after.slots.length,1);
  assert.equal(after.work.find(s=>s.sellerId==='s1').taskId,work.taskId);
  return {profile,taskId:work.taskId,runId:run.id};
 }finally{
  if(oldCalendar===undefined)delete process.env.TASKS_R4_CALENDAR_ENABLED;
  else process.env.TASKS_R4_CALENDAR_ENABLED=oldCalendar;
 }
}
// Drive the generated assignment through submission and independent rework.
 // The profile callback records new actual fixture evidence using its own specialist API.
async function exerciseGeneratedLifecycle(context, recordEvidence) {
 const {executor,taskId,requestId,rows}=context;
 let revision=context.revision;
 const base=()=>({actorId:'worker',taskId,requestId:requestId(),expectedRevision:revision});
 const write=async(method,fields)=>{
  const command={...base(),...fields},result=await executor[method](command);
  revision=result.revision;
  const replay=await executor[method](command);
  assert.equal(replay.revision,revision);
  return result;
 };
 const command=action=>write('command',{action});
 await recordEvidence({write,base,round:1});
 const first=await command('SUBMIT');
 assert.equal(first.status,'SUBMITTED');
 const review={...base(),submissionId:first.submissionId,decision:'RETURN_REWORK',feedback:'Review the actual source again and record the corrected evidence'};
 await assert.rejects(executor.review(review),{status:403});
 const returned=await executor.review({...review,actorId:'reviewer'});
 assert.equal(returned.status,'REWORK');
 assert.equal((await executor.review({...review,actorId:'reviewer'})).revision,returned.revision);
 revision=returned.revision;
 await command('RESTART_REWORK');
 await assert.rejects(executor.command({...base(),action:'SUBMIT'}),e=>[400,409].includes(e.status));
 await recordEvidence({write,base,round:2,first});
 const second=await command('SUBMIT');
 assert.equal(second.status,'SUBMITTED');
 assert.notEqual(first.submissionId,second.submissionId);
 const approval={...base(),actorId:'reviewer',submissionId:second.submissionId,decision:'APPROVE_WORK'};
 await assert.rejects(executor.review({...approval,submissionId:first.submissionId}),{status:409});
 await assert.rejects(executor.review({...approval,actorId:'worker'}),{status:403});
 const approved=await executor.review(approval);
 assert.equal(approved.status,'APPROVED');
 assert.equal((await executor.review(approval)).revision,approved.revision);
 const [saved]=await rows('SELECT Status,ReplacementRevision,AssignedTo,ReviewerId FROM dbo.PemsTaskInstances WHERE Id=@id',{id:taskId});
 assert.deepEqual([saved.Status,saved.ReplacementRevision,saved.AssignedTo,saved.ReviewerId],['APPROVED',approved.revision,'worker','reviewer']);
 return {first,second,approved};
}
module.exports={acceptPortfolio,exerciseGeneratedLifecycle};
