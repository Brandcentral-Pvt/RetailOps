'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false});req.user=mockActor.value;next();},
 requirePermission:name=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(name)?next():res.status(403).json({success:false})
}));
jest.mock('../../services/tasks/r13ReportService',()=>Object.fromEntries(['status','publish','publishedPolicy','assign','destinations','list','workspace','capture','recordWallet','saveNarrative','command','review','exportArtifact','recordDelivery'].map(k=>[k,jest.fn()])));
const svc=require('../../services/tasks/r13ReportService'),routes=require('../../routes/pems/r13ReportRoutes');
const app=express();app.use(express.json());app.use('/api/pems/r13/reports',routes);
const root='/api/pems/r13/reports';
beforeEach(()=>{mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};Object.values(svc).forEach(fn=>fn.mockReset().mockResolvedValue({deliveryConfirmed:false}));});
test('scoped report read and historical capture are private',async()=>{
 const r=await request(app).get(root+'/tasks/t1?captureId=snap');
 expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.workspace).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',captureId:'snap'});
});
test('worker captures approved source and records wallet/narrative only for exact path brand',async()=>{
 const b={requestId:'capture1',expectedRevision:3,rawAds:'normalized source'};
 expect((await request(app).post(root+'/tasks/t1/capture').send(b)).status).toBe(200);
 expect(svc.capture).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...b});
 const e={requestId:'w1',expectedRevision:4,evidence:{kind:'BALANCE_OBSERVED',balanceMinor:0}};
 expect((await request(app).post(root+'/tasks/t1/brands/s1/wallet').send(e)).status).toBe(200);
 expect(svc.recordWallet).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',sellerId:'s1',...e});
 const n={requestId:'n1',expectedRevision:5,captureId:'capture1',input:{shareSummary:'Report'}};
 expect((await request(app).post(root+'/tasks/t1/brands/s1/narrative').send(n)).status).toBe(200);
 expect(svc.saveNarrative).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',sellerId:'s1',...n});
 expect((await request(app).post(root+'/tasks/t1/brands/s1/wallet').send({...e,sellerId:'s2'})).status).toBe(400);
});
test('only authorized managers select and pin reviewed destinations',async()=>{
 expect((await request(app).get(root+'/destinations/s1')).status).toBe(403);
 mockActor.value={Id:'admin',permissions:['*']};
 expect((await request(app).get(root+'/destinations/s1')).status).toBe(200);
 expect(svc.destinations).toHaveBeenCalledWith({actorId:'admin',sellerId:'s1'});
 const b={requestId:'r1',expectedRevision:0,versionId:'v1',assigneeId:'w',reviewerId:'r',sellerIds:['s1'],dueAtUtc:'2026-12-04T12:00:00Z',reportDate:'2026-12-03',brandConfigs:[{sellerId:'s1',destinationId:'c1'}],correctionOfTaskId:null};
 expect((await request(app).post(root+'/assignments').send(b)).status).toBe(200);
 expect(svc.assign).toHaveBeenCalledWith({actorId:'admin',...b});
});
test('independent review and worker delivery are separate mutation permissions',async()=>{
 expect((await request(app).post(root+'/tasks/t1/reviews').send({})).status).toBe(403);
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const b={requestId:'r1',expectedRevision:6,submissionId:'sub1',decision:'APPROVE_WORK'};
 expect((await request(app).post(root+'/tasks/t1/reviews').send(b)).status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'t1',...b});
 expect((await request(app).post(root+'/tasks/t1/artifacts/a1/delivery').send({})).status).toBe(403);
});
test('artifact export delegates exact approval and source permission; delivery never accepts spoofed actor or result',async()=>{
 svc.exportArtifact.mockRejectedValue(Object.assign(Error('Artifact not approved'),{code:'TASKS_CORE_CONFLICT',status:409}));
 expect((await request(app).get(root+'/tasks/t1/artifacts/a1')).status).toBe(409);
 expect(svc.exportArtifact).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',artifactId:'a1'});
 const d={requestId:'d1',expectedRevision:0,evidence:{kind:'ATTEMPTED',artifactHash:'a'.repeat(64)}};
 expect((await request(app).post(root+'/tasks/t1/artifacts/a1/delivery').send(d)).status).toBe(200);
 expect(svc.recordDelivery).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',artifactId:'a1',...d});
 expect((await request(app).post(root+'/tasks/t1/artifacts/a1/delivery').send({...d,deliveryConfirmed:true})).status).toBe(400);
});
test('invalid query and internal error fail closed',async()=>{
 expect((await request(app).get(root+'/tasks/t1?actorId=admin')).status).toBe(400);
 svc.workspace.mockRejectedValue(Error('Private SQL password'));
 const r=await request(app).get(root+'/tasks/t1');expect(r.status).toBe(500);expect(JSON.stringify(r.body)).not.toMatch(/Private SQL password/);
 mockActor.value=null;expect((await request(app).get(root+'/tasks/t1')).status).toBe(401);
});
