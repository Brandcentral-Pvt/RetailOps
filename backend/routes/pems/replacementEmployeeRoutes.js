'use strict';
const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const foundation=require('../../services/pems/replacementFoundation');
router.use(auth,requirePermission('tasks_view'),requirePermission('tasks_execute'),(req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const run=handler=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    const data=await handler(req,actorId);
    return res.json({success:true,data});
  }catch(e){
    const trusted=typeof e.code==='string'&&e.code.startsWith('TASK_')&&[400,403,404,409].includes(e.status);
    return res.status(trusted?e.status:500).json({success:false,error:trusted?e.message:'Employee workspace is unavailable.',...(trusted?{code:e.code}:{})});
  }
};
router.get('/status',run((req,actorId)=>foundation.employeeWorkspaceStatus({actorId})));
router.get('/tasks',run((req,actorId)=>foundation.listEmployeeWorkspace({actorId,page:req.query.page===undefined?1:Number(req.query.page),limit:req.query.limit===undefined?25:Number(req.query.limit)})));
router.get('/tasks/:taskId',run((req,actorId)=>foundation.getEmployeeWorkspace({actorId,taskId:req.params.taskId})));
module.exports=router;
