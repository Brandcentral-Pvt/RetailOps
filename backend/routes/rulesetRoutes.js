const express = require('express');
const router = express.Router();
const logger=require('../utils/logger');

const { authenticate, requirePermission } = require('../middleware/auth');

// V2 lifecycle is isolated from legacy execution until cutover.
const v2=require('../services/rulesV2/service').makeService({...require('../database/db'),resolveAccessProfile:require('../services/accessProfileService').resolveAccessProfile});
const v2run=fn=>async(req,res)=>{
  try{
    res.set('Cache-Control','private, no-store');
    return res.json({success:true,data:await fn(req,req.user.Id||req.user._id,res)});
  }catch(e){
    const status=[400,401,403,404,409,503].includes(e.status)?e.status:500;
    if(status>=500){
      // Log the failing code location for operational diagnosis, without
      // SQL text, connection details, submitted conditions or credentials.
      const code=typeof e.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.code)?e.code:'RULES_OPERATION_UNAVAILABLE';
      const frames=String(e.stack||'').split('\n').filter(line=>/^\s+at\s/.test(line)).slice(0,6);
      logger.error('Rulesets request failed',{method:req.method,route:req.route?.path,status,code,
        sqlNumber:Number.isInteger(e.number)?e.number:undefined,frames});
    }
    return res.status(status).json({success:false,error:status===500?'Rule operation unavailable.':e.message,
      ...(status!==500&&typeof e.code==='string'&&/^(RULES|TASKS)_[A-Z0-9_]+$/.test(e.code)&&{code:e.code})});
  }
};
function assertAllSellerTask(config){
 if(['CREATE_TASK','SEND_ALERT'].includes(config?.action)&&(config.sellerScope!=='ALL_ASSIGNED'||Object.hasOwn(config,'sellerIds')))throw require('../services/rulesV2/contract').invalid('Automatic task and alert rules must cover all assigned sellers. Seller scope is resolved at run time.');
 return config;
}
router.get('/rulesets-v2/schema',authenticate,requirePermission('rules_view'),v2run((req,actorId)=>v2.schema({actorId})));
router.post('/rulesets-v2/preview',authenticate,requirePermission('rules_view'),v2run((req,actorId)=>{
 const q=req.query||{};if(Object.keys(q).some(key=>key!=='coverage'))throw require('../services/rulesV2/contract').invalid('Unsupported preview option.');
 return v2.preview({actorId,input:assertAllSellerTask(req.body),coverage:q.coverage??'sample',authoring:true});
}));

const v2view=requirePermission('rules_view'),v2manage=requirePermission('rules_manage');
const v2page=req=>{
 const q=req.query||{};if(Object.keys(q).some(k=>!['page','limit'].includes(k)))throw require('../services/rulesV2/contract').invalid('Unsupported query.');
 const number=(v,d)=>{if(v===undefined)return d;if(typeof v!=='string'||!/^[1-9]\d{0,5}$/.test(v))throw require('../services/rulesV2/contract').invalid('Invalid page.');return Number(v);};
 return {page:number(q.page,1),limit:number(q.limit,25)};
};
const v2listPage=req=>{
 const query=req.query||{};
 if(Object.keys(query).some(key=>!['page','limit','search','state','source','action','sort'].includes(key)))
   throw require('../services/rulesV2/contract').invalid('Unsupported rule list filter.');
 const page=v2page({query:{page:query.page,limit:query.limit}});
 return {...page,search:query.search??'',state:query.state??'ALL',source:query.source??'ALL',action:query.action??'ALL',sort:query.sort??'RECENT'};
};
router.get('/rulesets-v2/legacy', authenticate, v2view, v2manage, v2run((req, actorId) => {
  const q=req.query||{};
  if(Object.keys(q).some(key=>!['page','limit','search','state'].includes(key)))
    throw require('../services/rulesV2/contract').invalid('Unsupported migration list filter.');
  return v2.listLegacyRules({ actorId, ...v2page({query:{page:q.page,limit:q.limit}}),
    search:q.search??'',state:q.state??'ALL' });
}));
router.get('/rulesets-v2/legacy/:id/history', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.listLegacyHistory({ actorId, legacyId: req.params.id, ...v2page(req) })));
router.get('/rulesets-v2/legacy/:id', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.getLegacyMapping({ actorId, legacyId: req.params.id })));
router.post('/rulesets-v2/legacy/:id/compare', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.compareLegacyMapping({ actorId, legacyId: req.params.id, input: req.body })));
router.post('/rulesets-v2/legacy/:id/apply', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.applyLegacyMapping({ actorId, legacyId: req.params.id, input: req.body })));
router.get('/rulesets-v2/options/:kind', authenticate, v2view, v2run((req, actorId) =>
  v2.listOptions({ actorId, kind: req.params.kind, query: req.query })));
