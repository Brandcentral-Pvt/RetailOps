'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');

const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const service=require('../../services/tasks/r5BuyBoxService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute');
const approve=requirePermission('tasks_approve'),manage=requirePermission('tasks_manage');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const strict=(data,keys)=>{
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(x=>!keys.includes(x))
    ||Buffer.byteLength(JSON.stringify(data),'utf8')>200000)throw invalid('Unsupported or oversized Buy Box request.');
  return data;
};
const query=(req,keys)=>strict(req.query||{},keys);
const positive=(value,fallback)=>value===undefined?fallback:
  typeof value==='string'&&/^[1-9]\d{0,5}$/.test(value)?Number(value):(()=>{throw invalid('Invalid pagination value.');})();
const run=callback=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
    return res.json({success:true,data:await callback(req,actorId)});
  }catch(err){
    const e=normalizeError(err);
    const known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,
      code:status===500?'TASKS_R5_UNAVAILABLE':e.code,
      error:status===500?'Buy Box monitoring is unavailable.':e.message});
  }
};
router.get('/status',view,run((req,actorId)=>{
  query(req,[]);return service.status({actorId});
}));
router.get('/templates/:versionId/policy',manage,run((req,actorId)=>{
  query(req,[]);return service.publishedPolicy({actorId,versionId:req.params.versionId});
}));
router.post('/templates/:versionId/publish',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','verification']);
  return service.publish({actorId,versionId:req.params.versionId,...b});
}));
router.post('/assignments',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,
    ['requestId','expectedRevision','versionId','assigneeId','reviewerId','sellerIds','dueAtUtc']);
  return service.assign({actorId,...b});
}));
router.get('/tasks',view,run((req,actorId)=>{
  const q=query(req,['mode','page','limit']);
  return service.list({actorId,mode:q.mode||'employee',page:positive(q.page,1),limit:positive(q.limit,25)});
}));
router.get('/tasks/:taskId',view,run((req,actorId)=>{
  const q=query(req,['page','limit','outcome','sellerId']);
  return service.workspace({actorId,taskId:req.params.taskId,...q,page:positive(q.page,1),limit:positive(q.limit,50)});
}));
router.get('/tasks/:taskId/items/:itemId',view,run((req,actorId)=>{
  query(req,[]);return service.itemHistory({actorId,taskId:req.params.taskId,itemId:req.params.itemId});
}));
router.post('/tasks/:taskId/actions',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','item']);
  return service.action({actorId,taskId:req.params.taskId,...b});
}));
router.post('/tasks/:taskId/commands',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','action']);
  return service.command({actorId,taskId:req.params.taskId,...b});
}));
router.post('/tasks/:taskId/reviews',view,approve,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,
    ['requestId','expectedRevision','submissionId','decision','feedback']);
  return service.review({actorId,taskId:req.params.taskId,...b});
}));
router.get('/tasks/:taskId/export',view,async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
    query(req,['outcome','sellerId','format']);
    const format = String(req.query.format||'csv').toLowerCase();
    const result=await service.exportWorkspace({actorId,taskId:req.params.taskId,outcome:req.query.outcome,sellerId:req.query.sellerId,format});
    if(format==='json'){
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.setHeader('Content-Disposition',`attachment; filename="buybox-${req.params.taskId}.json"`);
      return res.send(JSON.stringify(result.data||[],null,2));
    }
    const csv=typeof result?.data==='string'?result.data:'';
    res.setHeader('Content-Type','text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',`attachment; filename="buybox-${req.params.taskId}.csv"`);
    return res.send(csv);
  }catch(err){
    const e=normalizeError(err);
    const known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,
      code:status===500?'TASKS_R5_UNAVAILABLE':e.code,
      error:status===500?'Buy Box monitoring is unavailable.':e.message});
  }
});
// Deliberately NO HTTP endpoint that can assert trusted Featured Offer proof.
// Only an explicitly approved, server-held provider adapter may generate it.
module.exports=router;
