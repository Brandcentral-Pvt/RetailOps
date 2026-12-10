'use strict';
const express=require('express');
const {validateRequest,boundedPage}=require('../../services/tasks/httpContract');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
function makeRouter({svc=require('../../services/tasks/r18ScheduleService'),auth=require('../../middleware/auth').auth,requirePermission=require('../../middleware/auth').requirePermission}={}){
 const router=express.Router(),view=requirePermission('tasks_view'),manage=requirePermission('tasks_manage');
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
 const query=(req,keys=[])=>{const q=req.query||{};if(Object.keys(q).some(k=>!keys.includes(k)))throw invalid('Unexpected schedule query.');return q;};
 const body=(req,keys)=>{query(req);if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).some(k=>!keys.includes(k))||Buffer.byteLength(JSON.stringify(req.body),'utf8')>65536)throw invalid('Invalid schedule input.');return req.body;};
 const run=fn=>async(req,res)=>{try{
  const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
  validateRequest(req);return res.json({success:true,data:await fn(req,actorId)});
 }catch(cause){const e=normalizeError(cause),known=String(e?.code||'').startsWith('TASK'),status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
  return res.status(status).json({success:false,code:known?e.code:'TASKS_R18_UNAVAILABLE',error:status===500?'Schedule operation unavailable.':e.message});}};
 router.get('/status',view,manage,run((req,actorId)=>{query(req);return svc.status({actorId});}));
 const allSellerRule=b=>{if(b.input?.taskRule&&b.input.sellerScope!=='ALL_ASSIGNED')throw invalid('New automatic workflow rules apply to all assigned sellers.');return b;};
 router.post('/plans/preview',view,manage,run((req,actorId)=>{const b=allSellerRule(body(req,['input']));return svc.preview({actorId,...b});}));
 router.get('/plans',view,manage,run((req,actorId)=>{const q=query(req,['page','limit','scope']);return svc.list({actorId,page:q.page===undefined?1:boundedPage(q.page,100000),limit:q.limit===undefined?25:boundedPage(q.limit,100),...(q.scope!==undefined&&{scope:q.scope})});}));
 router.post('/plans',view,manage,run((req,actorId)=>{const b=allSellerRule(body(req,['requestId','expectedRevision','input','previewHash']));return svc.create({actorId,...b});}));
 router.get('/failures',view,manage,run((req,actorId)=>{const q=query(req,['page','limit','profile','state','search']);return svc.failures({actorId,page:q.page===undefined?1:boundedPage(q.page,100000),limit:q.limit===undefined?25:boundedPage(q.limit,100),profile:q.profile??'ALL',state:q.state??'ALL',search:q.search??''});}));
 router.get('/plans/:planId',view,manage,run((req,actorId)=>{const q=query(req,['page','limit','runId','workPage','workState']);return svc.detail({actorId,planId:req.params.planId,...(q.page!==undefined&&{page:boundedPage(q.page,100000)}),...(q.limit!==undefined&&{limit:boundedPage(q.limit,100)}),...(q.runId!==undefined&&{runId:q.runId}),...(q.workPage!==undefined&&{workPage:boundedPage(q.workPage,100000)}),...(q.workState!==undefined&&{workState:q.workState})});}));
 router.post('/plans/:planId/failures/:runId/:sellerId/actions',view,manage,run((req,actorId)=>{const b=body(req,['requestId','expectedRevision','expectedAttempts','action','reason','taskId']);return svc.failureAction({actorId,planId:req.params.planId,runId:req.params.runId,sellerId:req.params.sellerId,...b});}));
 router.post('/plans/:planId/stop',view,manage,run((req,actorId)=>{const b=body(req,['requestId','expectedRevision','reason']);return svc.stop({actorId,planId:req.params.planId,...b});}));
 return router;
}
module.exports=makeRouter();module.exports.makeRouter=makeRouter;
