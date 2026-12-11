'use strict';
const contracts=require('./canonicalContracts');
const ROOT='/api/tasks-workspace';
const prepared=Symbol('tasksWorkspaceResponse');
const statuses=Object.freeze({
 400:['TASKS_INVALID_REQUEST','Invalid task request.'],
 401:['TASKS_UNAUTHENTICATED','Authentication required.'],
 403:['TASKS_FORBIDDEN','Task operation is not authorized.'],
 404:['TASKS_ENDPOINT_NOT_FOUND','Task resource or endpoint not found.'],
 408:['TASKS_REQUEST_TIMEOUT','Task request timed out. A submitted command may still be processing; retry only with the original request identity.'],
 409:['TASKS_CONFLICT','Task state changed. Refresh before retrying.'],
 410:['TASKS_RETIRED','Task operation is no longer available.'],
 413:['TASKS_PAYLOAD_TOO_LARGE','Task request exceeds its size limit.'],
 415:['TASKS_UNSUPPORTED_MEDIA_TYPE','Use the supported request content type.'],
 422:['TASKS_INVALID_REQUEST','Task request cannot be processed.'],
 429:['TASKS_RATE_LIMITED','Too many requests. Retry later.'],
 500:['TASKS_INTERNAL_ERROR','Task operation is temporarily unavailable.'],
 502:['TASKS_INVALID_RESPONSE','Task service returned an invalid response.'],
 503:['TASKS_UNAVAILABLE','Task service is temporarily unavailable.']
});
function isWorkspace(req){
 const url=String(req.originalUrl||req.baseUrl||req.url||'').split('?')[0].toLowerCase();
 return url===ROOT||url.startsWith(ROOT+'/');
}
function failure(status,message,code){return Object.assign(new Error(message||statuses[status]?.[1]||'Task request failed.'),{status,code:code||statuses[status]?.[0]||'TASKS_INVALID_REQUEST'});}
function boundedPage(value,max){
 if(typeof value!=='string'||!/^[1-9]\d{0,5}$/.test(value)||Number(value)>max)throw failure(400,'Invalid bounded pagination parameter.');
 return Number(value);
}
function validateQuery(req){
 const source=String(req.originalUrl||req.url||'');
 const index=source.indexOf('?');
 const seen=new Set();
 if(index>=0){
  const raw=source.slice(index+1);
  if(Buffer.byteLength(raw,'utf8')>8192)throw failure(400,'Task query exceeds its size limit.');
  for(const [key,value] of new URLSearchParams(raw)){
   if(!/^[A-Za-z][A-Za-z0-9]*$/.test(key)||seen.has(key)||/[\u0000-\u001f\u007f]/.test(value))
    throw failure(400,'Query parameters must be unique scalar values.');
   seen.add(key);
  }
 }
 for(const [key,value] of Object.entries(req.query||{})){
  if(typeof value!=='string'||value.length>2048||/[\u0000-\u001f\u007f]/.test(value))
   throw failure(400,'Query parameters must be bounded scalar values.');
  if(key==='page'||key==='actionPage')boundedPage(value,100000);
  if(key==='limit'||key==='actionLimit')boundedPage(value,100);
 }
}
function validateRequest(req){
 // Preserve existing API contracts during staged cutover. Run after exact route
 // authorization and before canonical service dispatch.
 if(!isWorkspace(req))return;
 validateQuery(req);
 for(const value of Object.values(req.params||{}))contracts.id(value);
 if(['GET','HEAD'].includes(req.method)){
  if(req.body!==undefined&&req.body!==null&&(typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).length))
   throw failure(400,'Read requests must not contain a body.');
  return;
 }
 if(Object.keys(req.query||{}).length||String(req.originalUrl||'').split('?').slice(1).join('?').length)
  throw failure(400,'Task commands do not accept query parameters.');
 const path=req.route?.path;
 if(path==='/tasks/:taskId/evidence'&&String(req.baseUrl).endsWith('/detail')){
  if(!req.is('multipart/form-data'))throw failure(415,'Evidence upload requires multipart form data.');
  return;
 }
 if(path==='/tasks/:taskId/bulk-update'&&String(req.baseUrl).endsWith('/r5/buy-box')){
  if(!req.is('multipart/form-data'))throw failure(415,'Resolution upload requires multipart form data.');
  if(!req.body||Object.keys(req.body).some(k=>!['requestId','expectedRevision'].includes(k))||typeof req.body.expectedRevision!=='string'||!/^\d{1,10}$/.test(req.body.expectedRevision))throw failure(400,'Invalid resolution upload command.');
  contracts.command({requestId:req.body.requestId,expectedRevision:Number(req.body.expectedRevision)});
  return;
 }
 if(path==='/imports/preview'||path==='/imports/commit'){
  if(!req.is('multipart/form-data'))throw failure(415,'Workbook import requires multipart form data.');
  return;
 }
 if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||
   ![Object.prototype,null].includes(Object.getPrototypeOf(req.body)))throw failure(400,'A JSON object is required.');
 if(!req.is('application/json'))throw failure(415,'Task commands require application/json.');
 if(path!=='/validate'&&path!=='/calendars/preview'&&!(path==='/plans/preview'&&String(req.baseUrl).endsWith('/r18/schedules'))&&!(path==='/tasks/:taskId/export'&&String(req.baseUrl).endsWith('/r5/buy-box')))
  contracts.command({requestId:req.body.requestId,expectedRevision:req.body.expectedRevision});
}
function safeCode(code,fallback){return typeof code==='string'&&/^TASK[A-Z0-9_]{1,100}$/.test(code)?code:fallback;}
function prepareResponse(req,res,next){
 if(res[prepared])return next();
 res[prepared]=true;
 res.set('Cache-Control','private, no-store');
 res.set('X-Content-Type-Options','nosniff');
 const json=res.json.bind(res);
 res.json=function(payload){
  const status=res.statusCode;
  if(status>=400){
   const [fallbackCode,fallbackMessage]=statuses[status]||statuses[500];
   const message=status>=500||status===408?fallbackMessage:
    (typeof payload?.error==='string'?payload.error:typeof payload?.message==='string'?payload.message:fallbackMessage);
   const code=safeCode(payload?.code,fallbackCode);
   return json({success:false,code,error:code==='TASKS_COMMIT_OUTCOME_UNKNOWN'?'Commit outcome is not confirmed. Retry with the original request identity.':message.slice(0,2000)});
  }
  if(status>=200&&status<300&&(!payload||payload.success!==true||!Object.hasOwn(payload,'data')||payload.data===undefined)){
   res.status(502);
   return json({success:false,code:statuses[502][0],error:statuses[502][1]});
  }
  return json(payload);
 };
 return next();
}
function workspaceError(err,req,res,next){
 if(res.headersSent||!isWorkspace(req))return next(err);
 const candidate=err?.status||err?.statusCode;
 const status=err?.type==='entity.parse.failed'||err instanceof URIError?400:
  err?.type==='entity.too.large'?413:Object.hasOwn(statuses,candidate)?candidate:500;
 const [code,message]=statuses[status];
 return res.status(status).json({success:false,code:err?.type==='entity.parse.failed'?'TASKS_INVALID_JSON':safeCode(err?.code,code),error:message});
}
module.exports={isWorkspace,validateRequest,validateQuery,boundedPage,prepareResponse,workspaceError,failure};
