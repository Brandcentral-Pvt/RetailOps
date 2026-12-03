'use strict';
const {currentState}=require('../services/tasks/r15CutoverService');
const {assertLegacy, error}=require('../services/tasks/r15CutoverPolicy');
function makeBoundary({getPool=()=>require('../database/db').getPool(),readState=currentState}={}){
 return ({admission=()=>false,shared=()=>false}={})=>async(req,res,next)=>{
   res.set('Cache-Control','private, no-store');
   if(shared(req))return next();
   try{
     const state=await readState(await getPool());
     if(state.mode==='CANONICAL_ONLY')throw error('TASKS_LEGACY_RETIRED','Retained task workflows are read-only. Use the Tasks archive.',410);
     if(!['GET','HEAD','OPTIONS'].includes(req.method))assertLegacy(state,admission(req)?'admit':'write');
     return next();
   }catch(e){return res.status([400,409,410,503].includes(e.status)?e.status:503).json({success:false,code:e.code||'TASKS_CONTROL_UNAVAILABLE',error:e.status?e.message:'Task cutover state unavailable.'});}
 };
}
const boundary=makeBoundary();
const legacyAdmission=req=>req.method==='POST'&&['/instances','/generate','/seed-demo','/routine/generate','/routine/import'].includes(req.path)||/^\/templates(?:\/|$)/.test(req.path)&&!['GET','HEAD','OPTIONS'].includes(req.method);
const sharedPems=req=>['GET','HEAD'].includes(req.method)&&['/sellers','/brand-managers','/reviewers'].includes(req.path);
module.exports={makeBoundary,boundary,legacyAdmission,sharedPems};
