'use strict';
const express=require('express');
const MOUNTS=Object.freeze([
  [
    "core",
    "coreRoutes"
  ],
  [
    "r4",
    "r4ManagementRoutes"
  ],
  [
    "r5/buy-box",
    "r5BuyBoxRoutes"
  ],
  [
    "r6/oos-work",
    "r6OosRoutes"
  ],
  [
    "r7/asp",
    "r7AspRoutes"
  ],
  [
    "r8/coordination",
    "r8CasesCommunicationsRoutes"
  ],
  [
    "r9/df",
    "r9DfRoutes"
  ],
  [
    "r10/po",
    "r10PoRoutes"
  ],
  [
    "r11/listing",
    "r11ListingRoutes"
  ],
  [
    "r12/performance",
    "r12PerformanceRoutes"
  ],
  [
    "r13/reports",
    "r13ReportRoutes"
  ],
  [
    "r14/operations",
    "r14OperationsRoutes"
  ],
  ["r18/schedules","r18ScheduleRoutes"],
  ["detail","taskDetailRoutes"],
  ["r23","r23CreationRoutes"],
  ["r25","r25AssignmentRoutes"],
  ["r26","r26AttentionRoutes"],
  ["r27","r27ProductivityRoutes"]
].map(Object.freeze));
const {directory,parseDirectoryQuery}=require('../services/tasks/workspaceDirectory');
const {validateRequest,prepareResponse,workspaceError}=require('../services/tasks/httpContract');
const {normalizeError}=require('../services/tasks/corePersistence');
function makeRouter({loadRouter=name=>require('./pems/'+name),auth=require('../middleware/auth').auth,requirePermission=require('../middleware/auth').requirePermission,listSellers=directory}={}){
  const router=express.Router();
  router.use(prepareResponse);
  for(const [prefix,name] of MOUNTS)router.use('/'+prefix,loadRouter(name));
  router.get('/sellers',auth,requirePermission('tasks_view'),requirePermission('tasks_manage'),async(req,res)=>{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,code:'TASKS_UNAUTHENTICATED',error:'Authentication required.'});
    try{validateRequest(req);const filters=parseDirectoryQuery(req.query||{});return res.json({success:true,data:await (filters?listSellers(actorId,filters):listSellers(actorId))});}
    catch(cause){const err=normalizeError(cause),status=[400,401,403,503].includes(err.status)&&String(err.code||'').startsWith('TASK')?err.status:500;return res.status(status).json({success:false,code:status===500?'TASKS_DIRECTORY_UNAVAILABLE':err.code,error:status===500?'Seller directory temporarily unavailable.':err.message});}
  });
  // Never fall through into a retained controller or the SPA HTML handler.
  router.use((req,res)=>res.status(404).json({success:false,code:'TASKS_ENDPOINT_NOT_FOUND',error:'Task workspace endpoint not found.'}));
  router.use(workspaceError);
  return router;
}
module.exports=makeRouter();
module.exports.makeRouter=makeRouter;
module.exports.MOUNTS=MOUNTS;
