'use strict';
const express=require('express');
const request=require('supertest');
const mockActor={value:{Id:'reviewer',permissions:['tasks_view','tasks_approve']}};
jest.mock('../../middleware/auth',()=>({
  auth:(req,res,next)=>{
    if(!mockActor.value)return res.status(401).json({success:false});
    req.user=mockActor.value;next();
  },
  requirePermission:cap=>(req,res,next)=>{
    if(!req.user.permissions.includes(cap)&&!req.user.permissions.includes('*'))
      return res.status(403).json({success:false});
    next();
  }
}));
jest.mock('../../services/tasks/r6LegacyReconciliationService',()=>({
  status:jest.fn(),preview:jest.fn(),preflight:jest.fn(),review:jest.fn()
}));
const service=require('../../services/tasks/r6LegacyReconciliationService');
const router=require('../../routes/pems/r6ReconciliationRoutes');
const app=express();app.use(express.json());
app.use('/api/pems/r6/reconciliation',router);
const base='/api/pems/r6/reconciliation';
beforeEach(()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 jest.resetAllMocks();
 service.status.mockResolvedValue({enabled:true,automatedLegacyClosure:false});
 service.preview.mockResolvedValue({taskId:'task1',items:[],automatedLegacyClosure:false});
 service.preflight.mockResolvedValue({taskId:'task1',cutoverReady:false});
 service.review.mockResolvedValue({legacyClosed:false});
});
test('all routes require a current authenticated actor and prevent cross-role writes',async()=>{
 mockActor.value=null;
 expect((await request(app).get(base+'/status')).status).toBe(401);
 expect((await request(app).get(base+'/tasks/task1/preview')).status).toBe(401);
 expect((await request(app).post(base+'/tasks/task1/reviews').send({})).status).toBe(401);
 mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};
 expect((await request(app).get(base+'/tasks/task1/preview')).status).toBe(200);
 expect((await request(app).post(base+'/tasks/task1/reviews').send({})).status).toBe(403);
 expect(service.review).not.toHaveBeenCalled();
});
test('private preview is bounded and the exact authenticated actor comes from the server',async()=>{
 const r=await request(app).get(base+'/tasks/task1/preview?page=2&limit=20');
 expect(r.status).toBe(200);
 expect(r.headers['cache-control']).toBe('private, no-store');
 expect(service.preview).toHaveBeenCalledWith({
   actorId:'reviewer',taskId:'task1',page:2,limit:20
 });
 expect(r.body.data.automatedLegacyClosure).toBe(false);
});
test('review forwards only pinned evidence hash and audited decision, not user-supplied proof',async()=>{
 const body={requestId:'req123',expectedRevision:4,
  review:{itemId:'item1',snapshotHash:'a'.repeat(64),
    decision:'ACKNOWLEDGED',reason:'Independently reviewed source and incident identity'}};
 const r=await request(app).post(base+'/tasks/task1/reviews').send(body);
 expect(r.status).toBe(200);
 expect(service.review).toHaveBeenCalledWith({
   actorId:'reviewer',taskId:'task1',...body
 });
 expect(r.body.data.legacyClosed).toBe(false);
});
test('body and query injection never reach reconciliation services',async()=>{
 const valid={requestId:'req1',expectedRevision:1,
   review:{itemId:'i1',snapshotHash:'b'.repeat(64),decision:'HOLD',
     reason:'Current evidence is no longer sufficient for a closeout'}};
 for(const extra of [{actorId:'admin'},{legacyClosed:true},{providerProof:{trust:'PROVIDER_ATTESTED'}},
   {sellerId:'s2'},{approvalOverride:true}]){
   expect((await request(app).post(base+'/tasks/task1/reviews').send({...valid,...extra})).status)
     .toBe(400);
 }
 for(const url of [
   '/status?actorId=admin','/tasks/task1/preview?sellerId=s2',
   '/tasks/task1/preview?limit=0','/tasks/task1/preview?unscoped=true'
 ])expect((await request(app).get(base+url)).status).toBe(400);
 expect(service.review).not.toHaveBeenCalled();
});
test('database errors stay private and disabled or revoked mode returns explicit status',async()=>{
 service.preview.mockRejectedValue(new Error('private SQL connection string'));
 let response=await request(app).get(base+'/tasks/task1/preview');
 expect(response.status).toBe(500);
 expect(JSON.stringify(response.body)).not.toMatch(/connection|string/i);
 service.preview.mockRejectedValue(Object.assign(new Error('Reconciliation disabled.'),{
   status:409,code:'TASKS_R6_RECONCILIATION_DISABLED'
 }));
 response=await request(app).get(base+'/tasks/task1/preview');
 expect(response.status).toBe(409);
 mockActor.value={Id:'reviewer',permissions:['tasks_view']};
 response=await request(app).post(base+'/tasks/task1/reviews').send({});
 expect(response.status).toBe(403);
});

test('cutover dry-run report remains task-scoped and does not expose closure controls',async()=>{
  const r=await request(app).get(base+'/tasks/task1/preflight');
  expect(r.status).toBe(200);
  expect(r.headers['cache-control']).toBe('private, no-store');
  expect(service.preflight).toHaveBeenCalledWith({
    actorId:'reviewer',taskId:'task1'
  });
  expect(r.body.data.cutoverReady).toBe(false);
  expect((await request(app).get(base+'/tasks/task1/preflight?sellerId=other')).status)
    .toBe(400);
  expect((await request(app).post(base+'/tasks/task1/preflight').send({close:true})).status)
    .toBe(404);
});
