'use strict';
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/r26AttentionService');
const {validateRequest,boundedPage}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const strict=(v,keys)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw invalid('Unexpected task alert fields.');return v;};
router.use(auth,requirePermission('tasks_view'));
const run=fn=>async(req,res)=>{
 try{const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
  validateRequest(req);return res.json({success:true,data:await fn(req,actorId)});
 }catch(cause){const e=normalizeError(cause),known=String(e?.code||'').startsWith('TASK'),status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
  return res.status(status).json({success:false,code:known?e.code:'TASKS_ATTENTION_UNAVAILABLE',error:status===500?'Task alerts unavailable.':e.message});}
};
router.get('/alerts',run((req,actorId)=>{const q=strict(req.query||{},['before','limit']);return svc.list({actorId,before:q.before??null,limit:q.limit?boundedPage(q.limit,50):25});}));
router.post('/alerts/:eventId/read',run((req,actorId)=>{const b=strict(req.body,['requestId','expectedRevision']);return svc.acknowledge({actorId,eventId:req.params.eventId,...b});}));
module.exports=router;
