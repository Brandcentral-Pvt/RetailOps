'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');
const router = require('express').Router();
const { auth, requirePermission } = require('../../middleware/auth');
const management = require('../../services/tasks/managementR4');
const calendars = require('../../services/tasks/r4BusinessCalendars');
const { invalid, normalizeError } = require('../../services/tasks/corePersistence');

router.use((req,res,next) => { res.set('Cache-Control','private, no-store'); next(); },auth);
const view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute');
const review=requirePermission('tasks_approve'),manage=requirePermission('tasks_manage');
const run=handler=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
    return res.json({success:true,data:await handler(req,actorId)});
  }catch(error){
    const e=normalizeError(error);
    const known=typeof e.code==='string' &&
      (e.code.startsWith('TASKS_')||e.code.startsWith('TASK_FOUNDATION_'));
    const status=known&&[400,401,403,404,409,410,413,415,422,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,code:status===500?'TASKS_R4_UNAVAILABLE':e.code,
      error:status===500?'Management work is unavailable.':e.message});
  }
};
const strict=(value,keys)=> {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(x=>!keys.includes(x))
     ||Buffer.byteLength(JSON.stringify(value),'utf8')>800000)throw invalid('Unsupported or oversized R4 request.');
  return value;
};
const query=(req,keys)=>strict(req.query||{},keys);
const page=(value,fallback)=>value===undefined?fallback:typeof value==='string'&&/^[1-9]\d{0,5}$/.test(value)?Number(value):(()=>{throw invalid('Invalid page size.');})();
router.get('/status',view,run((req,actorId)=>{query(req,[]);return management.status({actorId});}));
router.get('/calendars/status',manage,run((req,actorId)=>{query(req,[]);return calendars.status({actorId});}));
router.get('/calendars',manage,run((req,actorId)=>{
  const q=query(req,['page','limit']);
  return calendars.list({actorId,page:page(q.page,1),limit:page(q.limit,25)});
}));
router.post('/calendars/preview',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['calendarId','policy','startDate','days','groupKey']);
  return calendars.preview({actorId,...b});
}));
router.post('/calendars',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','definition']);
  return calendars.create({actorId,...b});
}));
router.get('/calendars/:calendarId',manage,run((req,actorId)=>{
  query(req,[]);return calendars.get({actorId,calendarId:req.params.calendarId});
}));
router.get('/calendars/:calendarId/versions',manage,run((req,actorId)=>{
  const q=query(req,['page','limit']);
  return calendars.versions({actorId,calendarId:req.params.calendarId,
    page:page(q.page,1),limit:page(q.limit,25)});
}));
router.put('/calendars/:calendarId',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','definition']);
  return calendars.revise({actorId,calendarId:req.params.calendarId,...b});
}));

router.post('/templates/:templateId/versions/:versionId/publish',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision']);
  return management.publish({actorId,templateId:req.params.templateId,versionId:req.params.versionId,...b});
}));
router.post('/assignments',manage,run((req,actorId)=>{
  query(req,[]);
  const b=strict(req.body,['requestId','expectedRevision','versionId','assigneeId','reviewerId','sellerIds','dueAtUtc','category','objective','successCriteria','deliverableKind','deliverableLabel','minimumEvidence']);
  return management.assign({actorId,...b});
}));
router.get('/tasks',view,run((req,actorId)=>{
  const q=query(req,['mode','page','limit']);
  return management.list({actorId,mode:q.mode||'employee',page:page(q.page,1),limit:page(q.limit,25)});
}));
router.get('/handoffs/inbox',view,execute,run((req,actorId)=>{
  const q=query(req,['limit']);return management.handoffInbox({
    actorId,limit:q.limit===undefined?50:page(q.limit,50),
  });
}));
router.get('/tasks/:taskId/eligible-people',view,execute,run((req,actorId)=>{
  const q=query(req,['search','limit']);
  return management.eligibleHandoffPeople({actorId,taskId:req.params.taskId,
    search:q.search||'',limit:q.limit===undefined?50:page(q.limit,50)});
}));
router.get('/tasks/:taskId/handoffs',view,run((req,actorId)=>{
  const q=query(req,['page','limit']);
  return management.listHandoffs({actorId,taskId:req.params.taskId,
    page:page(q.page,1),limit:page(q.limit,25)});
}));
router.post('/tasks/:taskId/handoffs',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','handoff']);
  const h=strict(b.handoff,['itemId','requestedAction','recipient','ownerId','dueAtUtc','nextAction','reason']);
  return management.requestHandoff({actorId,requestId:b.requestId,expectedRevision:b.expectedRevision,
    handoff:{...h,taskId:req.params.taskId}});
}));
router.post('/handoffs/:handoffId/transitions',view,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','toState','result','reason','nextAction','dueAtUtc']);
  return management.transitionHandoff({actorId,handoffId:req.params.handoffId,...b});
}));
router.get('/tasks/:taskId',view,run((req,actorId)=>{
  query(req,[]);return management.detail({actorId,taskId:req.params.taskId});
}));
router.post('/tasks/:taskId/commands',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','action','output','blocker']);
  return management.command({actorId,taskId:req.params.taskId,...b});
}));
router.post('/tasks/:taskId/evidence',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','file']);
  return management.addEvidence({actorId,taskId:req.params.taskId,...b});
}));
router.post('/tasks/:taskId/reviews',view,review,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','submissionId','decision','feedback']);
  return management.review({actorId,taskId:req.params.taskId,...b});
}));
router.get('/tasks/:taskId/evidence/:evidenceId',view,async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);query(req,[]);
    const f=await management.evidence({actorId,taskId:req.params.taskId,evidenceId:req.params.evidenceId});
    res.set('X-Content-Type-Options','nosniff');
    res.set('Content-Type',f.mime);
    res.set('Content-Disposition','attachment; filename="'+String(f.name).replace(/[^A-Za-z0-9_. -]/g,'_')+'"');
    return res.send(f.bytes);
  }catch(e){
    const err=normalizeError(e),known=String(err.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,413,415,503].includes(err.status)?err.status:500;
    return res.status(status).json({success:false,code:known?err.code:'TASKS_EVIDENCE_UNAVAILABLE',error:status===500?'Evidence unavailable.':err.message});
  }
});
module.exports=router;
