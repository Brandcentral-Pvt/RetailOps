'use strict';

const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const service=require('../../services/tasks/r6LegacyReconciliationService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');

const view=requirePermission('tasks_view');
const approve=requirePermission('tasks_approve');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const strictly=(data,keys)=>{
  if(!data||typeof data!=='object'||Array.isArray(data)||
    Object.keys(data).some(k=>!keys.includes(k))||
    Buffer.byteLength(JSON.stringify(data),'utf8')>32000)
    throw invalid('Unsupported or oversized R6 reconciliation request.');
  return data;
};
const positive=(v,defaultValue)=>{
  if(v===undefined)return defaultValue;
  if(typeof v!=='string'||!/^[1-9]\d{0,4}$/.test(v))
    throw invalid('Invalid reconciliation page or limit.');
  return Number(v);
};
const run=fn=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    return res.json({success:true,data:await fn(req,actorId)});
  }catch(err){
    const e=normalizeError(err),known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,
      code:known?e.code:'TASKS_R6_RECONCILIATION_UNAVAILABLE',
      error:status===500?'OOS reconciliation is currently unavailable.':e.message});
  }
};
router.get('/status',view,run((req,actorId)=>{
  strictly(req.query||{},[]);
  return service.status({actorId});
}));
router.get('/tasks/:taskId/preview',view,run((req,actorId)=>{
  const q=strictly(req.query||{},['page','limit']);
  return service.preview({actorId,taskId:req.params.taskId,
    page:positive(q.page,1),limit:positive(q.limit,25)});
}));
router.get('/tasks/:taskId/preflight',view,run((req,actorId)=>{
  strictly(req.query||{},[]);
  return service.preflight({actorId,taskId:req.params.taskId});
}));
router.post('/tasks/:taskId/reviews',view,approve,run((req,actorId)=>{
  const body=strictly(req.body,['requestId','expectedRevision','review']);
  return service.review({actorId,taskId:req.params.taskId,...body});
}));
module.exports=router;
