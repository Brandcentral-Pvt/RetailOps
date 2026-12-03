'use strict';
const express=require('express'),request=require('supertest');
const actor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
  auth:(req,res,next)=>{
    if(!actor.value)return res.status(401).json({success:false});
    req.user=actor.value;next();
  },
  requirePermission:name=>(req,res,next)=>{
    if(!req.user.permissions.includes('*')&&!req.user.permissions.includes(name))
      return res.status(403).json({success:false});
    next();
  }
}));
jest.mock('../../services/tasks/r9DfService',()=>({
  status:jest.fn(),publish:jest.fn(),publishedPolicy:jest.fn(),
  assign:jest.fn(),importOrders:jest.fn(),findExisting:jest.fn(),
  list:jest.fn(),workspace:jest.fn(),orderTimeline:jest.fn(),
  stage:jest.fn(),recordLabelBatch:jest.fn(),labelBatchDetails:jest.fn(),
  registerManifest:jest.fn(),closeManifest:jest.fn(),sealedSubmission:jest.fn(),
  command:jest.fn(),review:jest.fn()
}));
const svc=require('../../services/tasks/r9DfService');
const routes=require('../../routes/pems/r9DfRoutes');
const app=express();app.use(express.json());app.use('/api/pems/r9/df',routes);
const root='/api/pems/r9/df';
beforeEach(()=>{
 actor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};
 for(const fn of Object.values(svc))fn.mockReset().mockResolvedValue({
   businessDelivered:false,carrierHandoverIndependentlyVerified:false
 });
});
test('private DF seller orders are scoped to server actor, task, page and selected seller',async()=>{
 const response=await request(app).get(root+'/tasks/task1?page=2&limit=25&sellerId=s1');
 expect(response.status).toBe(200);
 expect(response.headers['cache-control']).toBe('private, no-store');
 expect(svc.workspace).toHaveBeenCalledWith({
   actorId:'worker',taskId:'task1',sellerId:'s1',page:2,limit:25
 });
});
test('employee can record source shipments and partial label outcomes but not approve them',async()=>{
 const importBody={requestId:'r1',expectedRevision:4,
   orders:[{sellerId:'s1',externalOrderId:'order1'}]};
 let response=await request(app).post(root+'/tasks/task1/orders').send(importBody);
 expect(response.status).toBe(200);
 expect(svc.importOrders).toHaveBeenCalledWith({actorId:'worker',taskId:'task1',...importBody});
 const batch={requestId:'r2',expectedRevision:5,
   batch:{batchReference:'batch1',items:[{orderId:'o1',outcome:'FAILED'}]}};
 response=await request(app).post(root+'/tasks/task1/label-batches').send(batch);
 expect(response.status).toBe(200);
 expect(svc.recordLabelBatch).toHaveBeenCalledWith({actorId:'worker',taskId:'task1',...batch});
 expect((await request(app).post(root+'/tasks/task1/reviews').send({})).status).toBe(403);
 expect((await request(app).post(root+'/templates/v1/publish').send({})).status).toBe(403);
 expect((await request(app).post(root+'/assignments').send({})).status).toBe(403);
});
test('independent review and global manager version publication use separate capabilities',async()=>{
 actor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const review={requestId:'review1',expectedRevision:5,
   submissionId:'submission1',decision:'APPROVE_WORK',feedback:null};
 const response=await request(app).post(root+'/tasks/t1/reviews').send(review);
 expect(response.status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'t1',...review});
 expect((await request(app).post(root+'/tasks/t1/stages').send({})).status).toBe(403);
 actor.value={Id:'admin',permissions:['tasks_view','tasks_manage']};
 const publish={requestId:'pub1',expectedRevision:0,processing:{timeZone:'Asia/Kolkata'}};
 expect((await request(app).post(root+'/templates/v1/publish').send(publish)).status).toBe(200);
 expect(svc.publish).toHaveBeenCalledWith({actorId:'admin',versionId:'v1',...publish});
 expect((await request(app).post(root+'/tasks/t1/stages').send({})).status).toBe(403);
});
test('manual manifest create and closure remain typed, task-scoped external records',async()=>{
 const manifest={requestId:'m1',expectedRevision:2,manifest:{
   externalManifestId:'manifest1',method:'MANUAL_SCAN'
 }};
 expect((await request(app).post(root+'/tasks/t1/manifests').send(manifest)).status).toBe(200);
 expect(svc.registerManifest).toHaveBeenCalledWith({
   actorId:'worker',taskId:'t1',...manifest
 });
 const close={requestId:'m2',expectedRevision:3,externalReceipt:'real-ref',
   occurredAtUtc:'2026-12-03T10:00:00.000Z',note:'External portal manifest closure'};
 expect((await request(app).post(root+'/tasks/t1/manifests/m1/close').send(close)).status).toBe(200);
 expect(svc.closeManifest).toHaveBeenCalledWith({
   actorId:'worker',taskId:'t1',manifestId:'m1',...close
 });
});
test('unknown seller, actor override, price write and fake carrier success cannot reach mutation service',async()=>{
 for(const x of [{actorId:'admin'},{sellerId:'s2'},
   {dispatchConfirmed:true},{customerAddress:'private'},
   {carrierDeliveryCertified:true},{zplUrl:'https://unsupported.example'}]){
   expect((await request(app).post(root+'/tasks/t1/stages').send({
     requestId:'a',expectedRevision:2,evidence:{orderId:'o1'},...x
   })).status).toBe(400);
 }
 for(const suffix of [
   '/status?actorId=admin','/tasks?includeAll=true',
   '/tasks/t1?sellerIds=s2','/tasks/t1?limit=0',
   '/tasks/t1/orders/o1/timeline?scope=global'
 ]){
   expect((await request(app).get(root+suffix)).status).toBe(400);
 }
 expect(svc.stage).not.toHaveBeenCalled();
});
test('unauthenticated users never see seller invoices, carrier or shipment source',async()=>{
 actor.value=null;
 for(const suffix of ['/status','/tasks','/tasks/t1',
   '/tasks/t1/orders/o1/timeline','/tasks/t1/label-batches/b1']){
   expect((await request(app).get(root+suffix)).status).toBe(401);
 }
 expect((await request(app).post(root+'/tasks/t1/orders').send({})).status).toBe(401);
});
test('internal SQL credentials and actual shipping secrets are redacted on server errors',async()=>{
 svc.workspace.mockRejectedValue(new Error(
   'Private SQL connection contains customer address and access token'));
 const response=await request(app).get(root+'/tasks/t1');
 expect(response.status).toBe(500);
 expect(JSON.stringify(response.body)).not.toMatch(/customer address|access token|Private SQL/);
});
