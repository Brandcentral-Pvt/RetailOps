'use strict';
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const svc=require('../../services/tasks/r15CutoverService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth,requirePermission('tasks_view'));
const run=fn=>async(req,res)=>{try{
 const actorId=req.user?.Id||req.user?.id;
 if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
 return res.json({success:true,data:await fn(req,actorId)});
}catch(e){const err=normalizeError(e),known=String(err.code||'').startsWith('TASK');return res.status(known&&[400,403,404,409,410,503].includes(err.status)?err.status:500).json({success:false,code:known?err.code:'TASKS_R15_UNAVAILABLE',error:known?err.message:'Historical source unavailable.'});}};
router.get('/status',run((req,actorId)=>{if(Object.keys(req.query).length)throw invalid('Unexpected query.');return svc.status({actorId});}));
router.get('/archive',run((req,actorId)=>{
 const q=req.query;if(Object.keys(q).some(k=>!['page','limit','search','taskId'].includes(k)||typeof q[k]!=='string'))throw invalid('Invalid archive query.');
 const n=k=>{if(q[k]===undefined)return undefined;if(!/^[1-9]\d{0,5}$/.test(q[k]))throw invalid('Invalid pagination.');return Number(q[k]);};
 return svc.archive({actorId,page:n('page'),limit:n('limit'),search:q.search||'',taskId:q.taskId||null});
}));
module.exports=router;
