'use strict';
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/r15ArchiveService');
const {normalizeError,invalid}=require('../../services/tasks/corePersistence');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth,requirePermission('tasks_view'));
function query(req,allowed=[]){const q=req.query||{};if(Object.keys(q).some(k=>!allowed.includes(k)||typeof q[k]!=='string'))throw invalid('Unsupported archive query.');return q;}
const page=(s,d)=>{if(s===undefined)return d;if(!/^[1-9]\d{0,5}$/.test(s))throw invalid('Invalid pagination.');return Number(s);};
const run=fn=>async(req,res)=>{try{const actorId=req.user?.Id||req.user?.id;if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});const value=await fn(req,actorId,res);if(!res.headersSent)return res.json({success:true,data:value});}catch(e){const err=normalizeError(e),known=String(err.code||'').startsWith('TASK');const status=known&&[400,401,403,404,409,410,503].includes(err.status)?err.status:500;return res.status(status).json({success:false,code:known?err.code:'TASKS_R15_UNAVAILABLE',error:status===500?'Archive source unavailable.':err.message});}};
router.get('/status',run((req,actorId)=>{query(req);return svc.status({actorId});}));
router.get('/archive',run((req,actorId)=>{const q=query(req,['kind','page','limit','search']);return svc.list({actorId,kind:q.kind||'PEMS',page:page(q.page,1),limit:page(q.limit,25),search:q.search||''});}));
router.get('/archive/:kind/:id',run((req,actorId)=>{const q=query(req,['section','page','limit']);return svc.detail({actorId,kind:req.params.kind,id:req.params.id,section:q.section||'evidence',page:page(q.page,1),limit:page(q.limit,25)});}));
router.get('/archive/PEMS/:taskId/evidence/:evidenceId',run(async(req,actorId,res)=>{query(req);const f=await svc.download({actorId,...req.params});res.set('X-Content-Type-Options','nosniff');res.attachment(f.name);res.type('application/octet-stream');res.send(f.bytes);}));
router.get('/release',requirePermission('tasks_manage'),run((req,actorId)=>{query(req);return svc.release({actorId});}));
module.exports=router;
