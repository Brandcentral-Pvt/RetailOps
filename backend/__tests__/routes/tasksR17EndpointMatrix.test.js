'use strict';
const express=require('express'),request=require('supertest');
const inventory=require('../../testUtils/r17EndpointInventory.json');
const mockActor={value:null};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false,message:'Authentication required'});req.user=mockActor.value;next();},
 requirePermission:permission=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(permission)?next():res.status(403).json({success:false,message:'Access denied'})
}));
const mocks={};
for(const row of inventory){
 if(!mocks[row.service])mocks[row.service]={};
 mocks[row.service][row.operation]=jest.fn();
}
for(const [name,methods] of Object.entries(mocks)){
 if(name==='workspaceDirectory')continue;
 jest.doMock('../../services/tasks/'+name,()=>methods);
}
const {makeRouter,MOUNTS}=require('../../routes/tasksWorkspaceRoutes');
const {prepareResponse,workspaceError}=require('../../services/tasks/httpContract');
const app=express(),root='/api/tasks-workspace';
app.use(root,prepareResponse);app.use(express.json({limit:'1mb'}));app.use(express.urlencoded({extended:false}));
app.use(root,makeRouter({listSellers:mocks.workspaceDirectory.directory}));app.use(workspaceError);
const permissions=['tasks_view','tasks_manage','tasks_execute','tasks_approve'];
const command={requestId:'r17-matrix-command',expectedRevision:0};
const marker={result:'transport-only-fixture'};
const resolutionFile=Buffer.from('Task ID,Item ID,Seller ID,ASIN\nfixture-id,item-1,seller-1,B000000001');
function routePath(row){return root+row.path.replace(/:\w+/g,'fixture-id');}
function send(row,{query='',body,actor=mockActor.value}={}){
 mockActor.value=actor;
 let call=request(app)[row.method](routePath(row)+query);
 if(row.kind==='multipart'){
  if(row.operation==='bulkUpdateFromSheet')return call.field('requestId',command.requestId).field('expectedRevision','0').attach('bulkFile',resolutionFile,'resolutions.csv');
  if(row.operation==='uploadEvidence')return call.field('requestId',command.requestId).field('expectedRevision','0').attach('file',Buffer.from('fixture evidence'),'fixture.txt');
  call=call.field('profileMappings','[]');
  if(row.operation==='importWorkbook')call=call.field('requestId',command.requestId).field('expectedRevision','0').field('previewHash','a'.repeat(64));
  return call.attach('file',Buffer.from('fixture'),'fixture.xlsx');
 }
 if(row.method!=='get')return call.send(body??command);
 return call;
}
function fixture(row){
 if(row.operation==='exportWorkspace'&&row.method==='post')return {filters:{},format:'csv'};
 if(row.kind==='preview')return row.service==='r18ScheduleService'?{input:{}}:row.operation==='validateDefinition'?{definition:{}}:{policy:{}};
 if(row.operation==='requestHandoff')return {...command,handoff:{}};
 return command;
}
function assertPrivate(r,status,row){
 expect({endpoint:row.method+' '+row.path,status:r.status,cache:r.headers['cache-control']}).toEqual({endpoint:row.method+' '+row.path,status,cache:'private, no-store'});
}
beforeEach(()=>{
 mockActor.value={Id:'matrix-actor',permissions:[...permissions]};
 for(const methods of Object.values(mocks))for(const fn of Object.values(methods))fn.mockReset().mockResolvedValue(marker);
 mocks.managementR4.evidence.mockResolvedValue({name:'fixture.txt',mime:'text/plain',bytes:Buffer.from('fixture evidence')});
 mocks.taskDetailService.downloadEvidence.mockResolvedValue({name:'fixture.txt',mime:'text/plain',bytes:Buffer.from('fixture evidence')});
});
jest.setTimeout(180000);
test('reviewed method/path identities exactly match the mounted Express route inventory without duplicates',()=>{
 const actual=MOUNTS.flatMap(([prefix,name])=>require('../../routes/pems/'+name).stack.filter(layer=>layer.route).flatMap(layer=>Object.keys(layer.route.methods).filter(method=>layer.route.methods[method]).map(method=>method+' /'+prefix+layer.route.path)));
 actual.push('get /sellers');
 expect(actual.sort()).toEqual(inventory.map(row=>row.method+' '+row.path).sort());
 expect(new Set(actual).size).toBe(actual.length);
});
test('every endpoint denies unauthenticated and missing-capability callers without reaching any service',async()=>{
 for(const row of inventory){
  const service=mocks[row.service][row.operation];
  const missing=await send(row,{actor:null,body:fixture(row)});assertPrivate(missing,401,row);expect(missing.body.code).toBe('TASKS_UNAUTHENTICATED');
  for(const permission of row.permission){
   const denied=await send(row,{actor:{Id:'matrix-actor',permissions:permissions.filter(p=>p!==permission)},body:fixture(row)});
   assertPrivate(denied,403,row);expect(denied.body.success).toBe(false);
  }
  expect(service).not.toHaveBeenCalled();
 }
});
test('all routes reject actor injection and unexpected query fields before service dispatch',async()=>{
 for(const row of inventory){
  const service=mocks[row.service][row.operation];
  const denied=await send(row,{query:'?actorId=other-user',body:fixture(row)});
  assertPrivate(denied,400,row);expect(denied.body.success).toBe(false);expect(service).not.toHaveBeenCalled();
 }
});
test('all versioned JSON writes require a well-formed command receipt and reject unrecognized body fields',async()=>{
 for(const row of inventory.filter(row=>row.kind==='command')){
  const service=mocks[row.service][row.operation];
  for(const body of [{},{...fixture(row),expectedRevision:'0'},{...fixture(row),expectedRevision:-1},{...fixture(row),requestId:'bad/id'},{...fixture(row),actorId:'other-user'}]){
   const result=await send(row,{body});assertPrivate(result,400,row);expect(service).not.toHaveBeenCalled();
  }
 }
});
test('real router handlers dispatch authenticated identity, preserve route IDs and response envelopes',async()=>{
 for(const row of inventory){
  const service=mocks[row.service][row.operation];service.mockClear();
  const exportDownload=row.kind==='binary'&&row.operation==='exportWorkspace';
  if(exportDownload)service.mockResolvedValueOnce({format:'csv',data:'ASIN,Seller'});
  const result=await send(row,{body:fixture(row)});
  assertPrivate(result,200,row);expect(service).toHaveBeenCalledTimes(1);
  if(row.service==='workspaceDirectory')expect(service).toHaveBeenCalledWith('matrix-actor');
  else{
   const args=service.mock.calls[0][0];expect(args.actorId).toBe('matrix-actor');
   if(row.kind==='command'){expect(args.requestId).toBe(command.requestId);expect(args.expectedRevision).toBe(0);}
   if(row.operation==='bulkUpdateFromSheet')expect(args).toEqual({actorId:'matrix-actor',taskId:'fixture-id',
    ...command,fileName:'resolutions.csv',fileBuffer:resolutionFile});
   for(const match of row.path.matchAll(/:(\w+)/g)){
    const key=match[1];
    if(key==='taskId'&&row.operation==='requestHandoff')expect(args.handoff.taskId).toBe('fixture-id');
    else expect(args[key]).toBe('fixture-id');
   }
  }
  if(row.kind==='binary'){expect(result.headers['content-disposition']).toContain('attachment;');expect(result.text||result.body.toString()).toBe(exportDownload?'ASIN,Seller':'fixture evidence');}
  else expect(result.body).toEqual({success:true,data:marker});
 }
});
test('Buy Box bulk resolutions require a task-bound multipart command and a single supported file',async()=>{
 const endpoint=root+'/r5/buy-box/tasks/fixture-id/bulk-update';
 const service=mocks.r5BuyBoxService.bulkUpdateFromSheet;
 const fields={requestId:command.requestId,expectedRevision:'0'};
 const upload=(form=fields)=>request(app).post(endpoint).field(form);
 const wrongType=await request(app).post(endpoint).send(command);
 expect(wrongType.status).toBe(415);
 for(const response of [
  await upload(),
  await upload({expectedRevision:'0'}).attach('bulkFile',resolutionFile,'resolutions.csv'),
  await upload({...fields,expectedRevision:'-1'}).attach('bulkFile',resolutionFile,'resolutions.csv'),
  await upload({...fields,actorId:'another-employee'}).attach('bulkFile',resolutionFile,'resolutions.csv'),
  await upload().attach('file',resolutionFile,'resolutions.csv'),
  await upload().attach('bulkFile',resolutionFile,'resolutions.txt'),
 ]){
  expect(response.status).toBe(400);
  expect(response.body.success).toBe(false);
 }
 const oversized=await upload().attach('bulkFile',Buffer.alloc(20*1024*1024+1),'resolutions.xlsx');
 expect(oversized.status).toBe(413);
 expect(service).not.toHaveBeenCalled();
 service.mockRejectedValueOnce(Object.assign(new Error('This task is outside your scope.'),{status:403,code:'TASKS_FORBIDDEN'}));
 const denied=await upload().attach('bulkFile',resolutionFile,'resolutions.csv');
 expect(denied.status).toBe(403);
 expect(denied.body).toMatchObject({success:false,code:'TASKS_FORBIDDEN'});
});
test('Buy Box GET downloads and selected POST exports keep their distinct HTTP contracts',async()=>{
 const XLSX=require('xlsx');
 const {exportFile}=require('../../services/tasks/r5AffectedItems');
 const exportWorkspace=mocks.r5BuyBoxService.exportWorkspace;
 const endpoint=root+'/r5/buy-box/tasks/fixture-id/export';
 const items=[{id:'item-one',asin:'B000000001',sellerName:'Seller One',stockLevel:0}];
 exportWorkspace.mockImplementation(async options=>exportFile(items,options.format,options.taskId));
 const filters={sellerId:'seller-1',stock:'OUT_OF_STOCK',search:'Seller One',outcome:'OPEN',cause:'UNKNOWN',disposition:'INVESTIGATING',proofStatus:'PENDING'};
 const csv=await request(app).get(endpoint).query(filters);
 expect(csv.status).toBe(200);
 expect(csv.headers['content-disposition']).toBe('attachment; filename="buybox-fixture-id.csv"');
 expect(csv.headers['content-type']).toMatch(/^text\/csv/);
 expect(csv.text).toBe(exportFile(items,'csv','fixture-id').data);
 expect(exportWorkspace).toHaveBeenCalledWith({actorId:'matrix-actor',taskId:'fixture-id',format:'csv',...filters});
 const json=await request(app).get(endpoint).query({format:'JSON'});
 expect(json.status).toBe(200);
 expect(json.headers['content-disposition']).toBe('attachment; filename="buybox-fixture-id.json"');
 expect(json.headers['content-type']).toMatch(/^application\/json/);
 expect(json.body).toEqual(items);
 const excel=await request(app).get(endpoint).query({format:'xlsx'}).buffer(true).parse((res,done)=>{
  const chunks=[];
  res.on('data',chunk=>chunks.push(chunk));
  res.on('error',done);
  res.on('end',()=>done(null,Buffer.concat(chunks)));
 });
 expect(excel.status).toBe(200);
 expect(excel.headers['content-disposition']).toBe('attachment; filename="buybox-fixture-id.xlsx"');
 expect(excel.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 const sheet=XLSX.read(excel.body,{type:'buffer'}).Sheets['Affected ASINs'];
 expect(XLSX.utils.sheet_to_json(sheet)[0]).toMatchObject({ASIN:'B000000001',Seller:'Seller One','Recorded stock quantity':0});
 const post=await request(app).post(endpoint).send({format:'json',filters,itemIds:['item-one']});
 expect(post.status).toBe(200);
 expect(post.headers['content-disposition']).toBeUndefined();
 expect(post.body).toEqual({success:true,data:exportFile(items,'json','fixture-id')});
 expect(exportWorkspace).toHaveBeenLastCalledWith({actorId:'matrix-actor',taskId:'fixture-id',format:'json',filters,itemIds:['item-one']});
 exportWorkspace.mockRejectedValueOnce(Object.assign(new Error('Outside this task portfolio.'),{status:403,code:'TASKS_FORBIDDEN'}));
 const denied=await request(app).get(endpoint).query({format:'xlsx'});
 expect(denied.status).toBe(403);
 expect(denied.headers['content-disposition']).toBeUndefined();
 expect(denied.body).toMatchObject({success:false,code:'TASKS_FORBIDDEN'});
});
test('scalar paging, URI, malformed JSON, unsupported type, and missing success data fail safely',async()=>{
 for(const query of ['?page=0','?page=100001','?limit=101','?limit=1&limit=2','?page[]=1','?page=1.5']){
  const response=await request(app).get(root+'/r14/operations/overview'+query);expect(response.status).toBe(400);
 }
 const malformed=await request(app).post(root+'/core/drafts').type('json').send('{"private":"secret"');
 expect(malformed.status).toBe(400);expect(malformed.body.code).toBe('TASKS_INVALID_JSON');expect(JSON.stringify(malformed.body)).not.toContain('secret');
 const form=await request(app).post(root+'/core/drafts').type('form').send(command);expect(form.status).toBe(415);
 const uri=await request(app).get(root+'/core/templates/%ZZ');expect(uri.status).toBe(400);expect(uri.headers['cache-control']).toBe('private, no-store');
 mocks.r14OperationsService.status.mockResolvedValueOnce(undefined);
 const missing=await request(app).get(root+'/r14/operations/status');expect(missing.status).toBe(502);expect(missing.body.code).toBe('TASKS_INVALID_RESPONSE');
});
test('known service conflicts and unavailable dependencies retain status/code, unknown errors do not expose SQL or tokens',async()=>{
 for(const row of inventory.filter(row=>row.operation==='status')){
  const fn=mocks[row.service][row.operation];
  for(const status of [403,404,409,503]){
   fn.mockRejectedValueOnce(Object.assign(Error(status===503?'sensitive source token':'Current task state conflicts.'),{code:'TASKS_FIXTURE_'+status,status}));
   const r=await send(row);assertPrivate(r,status,row);expect(r.body.code).toBe('TASKS_FIXTURE_'+status);expect(JSON.stringify(r.body)).not.toContain('sensitive source token');
  }
  fn.mockRejectedValueOnce(Error('private SQL credentials'));
  const r=await send(row);assertPrivate(r,500,row);expect(JSON.stringify(r.body)).not.toContain('private SQL credentials');
 }
});
test('seller directory pagination is explicit, actor-scoped and bounded',async()=>{
 const r=await request(app).get(root+'/sellers?page=2&limit=25&search=Seller');
 expect(r.status).toBe(200);expect(mocks.workspaceDirectory.directory).toHaveBeenCalledWith('matrix-actor',{page:2,limit:25,search:'Seller'});
 for(const q of ['?page=0','?limit=101','?page=1&page=2','?sellerId=other']){
  expect((await request(app).get(root+'/sellers'+q)).status).toBe(400);
 }
});