router.get('/rulesets-v2/operations/monitoring',authenticate,v2view,v2manage,v2run((req,actorId)=>{
 const q=req.query||{};if(Object.keys(q).some(k=>!['page','limit','search','engine','section','days'].includes(k)))throw require('../services/rulesV2/contract').invalid('Unsupported monitoring filter.');
 if(q.days!==undefined&&!['7','30','90'].includes(q.days))throw require('../services/rulesV2/contract').invalid('Choose a supported monitoring period.');
 return v2.monitoring({actorId,...v2page({query:{page:q.page,limit:q.limit}}),search:q.search??'',engine:q.engine??'PRODUCT',section:q.section??'RULES',days:q.days===undefined?7:Number(q.days)});
}));
router.get('/rulesets-v2/operations/seller-issues',authenticate,v2view,v2manage,v2run((req,actorId)=>{
 const q=req.query||{};if(Object.keys(q).some(k=>!['page','limit','search'].includes(k)))throw require('../services/rulesV2/contract').invalid('Unsupported seller issue filter.');
 return v2.sellerFailures({actorId,...v2page({query:{page:q.page,limit:q.limit}}),search:q.search??''});
}));
router.get('/rulesets-v2/operations',authenticate,v2view,v2manage,v2run((req,actorId)=>{
 const q=req.query||{};if(Object.keys(q).some(key=>!['page','limit','state','search'].includes(key)))throw require('../services/rulesV2/contract').invalid('Unsupported operations filter.');
 return v2.operations({actorId,...v2page({query:{page:q.page,limit:q.limit}}),state:q.state??'ALL',search:q.search??''});
}));
router.get('/rulesets-v2/rules',authenticate,v2view,v2run((req,actorId)=>v2.list({actorId,...v2listPage(req)})));
router.get('/rulesets-v2/rules/:id',authenticate,v2view,v2run((req,actorId)=>v2.detail({actorId,ruleId:req.params.id})));
router.get('/rulesets-v2/rules/:id/task-preflight',authenticate,v2view,v2manage,v2run((req,actorId)=>v2.preflight({actorId,ruleId:req.params.id})));
router.get('/rulesets-v2/rules/:id/history',authenticate,v2view,v2run((req,actorId)=>v2.history({actorId,ruleId:req.params.id,...v2page(req)})));
router.get('/rulesets-v2/rules/:id/versions/:version',authenticate,v2view,v2run((req,actorId)=>v2.getVersion({actorId,ruleId:req.params.id,versionNumber:/^[1-9]\d{0,9}$/.test(req.params.version)?Number(req.params.version):NaN})));
router.post('/rulesets-v2/rules/:id/runs', authenticate, v2view, v2manage, v2run(async (req, actorId, res) => {
 const run = await v2.execute({ actorId, ruleId: req.params.id, input: req.body });
 if (run.status === 'RUNNING') res.status(202);
 return run;
}));
router.get('/rulesets-v2/rules/:id/runs', authenticate, v2view, v2run((req, actorId) =>
 v2.listRuns({ actorId, ruleId: req.params.id, ...v2page(req) })));
router.get('/rulesets-v2/rules/:id/runs/:runId', authenticate, v2view, v2run((req, actorId) =>
 v2.getRun({ actorId, ruleId: req.params.id, runId: req.params.runId })));
router.get('/rulesets-v2/rules/:id/runs/:runId/items', authenticate, v2view, v2run((req, actorId) =>
 v2.getRunItems({ actorId, ruleId: req.params.id, runId: req.params.runId, ...v2page(req) })));
