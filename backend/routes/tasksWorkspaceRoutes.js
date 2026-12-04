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
  ]
].map(Object.freeze));
async function directory(actorId){
  const {sql,getPool}=require('../database/db');
  const security=require('../services/sellerSecurity');
  const {makeAccess,assertCapability}=require('../services/tasks/currentAccess');
  const {makePersistence}=require('../services/tasks/corePersistence');
  const {id}=require('../services/tasks/canonicalContracts');
  const access=makeAccess({sql,security,id,resolveAccessProfile:require('../services/accessProfileService').resolveAccessProfile,explicitSeller:require('../services/adsCanonicalScope').explicitSeller});
  return makePersistence({sql,getPool}).transaction(async tx=>{
    const user=await access.actor(tx,actorId);assertCapability(user,'tasks_view');assertCapability(user,'tasks_manage');
    const req=tx.request(),where=security.bindScope(req,sql,user,{status:'Active'},'S');
    const market=security.marketplaceSql('S');
    const {recordset}=await req.query("SELECT TOP (5001) S.Id,S.Name,"+market+" AS Marketplace FROM dbo.Sellers S"+where+" AND "+market+"='amazon.in' ORDER BY S.Name,S.Id");
    if(recordset.length>5000)throw Object.assign(new Error('Seller directory requires pagination.'),{status:503,code:'TASKS_DIRECTORY_LIMIT'});
    return recordset;
  });
}
function makeRouter({loadRouter=name=>require('./pems/'+name),auth=require('../middleware/auth').auth,requirePermission=require('../middleware/auth').requirePermission,listSellers=directory}={}){
  const router=express.Router();
  router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  for(const [prefix,name] of MOUNTS)router.use('/'+prefix,loadRouter(name));
  router.get('/sellers',auth,requirePermission('tasks_view'),requirePermission('tasks_manage'),async(req,res)=>{
    if(Object.keys(req.query||{}).length)return res.status(400).json({success:false,code:'TASKS_INVALID_QUERY',error:'Unexpected seller directory query.'});
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,code:'TASKS_UNAUTHENTICATED',error:'Authentication required.'});
    try{return res.json({success:true,data:await listSellers(actorId)});}
    catch(err){const status=[401,403,503].includes(err.status)?err.status:500;return res.status(status).json({success:false,code:status===403?'TASKS_FORBIDDEN':'TASKS_DIRECTORY_UNAVAILABLE',error:status===403?'Current seller access denied.':'Seller directory temporarily unavailable.'});}
  });
  // Never fall through into a retained controller or the SPA HTML handler.
  router.use((req,res)=>res.status(404).json({success:false,code:'TASKS_ENDPOINT_NOT_FOUND',error:'Task workspace endpoint not found.'}));
  return router;
}
module.exports=makeRouter();
module.exports.makeRouter=makeRouter;
module.exports.MOUNTS=MOUNTS;
