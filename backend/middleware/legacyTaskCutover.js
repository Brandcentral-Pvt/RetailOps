'use strict';
const legacy=require('../services/legacyTaskAdmission');
const {respondIfBlocked}=require('./taskRuntimeControl');
const {auth}=require('./auth');
// Applied only below the canonical routers. Preserve history reads and
// notification acknowledgement, which is not a task business mutation.
async function checkMutation(req,res,next){
 if(['GET','HEAD','OPTIONS'].includes(req.method)||req.method==='POST'&&['/templates/validate','/templates/workflow/validate'].includes(req.path)||req.method==='POST'&&/^\/notifications\/(?:[^/]+\/read|read-all)$/.test(req.path))return next();
 try{
  const admission=req.method==='POST'&&['/instances','/routine/generate','/routine/import','/seed-demo','/generate','/templates','/templates/config'].includes(req.path);
  await (admission?legacy.assertAllowed():legacy.assertWrite());return next();
 }catch(err){if(!respondIfBlocked(res,err))return res.status(503).json({success:false,error:'Legacy cutover state unavailable.'});}
}
function legacyMutation(req,res,next){if(['GET','HEAD','OPTIONS'].includes(req.method))return next();return auth(req,res,()=>checkMutation(req,res,next));}
module.exports={legacyMutation};
