'use strict';
const express=require('express');
const multer=require('multer');
const contracts=require('../../services/tasks/canonicalContracts');
const {MAX_FILE_BYTES}=require('../../services/tasks/evidenceFilePolicy');
const {validateRequest}=require('../../services/tasks/httpContract');
const {invalid,normalizeError,error}=require('../../services/tasks/corePersistence');
function makeRouter({svc=require('../../services/tasks/taskDetailService'),auth=require('../../middleware/auth').auth,requirePermission=require('../../middleware/auth').requirePermission}={}){
 const router=express.Router(),view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute');
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
 const sendError=(cause,res)=>{const e=normalizeError(cause),known=String(e?.code||'').startsWith('TASK'),status=known&&[400,401,403,404,409,410,413,415,422,429,503].includes(e.status)?e.status:500;
  return res.status(status).json({success:false,code:known?e.code:'TASKS_DETAIL_UNAVAILABLE',error:status===500?'Task operation unavailable.':e.message});};
 const run=fn=>async(req,res)=>{try{
  const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
  validateRequest(req);return res.json({success:true,data:await fn(req,actorId)});
 }catch(cause){return sendError(cause,res);}};
 router.get('/tasks/:taskId',view,run((req,actorId)=>{
  const q=req.query||{};if(Object.keys(q).some(k=>k!=='mode'))throw invalid('Unexpected task detail query.');
  return svc.detail({actorId,taskId:req.params.taskId,mode:q.mode||'employee'});
 }));
 router.post('/tasks/:taskId/activities',view,execute,run((req,actorId)=>{
  const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['requestId','expectedRevision','activityKey','taskRevision','status','note','result'].includes(k)))throw invalid('Unexpected activity update fields.');
  return svc.saveActivity({actorId,taskId:req.params.taskId,...b});
 }));
 const evidenceMode=req=>{const q=req.query||{};if(Object.keys(q).some(k=>k!=='mode'))throw invalid('Unexpected evidence query.');return q.mode||'employee';};
 router.get('/tasks/:taskId/evidence',view,run((req,actorId)=>svc.listEvidence({actorId,taskId:req.params.taskId,mode:evidenceMode(req)})));
 const receive=multer({storage:multer.memoryStorage(),limits:{fileSize:MAX_FILE_BYTES,files:1,fields:3,parts:4,fieldSize:256,fieldNameSize:40}}).single('file');
 let activeUploads=0;
 router.post('/tasks/:taskId/evidence',view,execute,async(req,res)=>{
  let acquired=false;
  try{
   const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
   validateRequest(req);
   if(activeUploads>=4)throw error('TASKS_EVIDENCE_BUSY','Too many uploads. Retry shortly.',429);
   activeUploads++;acquired=true;
   await new Promise((resolve,reject)=>receive(req,res,e=>e?reject(e):resolve()));
   const b=req.body||{};
   if(!req.file||Object.keys(b).some(k=>!['requestId','expectedRevision','activityKey'].includes(k))||
      typeof b.expectedRevision!=='string'||!/^(0|[1-9]\d{0,9})$/.test(b.expectedRevision)||
      (b.activityKey!==undefined&&typeof b.activityKey!=='string'))throw invalid('Send one file and an exact task revision.');
   const cmd=contracts.command({requestId:b.requestId,expectedRevision:Number(b.expectedRevision)});
   return res.json({success:true,data:await svc.uploadEvidence({actorId,taskId:req.params.taskId,...cmd,activityKey:b.activityKey||null,
    file:{name:req.file.originalname,mime:req.file.mimetype,bytes:req.file.buffer}})});
  }catch(e){
   if(e instanceof multer.MulterError)return sendError(e.code==='LIMIT_FILE_SIZE'?error('TASKS_EVIDENCE_TOO_LARGE','Files must be at most 20 MiB.',413):invalid('Send one file with the supported evidence fields.'),res);
   return sendError(e,res);
  }finally{if(acquired)activeUploads--;}
 });
 router.post('/tasks/:taskId/evidence/:evidenceId/withdraw',view,execute,run((req,actorId)=>{
  const b=req.body;if(!b||Object.keys(b).some(k=>!['requestId','expectedRevision'].includes(k)))throw invalid('Unexpected evidence withdrawal fields.');
  return svc.withdrawEvidence({actorId,taskId:req.params.taskId,evidenceId:req.params.evidenceId,...b});
 }));
 router.get('/tasks/:taskId/evidence/:evidenceId',view,async(req,res)=>{
  try{
   const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
   validateRequest(req);
   const f=await svc.downloadEvidence({actorId,taskId:req.params.taskId,evidenceId:req.params.evidenceId,mode:evidenceMode(req)});
   res.set('X-Content-Type-Options','nosniff');res.set('Content-Type','application/octet-stream');
   const ascii=f.name.replace(/[^A-Za-z0-9_. -]/g,'_');
   res.set('Content-Disposition','attachment; filename="'+ascii+'"; filename*=UTF-8\'\''+encodeURIComponent(f.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase()));
   return res.send(f.bytes);
  }catch(e){return sendError(e,res);}
 });
 return router;
}
module.exports=makeRouter();module.exports.makeRouter=makeRouter;
