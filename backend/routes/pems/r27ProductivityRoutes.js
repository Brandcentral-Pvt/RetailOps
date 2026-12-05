'use strict';
const {validateRequest,boundedPage}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
function makeRouter({svc=require('../../services/tasks/r14OperationsService'),auth=require('../../middleware/auth').auth,requirePermission=require('../../middleware/auth').requirePermission}={}){
 const router=require('express').Router();
 router.use(auth,requirePermission('tasks_view'));
 function filters(req){
  const q=req.query||{},allowed=['mode','from','to','profile','groupBy','page','limit'];
  if(Object.keys(q).some(k=>!allowed.includes(k)||typeof q[k]!=='string'))throw invalid('Invalid task performance query.');
  const result={...q};
  for(const key of ['page','limit'])if(result[key]!==undefined)result[key]=boundedPage(result[key],key==='page'?100000:100);
  return result;
 }
 const run=handler=>async(req,res)=>{
  try{
   const actorId=req.user?.Id||req.user?.id;
   if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
   validateRequest(req);
   return res.json({success:true,data:await handler({actorId,...filters(req)})});
  }catch(cause){
   const e=normalizeError(cause),known=String(e.code||'').startsWith('TASK');
   const status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
   return res.status(status).json({success:false,code:known?e.code:'TASKS_R27_UNAVAILABLE',error:status===500?'Task performance is temporarily unavailable.':e.message});
  }
 };
 router.get('/overview',run(args=>svc.productivity(args)));
 router.get('/export',requirePermission('tasks_manage'),run(args=>svc.exportProductivity(args)));
 return router;
}
module.exports=makeRouter();
module.exports.makeRouter=makeRouter;