router.get('/rulesets-v2/rules/:id/runs/:runId/export', authenticate, v2view, v2run((req,actorId)=>{
 const q=req.query||{};if(Object.keys(q).some(key=>key!=='selection'))throw require('../services/rulesV2/contract').invalid('Unsupported export option.');
 return v2.exportRun({actorId,ruleId:req.params.id,runId:req.params.runId,selection:q.selection??'MATCHED'});
}));
router.get('/rulesets-v2/rules/:id/trigger', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.getDispatch({ actorId, ruleId: req.params.id })));
router.put('/rulesets-v2/rules/:id/trigger', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.setDispatch({ actorId, ruleId: req.params.id, input: req.body })));
router.post('/rulesets-v2/rules/:id/trigger/stop', authenticate, v2view, v2manage, v2run((req, actorId) =>
  v2.stopDispatch({ actorId, ruleId: req.params.id, input: req.body })));
router.get('/rulesets-v2/rules/:id/trigger/occurrences', authenticate, v2view, v2manage, v2run((req, actorId) => {
  const q=req.query||{};
  if(Object.keys(q).some(key=>!['page','limit','state'].includes(key)))throw require('../services/rulesV2/contract').invalid('Unsupported automatic run filter.');
  return v2.listDispatch({actorId,ruleId:req.params.id,...v2page({query:{page:q.page,limit:q.limit}}),state:q.state??'ALL'});
}));
router.post('/rulesets-v2/rules/:id/trigger/occurrences/:occurrenceId/retry',authenticate,v2view,v2manage,v2run((req,actorId)=>
  v2.retryDispatch({actorId,ruleId:req.params.id,occurrenceId:req.params.occurrenceId,input:req.body})));
router.post('/rulesets-v2/rules/:id/trigger/occurrences/:occurrenceId/review',authenticate,v2view,v2manage,v2run((req,actorId)=>
  v2.reviewFailure({actorId,ruleId:req.params.id,occurrenceId:req.params.occurrenceId,input:req.body})));
router.post('/rulesets-v2/rules',authenticate,v2view,v2manage,v2run((req,actorId)=>{assertAllSellerTask(req.body?.config);return v2.mutate({actorId,kind:'CREATE',input:req.body,authoring:true});}));
for(const [suffix,kind] of [['draft','SAVE'],['publish','PUBLISH'],['activate','ACTIVATE'],['pause','PAUSE']]){
 router.post('/rulesets-v2/rules/:id/'+suffix,authenticate,v2view,v2manage,v2run((req,actorId)=>{if(kind==='SAVE')assertAllSellerTask(req.body?.config);return v2.mutate({actorId,ruleId:req.params.id,kind,input:req.body,authoring:kind==='SAVE'});}));
}

// Legacy Rulesets writer is permanently retired. V2 owns all new rule writes,
// previews, schedules, and task creation. Keep V2's separate, access-controlled
// legacy archive and migration endpoints for retained historical records.
const legacyGone=(req,res)=>res.set('Cache-Control','private, no-store').status(410).json({
 success:false,code:'LEGACY_RULESET_RETIRED',
 error:'The old Rulesets module is retired. Open Rulesets to manage current rules.'
});
router.get('/rulesets',authenticate,requirePermission('rules_view'),legacyGone);
router.get('/rulesets-stats',authenticate,requirePermission('rules_view'),legacyGone);
router.get('/rulesets/:id',authenticate,requirePermission('rules_view'),legacyGone);
router.post('/rulesets',authenticate,requirePermission('rules_manage'),legacyGone);
router.put('/rulesets/:id',authenticate,requirePermission('rules_manage'),legacyGone);
router.delete('/rulesets/:id',authenticate,requirePermission('rules_manage'),legacyGone);
router.patch('/rulesets/:id/toggle',authenticate,requirePermission('rules_manage'),legacyGone);
router.post('/rulesets/:id/execute',authenticate,requirePermission('rules_manage'),legacyGone);
router.post('/rulesets/execute-for-asins',authenticate,requirePermission('rules_manage'),legacyGone);
router.post('/rulesets/:id/preview',authenticate,requirePermission('rules_view'),legacyGone);
router.get('/rulesets/:id/history',authenticate,requirePermission('rules_view'),legacyGone);
router.get('/rulesets/history/:logId',authenticate,requirePermission('rules_view'),legacyGone);
router.post('/rulesets/:id/duplicate',authenticate,requirePermission('rules_manage'),legacyGone);

module.exports = router;
