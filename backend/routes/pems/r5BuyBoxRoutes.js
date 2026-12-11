'use strict';
const {failure,validateRequest}=require('../../services/tasks/httpContract');

const router=require('express').Router();
const {auth,requirePermission}=require('../../middleware/auth');
const service=require('../../services/tasks/r5BuyBoxService');
const {invalid,normalizeError}=require('../../services/tasks/corePersistence');
const {FILTERS}=require('../../services/tasks/r5AffectedItems');
const multer=require('multer');
const view=requirePermission('tasks_view'),execute=requirePermission('tasks_execute');
const approve=requirePermission('tasks_approve'),manage=requirePermission('tasks_manage');

const upload=multer({
  storage:multer.memoryStorage(),
  limits:{fileSize:20*1024*1024,files:1,fields:2,fieldSize:100},
  fileFilter:(req,file,cb)=>{
    const ext=(file.originalname||'').toLowerCase();
    if(ext.endsWith('.csv')||ext.endsWith('.xlsx')||ext.endsWith('.xls'))cb(null,true);
    else cb(invalid('Only Excel (.xlsx, .xls) and CSV files are accepted.'));
  }
}).single('bulkFile');

function receiveBulkFile(req,res,next){
  upload(req,res,cause=>{
    if(!(cause instanceof multer.MulterError))return next(cause);
    if(cause.code==='LIMIT_FILE_SIZE')return next(failure(413));
    return next(invalid('Send one resolution file with its request ID and task revision.'));
  });
}

router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},auth);
const strict=(data,keys)=>{
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(x=>!keys.includes(x))
    ||Buffer.byteLength(JSON.stringify(data),'utf8')>200000)throw invalid('Unsupported or oversized Buy Box request.');
  return data;
};
const query=(req,keys)=>strict(req.query||{},keys);
const positive=(value,fallback)=>value===undefined?fallback:
  typeof value==='string'&&/^[1-9]\d{0,5}$/.test(value)?Number(value):(()=>{throw invalid('Invalid pagination value.');})();
const sendResult=(req,res,data)=>res.json({success:true,data});
function sendExport(req,res,file){
  const mime={csv:'text/csv',json:'application/json',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
  let bytes;
  if(file.format==='xlsx'&&file.encoding==='base64'&&typeof file.data==='string')bytes=Buffer.from(file.data,'base64');
  else if(file.format==='json'&&Array.isArray(file.data))bytes=JSON.stringify(file.data,null,2);
  else if(file.format==='csv'&&typeof file.data==='string')bytes=file.data;
  else throw new Error('Invalid Buy Box export result.');
  const filename='buybox-'+req.params.taskId+'.'+file.format;
  return res.set('Content-Disposition',`attachment; filename="${filename}"`).type(mime[file.format]).send(bytes);
}
const run=(callback,respond=sendResult)=>async(req,res)=>{
  try{
    const actorId=req.user?.Id||req.user?.id;
    if(!actorId)return res.status(401).json({success:false,error:'Authentication required.'});
    validateRequest(req);
    return respond(req,res,await callback(req,actorId));
  }catch(err){
    const e=normalizeError(err);
    const known=String(e.code||'').startsWith('TASK');
    const status=known&&[400,401,403,404,409,410,413,415,503].includes(e.status)?e.status:500;
    return res.status(status).json({success:false,
      code:status===500?'TASKS_R5_UNAVAILABLE':e.code,
      error:status===500?'Buy Box monitoring is unavailable.':e.message});
  }
};
router.get('/status',view,run((req,actorId)=>{
  query(req,[]);return service.status({actorId});
}));
router.get('/templates/:versionId/policy',manage,run((req,actorId)=>{
  query(req,[]);return service.publishedPolicy({actorId,versionId:req.params.versionId});
}));
router.post('/templates/:versionId/publish',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','verification']);
  return service.publish({actorId,versionId:req.params.versionId,...b});
}));
router.post('/assignments',manage,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,
    ['requestId','expectedRevision','versionId','assigneeId','reviewerId','sellerIds','dueAtUtc']);
  return service.assign({actorId,...b});
}));
router.get('/tasks',view,run((req,actorId)=>{
  const q=query(req,['mode','page','limit']);
  return service.list({actorId,mode:q.mode||'employee',page:positive(q.page,1),limit:positive(q.limit,25)});
}));
router.get('/tasks/:taskId',view,run((req,actorId)=>{
  const q=query(req,['page','limit',...FILTERS]);
  return service.workspace({actorId,taskId:req.params.taskId,...q,page:positive(q.page,1),limit:positive(q.limit,50)});
}));
router.get('/tasks/:taskId/items/:itemId',view,run((req,actorId)=>{
  query(req,[]);return service.itemHistory({actorId,taskId:req.params.taskId,itemId:req.params.itemId});
}));
router.post('/tasks/:taskId/actions',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','item']);
  return service.action({actorId,taskId:req.params.taskId,...b});
}));
router.post('/tasks/:taskId/commands',view,execute,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['requestId','expectedRevision','action']);
  return service.command({actorId,taskId:req.params.taskId,...b});
}));
router.post('/tasks/:taskId/reviews',view,approve,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,
    ['requestId','expectedRevision','submissionId','decision','feedback']);
  return service.review({actorId,taskId:req.params.taskId,...b});
}));
router.get('/tasks/:taskId/export',view,run((req,actorId)=>{
  const q=query(req,[...FILTERS,'format']);
  return service.exportWorkspace({actorId,taskId:req.params.taskId,...q,format:(q.format||'csv').toLowerCase()});
},sendExport));
// A bounded JSON body supports explicit selections across pages without a long URL.
// This is read-only, not a task command or a proof update.
router.post('/tasks/:taskId/export',view,run((req,actorId)=>{
  query(req,[]);const b=strict(req.body,['filters','itemIds','format']);
  return service.exportWorkspace({actorId,taskId:req.params.taskId,...b});
}));
// Deliberately NO HTTP endpoint that can assert trusted Featured Offer proof.
// Only an explicitly approved, server-held provider adapter may generate it.
router.post('/tasks/:taskId/bulk-update',view,execute,receiveBulkFile,run((req,actorId)=>{
  query(req,[]);
  if(!req.file)throw invalid('No file uploaded. Use form field "bulkFile".');
  return service.bulkUpdateFromSheet({
    actorId,taskId:req.params.taskId,
    requestId:req.body.requestId,expectedRevision:Number(req.body.expectedRevision),
    fileBuffer:req.file.buffer,fileName:req.file.originalname
  });
}));
module.exports=router;
