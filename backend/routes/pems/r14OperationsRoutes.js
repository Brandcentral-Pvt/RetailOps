'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
function makeRouter({svc=require('../../services/tasks/r14OperationsService'),auth=require('../../middleware/auth').auth,requirePermission=require('../../middleware/auth').requirePermission}={}){
const router=require('express').Router();
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth,requirePermission('tasks_view'));
const run=fn=>async(req,res)=>{
 try{
   const actorId=req.user?.Id||req.user?.id;
   if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
   return res.json({success:true,data:await fn(req,actorId)});
 }catch(e){
   const err=normalizeError(e),known=String(err.code||'').startsWith('TASK');
   const status=known&&[400,401,403,404,409,410,413,415,503].includes(err.status)?err.status:500;
   return res.status(status).json({success:false,code:known?err.code:'TASKS_R14_UNAVAILABLE',error:status===500?'Operational console source is temporarily unavailable.':err.message});
 }
};
function filters(req){
 const q=req.query||{},allowed=['mode','profile','bucket','queue','search','sellerId','page','limit','actionPage','actionLimit','section'];
 if(Object.keys(q).some(k=>!allowed.includes(k)||typeof q[k]!=='string'))throw invalid('Invalid operational query.');
 const out={...q};
 for(const k of ['page','limit','actionPage','actionLimit'])if(out[k]!==undefined){
   if(!/^[1-9]\d{0,5}$/.test(out[k]))throw invalid('Invalid bounded page.');
   out[k]=Number(out[k]);
 }return out;
}
router.get('/status',run((req,actorId)=>{if(Object.keys(req.query||{}).length)throw invalid('Unexpected status query.');return svc.status({actorId});}));
router.get('/overview',run((req,actorId)=>svc.overview({actorId,...filters(req)})));
router.get('/export',requirePermission('tasks_manage'),run((req,actorId)=>svc.exportWorkload({actorId,...filters(req)})));
return router;
}
module.exports=makeRouter();
module.exports.makeRouter=makeRouter;
