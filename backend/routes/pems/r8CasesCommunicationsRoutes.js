'use strict';
const {validateRequest}=require('../../services/tasks/httpContract');
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/r8CasesCommunicationsService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute'),
  review=requirePermission('tasks_approve'),manage=requirePermission('tasks_manage');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
function fields(data,keys){
 if(!data||typeof data!=='object'||Array.isArray(data)||
   Object.keys(data).some(k=>!keys.includes(k))||
   Buffer.byteLength(JSON.stringify(data),'utf8')>200000)
   throw invalid('Unsupported or oversized support and seller coordination fields.');
 return data;
}
const query=(req,allowed)=>fields(req.query||{},allowed);
const page=(v,defaultValue)=>{
 if(v===undefined)return defaultValue;
 if(typeof v!=='string'||!/^[1-9]\d{0,5}$/.test(v))
   throw invalid('Use valid positive paging values.');
 return Number(v);
};
const handler=fn=>async(req,res)=>{
 try{
   const actorId=req.user?.Id||req.user?.id;
   if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
   const data=await fn(req,actorId);
   return res.json({success:true,data});
 }catch(e){
   const err=normalizeError(e);
   const known=String(err.code||'').startsWith('TASK');
   const status=known&&[400,401,403,404,409,410,413,415,503].includes(err.status)?
     err.status:500;
   return res.status(status).json({success:false,
     code:known?err.code:'TASKS_R8_UNAVAILABLE',
     error:status===500?'Support or seller communication is temporarily unavailable.':err.message});
 }
};
router.get('/status',view,handler((req,actorId)=>{
 query(req,[]);return svc.status({actorId});
}));
router.get('/templates/:versionId/policy',view,manage,handler((req,actorId)=>{
 query(req,[]);return svc.publishedPolicy({actorId,versionId:req.params.versionId});
}));
router.post('/templates/:versionId/publish',view,manage,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','configuration']);
 return svc.publish({actorId,versionId:req.params.versionId,...d});
}));
router.post('/assignments',view,manage,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','versionId',
   'assigneeId','reviewerId','sellerIds','dueAtUtc']);
 return svc.assign({actorId,...d});
}));
router.get('/tasks',view,handler((req,actorId)=>{
 const q=query(req,['profileKey','mode','page','limit']);
 return svc.list({actorId,profileKey:q.profileKey,
   mode:q.mode||'employee',page:page(q.page,1),limit:page(q.limit,25)});
}));
router.get('/tasks/:taskId',view,handler((req,actorId)=>{
 const q=query(req,['page','limit','sellerId']);
 return svc.detail({actorId,taskId:req.params.taskId,page:page(q.page,1),
   limit:page(q.limit,50),sellerId:q.sellerId||''});
}));
router.get('/tasks/:taskId/submission',view,handler((req,actorId)=>{
 query(req,[]);return svc.sealedSubmission({actorId,taskId:req.params.taskId});
}));
router.post('/tasks/:taskId/commands',view,execute,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','action']);
 return svc.command({actorId,taskId:req.params.taskId,...d});
}));
router.post('/tasks/:taskId/reviews',view,review,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','submissionId',
   'decision','feedback']);
 return svc.review({actorId,taskId:req.params.taskId,...d});
}));
router.get('/tasks/:taskId/find-existing',view,handler((req,actorId)=>{
 const q=query(req,['kind','sellerId','marketplace','provider','providerAccountId',
   'externalCaseId','sourceAccountId','externalThreadId']);
 return svc.findExisting({actorId,taskId:req.params.taskId,...q});
}));
router.post('/tasks/:taskId/cases',view,execute,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','caseData']);
 return svc.createCase({actorId,taskId:req.params.taskId,...d});
}));
router.get('/tasks/:taskId/cases/:caseId/timeline',view,handler((req,actorId)=>{
 const q=query(req,['page','limit']);
 return svc.caseTimeline({actorId,taskId:req.params.taskId,
   caseId:req.params.caseId,page:page(q.page,1),limit:page(q.limit,50)});
}));
router.post('/tasks/:taskId/cases/:caseId/events',view,execute,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','event']);
 return svc.caseEvent({actorId,taskId:req.params.taskId,
   caseId:req.params.caseId,...d});
}));
router.post('/tasks/:taskId/conversations',view,execute,handler((req,actorId)=>{
 const d=fields(req.body,['requestId','expectedRevision','conversation']);
 return svc.createConversation({actorId,taskId:req.params.taskId,...d});
}));
router.get('/tasks/:taskId/conversations/:conversationId/timeline',view,handler((req,actorId)=>{
 const q=query(req,['page','limit']);
 return svc.conversationTimeline({actorId,taskId:req.params.taskId,
   conversationId:req.params.conversationId,
   page:page(q.page,1),limit:page(q.limit,50)});
}));
router.post('/tasks/:taskId/conversations/:conversationId/events',view,execute,
  handler((req,actorId)=>{
    const d=fields(req.body,['requestId','expectedRevision','event']);
    return svc.conversationEvent({actorId,taskId:req.params.taskId,
      conversationId:req.params.conversationId,...d});
  }));
module.exports=router;
