'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/r12PerformanceService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const view=requirePermission('tasks_view');
const execute=requirePermission('tasks_execute');
const approve=requirePermission('tasks_approve');
const manage=requirePermission('tasks_manage');
router.use((req,res,next)=>{
 res.set('Cache-Control','private, no-store');next();
},auth);
const strict=(data,keys)=>{
 if(!data||typeof data!=='object'||Array.isArray(data)||
   Object.keys(data).some(k=>!keys.includes(k))||
   Buffer.byteLength(JSON.stringify(data),'utf8')>400000)
   throw invalid('Unsupported or oversized Performance source command.');
 return data;
};
const query=(req,keys)=>strict(req.query||{},keys);
const positive=(value,def)=>{
 if(value===undefined)return def;
 if(typeof value!=='string'||!/^[1-9]\d{0,5}$/.test(value))
   throw invalid('Use bounded Performance page and limit.');
 return Number(value);
};
const run=fn=>async(req,res)=>{
 try{
   const actorId=req.user?.Id||req.user?.id;
   if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
   return res.json({success:true,data:await fn(req,actorId)});
 }catch(e){
   const err=normalizeError(e);
   const known=String(err.code||'').startsWith('TASK');
   const status=known&&[400,401,403,404,409,410,413,415,503].includes(err.status)?err.status:500;
   return res.status(status).json({success:false,
     code:known?err.code:'TASKS_R12_UNAVAILABLE',
     error:status===500?'Performance order processing is temporarily unavailable.':err.message});
 }
};
router.get('/status',view,run((req,actorId)=>{
 query(req,[]);return svc.status({actorId});
}));
router.get('/templates/:versionId/policy',view,manage,run((req,actorId)=>{
 query(req,[]);return svc.publishedPolicy({actorId,versionId:req.params.versionId});
}));
router.post('/templates/:versionId/publish',view,manage,run((req,actorId)=>{
 const d=strict(req.body,['requestId','expectedRevision','processing']);
 return svc.publish({actorId,versionId:req.params.versionId,...d});
}));
router.post('/assignments',view,manage,run((req,actorId)=>{
 const d=strict(req.body,['requestId','expectedRevision','versionId',
   'assigneeId','reviewerId','sellerIds','dueAtUtc']);
 return svc.assign({actorId,...d});
}));
router.get('/tasks',view,run((req,actorId)=>{
 const q=query(req,['mode','page','limit']);
 return svc.list({actorId,mode:q.mode||'employee',
   page:positive(q.page,1),limit:positive(q.limit,25)});
}));
router.get('/tasks/:taskId',view,run((req,actorId)=>{
 const q=query(req,['snapshotId','page','limit','filter','sellerId','search','sealed']);
 if(q.sealed!==undefined&&!['true','false'].includes(q.sealed))throw invalid('Invalid sealed review flag.');
 return svc.workspace({actorId,taskId:req.params.taskId,snapshotId:q.snapshotId||null,page:positive(q.page,1),limit:positive(q.limit,25),filter:q.filter||'ALL',sellerId:q.sellerId||'',search:q.search||'',sealed:q.sealed==='true'});
}));
router.post('/tasks/:taskId/commands',view,execute,run((req,actorId)=>{
 const d=strict(req.body,['requestId','expectedRevision','action']);
 return svc.command({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/reviews',view,approve,run((req,actorId)=>{
 const d=strict(req.body,['requestId','expectedRevision','submissionId',
   'decision','feedback']);
 return svc.review({actorId,taskId:req.params.taskId,...d});
}));
router.get('/tasks/:taskId/export',view,run((req,actorId)=>{
 const q=query(req,['snapshotId','sealed']);if(q.sealed!==undefined&&!['true','false'].includes(q.sealed))throw invalid('Invalid sealed export flag.');
 return svc.exportSnapshot({actorId,taskId:req.params.taskId,snapshotId:q.snapshotId||null,sealed:q.sealed==='true'});
}));
router.post('/tasks/:taskId/capture',view,execute,run((req,actorId)=>{
 const d=strict(req.body,['requestId','expectedRevision','period']);
 return svc.capture({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/decisions',view,execute,run((req,actorId)=>{
 const d=strict(req.body,['requestId','expectedRevision','snapshotId','decisions']);
 return svc.decide({actorId,taskId:req.params.taskId,...d});
}));
module.exports=router;
