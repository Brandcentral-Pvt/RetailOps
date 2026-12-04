'use strict';
const { respondIfBlocked } = require('../../middleware/taskRuntimeControl');
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const {legacyMutation}=require('../../middleware/legacyTaskCutover');
const foundation=require('../../services/pems/replacementFoundation');
router.use(auth,requirePermission('tasks_view'),requirePermission('tasks_execute'),(req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const run=handler=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    const data=await handler(req,actorId);
    return res.json({success:true,data});
  }catch(e){
    if (respondIfBlocked(res, e)) return;
    const trusted=typeof e.code==='string'&&e.code.startsWith('TASK_')&&[400,403,404,409].includes(e.status);
    return res.status(trusted?e.status:500).json({success:false,error:trusted?e.message:'Employee workspace is unavailable.',...(trusted?{code:e.code,...(e.validation?{validation:e.validation}:{})}:{})});
  }
};
router.get('/status',run((req,actorId)=>foundation.employeeWorkspaceStatus({actorId})));
router.get('/events',run((req,actorId)=>foundation.employeeEvents({actorId,cursor:req.query.cursor,limit:req.query.limit})));
router.get('/tasks',run((req,actorId)=>foundation.listEmployeeWorkspace({actorId,page:req.query.page===undefined?1:Number(req.query.page),limit:req.query.limit===undefined?25:Number(req.query.limit)})));
router.get('/tasks/:taskId',run((req,actorId)=>foundation.getEmployeeWorkspace({actorId,taskId:req.params.taskId})));
router.get('/tasks/:taskId/review-history',run((req,actorId)=>foundation.employeeReviewHistory({actorId,taskId:req.params.taskId,page:req.query.page,limit:req.query.limit})));
router.get('/tasks/:taskId/buy-box',run((req,actorId)=>foundation.getBuyBoxWorkspace({actorId,taskId:req.params.taskId,query:req.query})));
router.get('/tasks/:taskId/buy-box/items/:itemId/history',run((req,actorId)=>foundation.getBuyBoxItemHistory({actorId,taskId:req.params.taskId,itemId:req.params.itemId})));
router.post('/tasks/:taskId/commands',legacyMutation,run((req,actorId)=>foundation.employeeCommand({actorId,taskId:req.params.taskId,command:req.body})));
router.get('/tasks/:taskId/evidence/:evidenceId',async(req,res)=>{
  try{
    const file=await foundation.downloadEmployeeEvidence({actorId:req.user?.Id||req.user?.id,taskId:req.params.taskId,evidenceId:req.params.evidenceId});
    res.set('Content-Type','application/octet-stream');
    res.set('X-Content-Type-Options','nosniff');
    res.set('Content-Disposition','attachment; filename="'+String(file.name).replace(/[^A-Za-z0-9_. -]/g,'_')+'"');
    return res.send(file.bytes);
  }catch(e){
    if (respondIfBlocked(res, e)) return;
    const trusted=typeof e.code==='string'&&e.code.startsWith('TASK_')&&[400,403,404,409].includes(e.status);
    return res.status(trusted?e.status:500).json({success:false,error:trusted?e.message:'Evidence unavailable.'});
  }
});
module.exports=router;
