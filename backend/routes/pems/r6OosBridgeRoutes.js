'use strict';

const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const bridge=require('../../services/tasks/r6LegacyOosBridge');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');

router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const view=requirePermission('tasks_view');
const limited=(value,fallback)=>{
  if(value===undefined)return fallback;
  if(typeof value!=='string'||!/^[1-9]\d{0,4}$/.test(value))throw invalid('Invalid page or limit.');
  return Number(value);
};
const run=fn=>async(req,res)=>{
  try {
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    return res.json({success:true,data:await fn(req,actorId)});
  } catch(err) {
    const e=normalizeError(err),known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,code:known?e.code:'TASKS_R6_READ_UNAVAILABLE',
      error:status===500?'The continuity view is currently unavailable.':e.message});
  }
};
router.get('/status',view,run((req,actorId)=>{
  if(Object.keys(req.query||{}).length)throw invalid('Unsupported OOS continuity status query.');
  return bridge.status({actorId});
}));
router.get('/tasks/:taskId/continuity',view,run((req,actorId)=>{
  if(Object.keys(req.query||{}).some(k=>!['page','limit'].includes(k)))
    throw invalid('Unsupported OOS continuity query.');
  return bridge.continuity({actorId,taskId:req.params.taskId,
    page:limited(req.query.page,1),limit:limited(req.query.limit,25)});
}));
module.exports=router;
