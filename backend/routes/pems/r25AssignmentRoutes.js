'use strict';
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/taskDetailService');
const {validateRequest,boundedPage}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const strict=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw invalid('Unexpected assignment fields.');return v;};
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const view=requirePermission('tasks_view'),manage=requirePermission('tasks_manage');
const run=fn=>async(req,res)=>{
 try{const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
  validateRequest(req);return res.json({success:true,data:await fn(req,actorId)});
 }catch(cause){const e=normalizeError(cause),known=String(e?.code||'').startsWith('TASK'),status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
  return res.status(status).json({success:false,code:known?e.code:'TASKS_R25_UNAVAILABLE',error:status===500?'Assignment management unavailable.':e.message});}
};
router.get('/teams',view,manage,run((req,actorId)=>{const q=strict(req.query||{},['page','limit','search']);return svc.teams({actorId,page:q.page?boundedPage(q.page,100000):1,limit:q.limit?boundedPage(q.limit,100):25,search:q.search||''});}));
router.get('/tasks/:taskId/options',view,manage,run((req,actorId)=>{strict(req.query||{},[]);return svc.options({actorId,taskId:req.params.taskId});}));
router.get('/tasks/:taskId/history',view,manage,run((req,actorId)=>{strict(req.query||{},[]);return svc.history({actorId,taskId:req.params.taskId,mode:'management'});}));
router.post('/tasks/:taskId/change',view,manage,run((req,actorId)=>{const b=strict(req.body,['requestId','expectedRevision','action','assigneeId','reviewerId','reason']);return svc.change({actorId,taskId:req.params.taskId,...b});}));
router.get('/availability/:userId',view,manage,run((req,actorId)=>{strict(req.query||{},[]);return svc.availability({actorId,userId:req.params.userId});}));
router.post('/availability/:userId',view,manage,run((req,actorId)=>{const b=strict(req.body,['requestId','expectedRevision','untilUtc','reason']);return svc.setAvailability({actorId,userId:req.params.userId,...b});}));
module.exports=router;
