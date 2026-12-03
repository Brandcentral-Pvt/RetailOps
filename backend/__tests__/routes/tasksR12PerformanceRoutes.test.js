'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false});req.user=mockActor.value;next();},
 requirePermission:name=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(name)?next():res.status(403).json({success:false})
}));
jest.mock('../../services/tasks/r12PerformanceService',()=>Object.fromEntries(['status','publish','publishedPolicy','assign','list','workspace','exportSnapshot','capture','decide','command','review'].map(k=>[k,jest.fn()])));
const svc=require('../../services/tasks/r12PerformanceService'),routes=require('../../routes/pems/r12PerformanceRoutes');
const app=express();app.use(express.json());app.use('/api/pems/r12/performance',routes);
const root='/api/pems/r12/performance';
beforeEach(()=>{mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};Object.values(svc).forEach(fn=>fn.mockReset().mockResolvedValue({businessRecoveryCertified:false}));});
test('bounded page and sealed filter are actor-scoped and private',async()=>{
 const r=await request(app).get(root+'/tasks/t1?snapshotId=snap&page=2&limit=50&filter=PRIORITY&sellerId=s1&search=SKU&sealed=true');
 expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.workspace).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',snapshotId:'snap',page:2,limit:50,filter:'PRIORITY',sellerId:'s1',search:'SKU',sealed:true});
});
test('capture accepts only exact reporting window and server-derived actor',async()=>{
 const b={requestId:'capture1',expectedRevision:3,period:{startDate:'2026-12-01',endDate:'2026-12-02'}};
 expect((await request(app).post(root+'/tasks/t1/capture').send(b)).status).toBe(200);
 expect(svc.capture).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...b});
 for(const extra of [{actorId:'admin'},{sellerIds:['foreign']},{metrics:{revenue:5000}}])expect((await request(app).post(root+'/tasks/t1/capture').send({...b,...extra})).status).toBe(400);
});
test('worker records scoped evidence, never independently reviews',async()=>{
 const d={requestId:'r1',expectedRevision:4,snapshotId:'snap1',decisions:[{subjectKey:'CATALOG:a1',disposition:'FOLLOW_UP'}]};
 expect((await request(app).post(root+'/tasks/t1/decisions').send(d)).status).toBe(200);
 expect(svc.decide).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...d});
 expect((await request(app).post(root+'/tasks/t1/reviews').send({})).status).toBe(403);
 expect((await request(app).post(root+'/templates/v1/publish').send({})).status).toBe(403);
});
test('reviewer submits exact sealed decision and cannot alter worker evidence',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const d={requestId:'review1',expectedRevision:6,submissionId:'sub1',decision:'APPROVE_WORK'};
 expect((await request(app).post(root+'/tasks/t1/reviews').send(d)).status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'t1',...d});
 expect((await request(app).post(root+'/tasks/t1/capture').send({})).status).toBe(403);
});
test('exports bind exact task and sealed flag; source authorization is delegated to service',async()=>{
 svc.exportSnapshot.mockRejectedValue(Object.assign(Error('Source export permission required'),{code:'TASKS_CORE_FORBIDDEN',status:403}));
 expect((await request(app).get(root+'/tasks/t1/export?snapshotId=snap&sealed=true')).status).toBe(403);
 expect(svc.exportSnapshot).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',snapshotId:'snap',sealed:true});
});
test('invalid query and authentication errors fail closed without leaking SQL secrets',async()=>{
 expect((await request(app).get(root+'/tasks/t1?actorId=admin')).status).toBe(400);
 expect((await request(app).get(root+'/tasks/t1?sealed=yes')).status).toBe(400);
 svc.workspace.mockRejectedValue(Error('Private SQL password'));
 const r=await request(app).get(root+'/tasks/t1');expect(r.status).toBe(500);expect(JSON.stringify(r.body)).not.toMatch(/Private SQL password/);
 mockActor.value=null;expect((await request(app).get(root+'/tasks/t1')).status).toBe(401);
});
