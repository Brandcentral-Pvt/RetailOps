'use strict';
const { respondIfBlocked } = require('../../middleware/taskRuntimeControl');
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const {legacyMutation}=require('../../middleware/legacyTaskCutover');
const studio=require('../../services/pems/replacementFoundation');
router.use(auth,requirePermission('tasks_manage'),(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  next();
});
const run=handler=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    const data=await handler(req,actorId);
    return res.json({success:true,data});
  }catch(e){
    if (respondIfBlocked(res, e)) return;
    const trusted=typeof e.code==='string'&&e.code.startsWith('TASK_')&&[400,403,404,409].includes(e.status);
    if(!trusted)return res.status(500).json({success:false,error:'Template Studio operation failed.'});
    return res.status(e.status).json({success:false,error:e.message,code:e.code,...(e.validation?{validation:e.validation}: {})});
  }
};
router.get('/status',run(async(req,actorId)=>{
  if(!studio.enabled())return {enabled:false};
  await studio.listStudioVersions({actorId,limit:1});
  return {enabled:true,executionEnabled:studio.executionEnabled()};
}));
router.get('/versions',run((req,actorId)=>studio.listStudioVersions({actorId,page:req.query.page===undefined?1:Number(req.query.page),limit:req.query.limit===undefined?25:Number(req.query.limit),templateId:req.query.templateId})));
router.get('/templates/:templateId/versions/:versionId',run((req,actorId)=>studio.getStudioVersion({actorId,...req.params})));
router.post('/preview',run((req,actorId)=>studio.previewStudioDefinition({actorId,definition:req.body?.definition})));
router.post('/drafts',legacyMutation,run((req,actorId)=>studio.createStudioDraft({actorId,templateId:req.body?.templateId,definition:req.body?.definition})));
router.put('/templates/:templateId/versions/:versionId',legacyMutation,run((req,actorId)=>studio.updateDraft({actorId,...req.params,expectedRevision:req.body?.expectedRevision,definition:req.body?.definition})));
router.post('/templates/:templateId/versions/:versionId/publish',legacyMutation,run((req,actorId)=>studio.publishVersion({actorId,...req.params,expectedRevision:req.body?.expectedRevision})));
router.post('/templates/:templateId/versions/:versionId/release',legacyMutation,run((req,actorId)=>studio.admitOccurrence({actorId,...req.params,assigneeId:req.body?.assigneeId,occurrenceAtUtc:req.body?.occurrenceAtUtc,release:true})));
module.exports=router;
