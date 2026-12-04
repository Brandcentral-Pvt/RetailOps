'use strict';
const express=require('express');
const {validateRequest}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
function makeRouter({svc=require('../../services/tasks/taskDetailService'),auth=require('../../middleware/auth').auth,requirePermission=require('../../middleware/auth').requirePermission}={}){
 const router=express.Router(),view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute');
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
 const run=fn=>async(req,res)=>{try{
  const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
  validateRequest(req);return res.json({success:true,data:await fn(req,actorId)});
 }catch(cause){const e=normalizeError(cause),known=String(e?.code||'').startsWith('TASK'),status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
  return res.status(status).json({success:false,code:known?e.code:'TASKS_DETAIL_UNAVAILABLE',error:status===500?'Task details unavailable.':e.message});}};
 router.get('/tasks/:taskId',view,run((req,actorId)=>{
  const q=req.query||{};if(Object.keys(q).some(k=>k!=='mode'))throw invalid('Unexpected task detail query.');
  return svc.detail({actorId,taskId:req.params.taskId,mode:q.mode||'employee'});
 }));
 router.post('/tasks/:taskId/activities',view,execute,run((req,actorId)=>{
  const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['requestId','expectedRevision','activityKey','taskRevision','status','note','result'].includes(k)))throw invalid('Unexpected activity update fields.');
  return svc.saveActivity({actorId,taskId:req.params.taskId,...b});
 }));
 return router;
}
module.exports=makeRouter();module.exports.makeRouter=makeRouter;
