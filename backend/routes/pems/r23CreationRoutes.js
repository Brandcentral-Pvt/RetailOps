'use strict';
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/r23CreationService');
const logger=require('../../utils/logger');
const {validateRequest,boundedPage}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const allowed=(obj,keys)=>{if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!keys.includes(k)))throw invalid('Unexpected task creation fields.');return obj;};
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const view=requirePermission('tasks_view'),manage=requirePermission('tasks_manage');
const run=fn=>async(req,res)=>{
 try{const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
  validateRequest(req);return res.json({success:true,data:await fn(req,actorId)});
 }catch(cause){const e=normalizeError(cause),known=String(e?.code||'').startsWith('TASK'),status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
  if(req.method==='POST'&&req.route?.path==='/create'){
   // Log typed validation failures alongside the existing request context.
   // Do not log the submitted body, seller/user IDs, SQL text or credentials.
   const code=known&&/^TASK[A-Z0-9_]{1,100}$/.test(e.code)?e.code:'TASKS_R23_UNAVAILABLE';
   const frames=String(cause?.stack||'').split('\n')
    .map(line=>line.replace(/\\/g,'/').match(/(?:services\/tasks|routes\/pems)\/([A-Za-z0-9_.-]+):(\d+):(\d+)/))
    .filter(Boolean).slice(0,3).map(m=>m[1]+':'+m[2]+':'+m[3]);
   logger.warn('R23 task creation rejected',{status,code,stage:cause?.creationStage||'HTTP_VALIDATION',profile:cause?.creationProfile||undefined,
    reason:known&&[400,409].includes(status)?String(e.message).slice(0,300):undefined,frames});
  }
  return res.status(status).json({success:false,code:known?e.code:'TASKS_R23_UNAVAILABLE',error:status===500?'Task creation is unavailable.':e.message});}
};
router.get('/templates',view,manage,run((req,actorId)=>{const q=allowed(req.query||{},['page','limit','search','scope']);return svc.list({actorId,page:q.page?boundedPage(q.page,100000):1,limit:q.limit?boundedPage(q.limit,100):25,search:q.search||'',...(q.scope!==undefined&&{scope:q.scope})});}));
router.get('/routing',view,manage,run((req,actorId)=>{const q=allowed(req.query||{},['sellerIds','versionId','teamId']);return svc.routing({actorId,sellerIds:q.sellerIds,versionId:q.versionId||null,teamId:q.teamId||null});}));
router.post('/create',view,manage,run((req,actorId)=>{const b=allowed(req.body,['requestId','expectedRevision','mode','versionId','sellerIds','teamId','assigneeId','reviewerId','dueAtUtc','custom','extras']);return svc.create({actorId,...b});}));
module.exports=router;
