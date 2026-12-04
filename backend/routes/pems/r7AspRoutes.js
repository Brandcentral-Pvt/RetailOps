'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const service=require('../../services/tasks/r7AspService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const view=requirePermission('tasks_view');
const execute=requirePermission('tasks_execute');
const approve=requirePermission('tasks_approve');
const manage=requirePermission('tasks_manage');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const only=(data,allowed)=>{
  if(!data||typeof data!=='object'||Array.isArray(data)||
    Object.keys(data).some(k=>!allowed.includes(k))||
    Buffer.byteLength(JSON.stringify(data),'utf8')>180000)
    throw invalid('Unexpected or oversized ASP input fields.');
  return data;
};
const params=(req,keys)=>only(req.query||{},keys);
const positive=(value,fallback)=>{
  if(value===undefined)return fallback;
  if(typeof value!=='string'||!/^[1-9]\d{0,5}$/.test(value))
    throw invalid('Use positive ASP page and limit.');
  return Number(value);
};
const run=fn=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
    return res.json({success:true,data:await fn(req,actorId)});
  }catch(err){
    const e=normalizeError(err);
    const known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,
      code:known?e.code:'TASKS_R7_UNAVAILABLE',
      error:status===500?'ASP reconciliation is temporarily unavailable.':e.message});
  }
};
router.get('/status',view,run((req,actorId)=>{
  params(req,[]);return service.status({actorId});
}));
router.get('/templates/:versionId/policy',view,manage,run((req,actorId)=>{
  params(req,[]);return service.publishedPolicy({actorId,versionId:req.params.versionId});
}));
router.post('/templates/:versionId/publish',view,manage,run((req,actorId)=>{
  const data=only(req.body,['requestId','expectedRevision','pricing']);
  return service.publish({actorId,versionId:req.params.versionId,...data});
}));
router.post('/templates/:versionId/baselines',view,manage,run((req,actorId)=>{
  const data=only(req.body,['requestId','expectedRevision','rows']);
  return service.importBaseline({actorId,versionId:req.params.versionId,...data});
}));
router.post('/assignments',view,manage,run((req,actorId)=>{
  const data=only(req.body,['requestId','expectedRevision','versionId',
    'assigneeId','reviewerId','sellerIds','dueAtUtc']);
  return service.assign({actorId,...data});
}));
router.get('/tasks',view,run((req,actorId)=>{
  const q=params(req,['mode','page','limit']);
  return service.list({actorId,mode:q.mode||'employee',
    page:positive(q.page,1),limit:positive(q.limit,25)});
}));
router.get('/tasks/:taskId',view,run((req,actorId)=>{
  const q=params(req,['page','limit','sellerId']);
  return service.workspace({actorId,taskId:req.params.taskId,
    page:positive(q.page,1),limit:positive(q.limit,50),sellerId:q.sellerId||''});
}));
router.get('/tasks/:taskId/sealed-sheet',view,run((req,actorId)=>{
  params(req,[]);return service.sealedSheet({actorId,taskId:req.params.taskId});
}));
router.post('/tasks/:taskId/observations',view,execute,run((req,actorId)=>{
  const d=only(req.body,['requestId','expectedRevision','observation']);
  return service.observe({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/commands',view,execute,run((req,actorId)=>{
  const d=only(req.body,['requestId','expectedRevision','action']);
  return service.command({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/reviews',view,approve,run((req,actorId)=>{
  const d=only(req.body,['requestId','expectedRevision','submissionId','decisions']);
  return service.review({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/handoffs',view,manage,run((req,actorId)=>{
  const d=only(req.body,['requestId','expectedRevision','itemId','ownerId',
    'recipientName','externalReference','proposedCorrection','dueAtUtc','reason']);
  return service.createHandoff({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/handoffs/:handoffId/report',view,execute,run((req,actorId)=>{
  const d=only(req.body,['requestId','expectedRevision','receiptId','note']);
  return service.vendorReport({actorId,taskId:req.params.taskId,
    handoffId:req.params.handoffId,...d});
}));
router.post('/tasks/:taskId/handoffs/:handoffId/recheck',view,execute,run((req,actorId)=>{
  const d=only(req.body,['requestId','expectedRevision','observation']);
  return service.recheck({actorId,taskId:req.params.taskId,
    handoffId:req.params.handoffId,...d});
}));
module.exports=router;
