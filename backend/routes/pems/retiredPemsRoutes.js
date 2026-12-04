'use strict';
const express=require('express');
const {retired}=require('../../services/tasks/r20Retirement');
// Only these exact legacy history/download shapes remain reachable. They
// dispatch through their ORIGINAL authenticated resource-scope checks.
const historicalOosReads=[
 '/instances/:id/oos/imports/:importId/download',
 '/instances/:id/oos/exports/:exportId/download'
];
function gone(req,res){
 const e=retired();
 return res.status(e.status).set('Cache-Control','private, no-store').json({success:false,code:e.code,error:e.message});
}
function readOnly(router){
 return (req,res,next)=>['GET','HEAD'].includes(req.method)?router(req,res,next):gone(req,res);
}
function makeRouter({
 auth=require('../../middleware/auth').auth,
 archive=require('./r15CutoverRoutes'),
 oosBridge=require('./r6OosBridgeRoutes'),
 reconciliation=require('./r6ReconciliationRoutes'),
 loadDownloads=()=>require('./taskViewRoutes'),
 loadFoundationEvidence=kind=>require(kind==='employee'?'./replacementEmployeeRoutes':'./replacementOversightRoutes'),
 notifications=require('./retainedNotificationRoutes')
}={}){
 const router=express.Router();
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
 router.use('/r15/cutover',auth,readOnly(archive));
 router.use('/r6/oos',auth,readOnly(oosBridge));
 // This is the R6 canonical evidence-reconciliation audit, not a legacy
 // task writer. Its reviewed POST must remain available until R6 is independent.
 router.use('/r6/reconciliation',auth,reconciliation);
 router.use('/notifications',notifications);
 // No whole legacy instance or OOS writer router is mounted in retirement.
 // Original download middleware is called only for these authenticated reads.
 for(const path of historicalOosReads)router.get(path,auth,(req,res,next)=>loadDownloads()(req,res,next));
 // Preserve exact existing binary evidence retrieval and its original
 // resource/role/visibility checks; never mount the foundation write router.
 for(const kind of ['employee','oversight']){
  const prefix='/replacement/'+kind;
  router.use(prefix,(req,res,next)=>{
   if(!['GET','HEAD'].includes(req.method)||!/^\/tasks\/[A-Za-z0-9_-]{1,50}\/evidence\/[A-Za-z0-9_-]{1,50}\/?$/.test(req.path))return next();
   return auth(req,res,()=>loadFoundationEvidence(kind)(req,res,next));
  });
 }
 router.use(auth,gone);
 return router;
}
module.exports={makeRouter,gone,historicalOosReads};
