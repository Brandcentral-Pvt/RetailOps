'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');

const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const service=require('../../services/tasks/r6OosService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute'),
  approve=requirePermission('tasks_approve'),manage=requirePermission('tasks_manage');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const strict=(data,keys)=>{
  if(!data||typeof data!=='object'||Array.isArray(data)||
    Object.keys(data).some(k=>!keys.includes(k))||
    Buffer.byteLength(JSON.stringify(data),'utf8')>200000)
    throw invalid('Unsupported or oversized OOS request.');
  return data;
};
const q=(req,keys)=>strict(req.query||{},keys);
const n=(v,fallback)=>{
  if(v===undefined)return fallback;
  if(typeof v!=='string'||!/^[1-9]\d{0,5}$/.test(v))
    throw invalid('Invalid paging parameter.');
  return Number(v);
};
const run=callback=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Login is required.'});
    validateRequest(req);
    return res.json({success:true,data:await callback(req,actorId)});
  }catch(err){
    const e=normalizeError(err),known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,
      code:known?e.code:'TASKS_R6_UNAVAILABLE',
      error:status===500?'OOS execution is temporarily unavailable.':e.message});
  }
};
router.get('/status',view,run((req,actorId)=>{
  q(req,[]);
  return service.status({actorId});
}));
router.get('/templates/:versionId/policy',view,manage,run((req,actorId)=>{
  q(req,[]);
  return service.publishedPolicy({actorId,versionId:req.params.versionId});
}));
router.post('/templates/:versionId/publish',view,manage,run((req,actorId)=>{
  const body=strict(req.body,['requestId','expectedRevision','verification']);
  return service.publish({actorId,versionId:req.params.versionId,...body});
}));
router.post('/assignments',view,manage,run((req,actorId)=>{
  return service.assign({actorId,
    ...strict(req.body,['requestId','expectedRevision','versionId','assigneeId',
      'reviewerId','sellerIds','dueAtUtc'])});
}));
router.get('/escalations',view,run((req,actorId)=>{
  const query=q(req,['mode','page','limit']);
  return service.escalationQueue({actorId,mode:query.mode||'review',
    page:n(query.page,1),limit:n(query.limit,25)});
}));
router.get('/tasks',view,run((req,actorId)=>{
  const query=q(req,['mode','page','limit']);
  return service.list({actorId,mode:query.mode||'employee',page:n(query.page,1),limit:n(query.limit,25)});
}));
router.get('/tasks/:taskId',view,run((req,actorId)=>{
  const query=q(req,['page','limit','sellerId']);
  return service.detail({actorId,taskId:req.params.taskId,
    page:n(query.page,1),limit:n(query.limit,50),sellerId:query.sellerId||''});
}));
router.post('/tasks/:taskId/actions',view,execute,run((req,actorId)=>{
  const body=strict(req.body,['requestId','expectedRevision','item']);
  return service.recordAction({actorId,taskId:req.params.taskId,...body});
}));
router.post('/tasks/:taskId/commands',view,execute,run((req,actorId)=>{
  const body=strict(req.body,['requestId','expectedRevision','action','monitoringNote']);
  return service.command({actorId,taskId:req.params.taskId,...body});
}));
router.post('/tasks/:taskId/reviews',view,approve,run((req,actorId)=>{
  const body=strict(req.body,['requestId','expectedRevision','submissionId','decision','feedback']);
  return service.review({actorId,taskId:req.params.taskId,...body});
}));
module.exports=router;
