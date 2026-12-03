'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false});req.user=mockActor.value;next();},
 requirePermission:name=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(name)?next():res.status(403).json({success:false})
}));
jest.mock('../../services/tasks/r10PoService',()=>Object.fromEntries(
 ['status','publish','publishedPolicy','assign','importLines','event','followupCommand','list','workspace','timeline','sealedSubmission','command','review'].map(k=>[k,jest.fn()])));
const svc=require('../../services/tasks/r10PoService'),routes=require('../../routes/pems/r10PoRoutes');
const app=express();app.use(express.json());app.use('/api/pems/r10/po',routes);
const root='/api/pems/r10/po';
beforeEach(()=>{mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};Object.values(svc).forEach(fn=>fn.mockReset().mockResolvedValue({externallyVerified:false}));});
test('scoped PO task query and timeline use authenticated actor only',async()=>{
 const r=await request(app).get(root+'/tasks/t1?page=2&limit=25&sellerId=s1');
 expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.workspace).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',page:2,limit:25,sellerId:'s1'});
 expect((await request(app).get(root+'/tasks/t1/lines/l1/timeline')).status).toBe(200);
 expect(svc.timeline).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',lineId:'l1'});
});
test('worker imports and records evidence, never reviews or publishes',async()=>{
 const b={requestId:'r1',expectedRevision:4,lines:[{sellerId:'s1'}]};
 expect((await request(app).post(root+'/tasks/t1/lines').send(b)).status).toBe(200);
 expect(svc.importLines).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...b});
 const e={requestId:'r2',expectedRevision:5,evidence:{kind:'SELLER_ACCEPTED'}};
 expect((await request(app).post(root+'/tasks/t1/lines/l1/events').send(e)).status).toBe(200);
 expect(svc.event).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',lineId:'l1',...e});
 expect((await request(app).post(root+'/tasks/t1/reviews').send({})).status).toBe(403);
 expect((await request(app).post(root+'/templates/v1/publish').send({})).status).toBe(403);
});
test('followup commands are typed and worker scoped, spoofed actor and external success rejected',async()=>{
 const b={requestId:'r3',expectedRevision:5,action:'CREATE',input:{kind:'MANUAL_PO'}};
 expect((await request(app).post(root+'/tasks/t1/followups').send(b)).status).toBe(200);
 expect(svc.followupCommand).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...b});
 for(const x of [{actorId:'admin'},{invoiceVerified:true},{accountingUploaded:true}])expect((await request(app).post(root+'/tasks/t1/followups').send({...b,...x})).status).toBe(400);
});
test('independent review and manager permissions remain separate',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const b={requestId:'r',expectedRevision:10,submissionId:'s1',decision:'APPROVE_WORK',feedback:null};
 expect((await request(app).post(root+'/tasks/t1/reviews').send(b)).status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'t1',...b});
 expect((await request(app).post(root+'/tasks/t1/lines').send({})).status).toBe(403);
 mockActor.value={Id:'admin',permissions:['tasks_view','tasks_manage']};
 expect((await request(app).post(root+'/templates/v1/publish').send({requestId:'p',expectedRevision:0,processing:{}})).status).toBe(200);
});
test('unknown query, authentication and internal errors are rejected without data leakage',async()=>{
 expect((await request(app).get(root+'/tasks/t1?actorId=admin')).status).toBe(400);
 svc.workspace.mockRejectedValue(new Error('Private SQL password'));
 const r=await request(app).get(root+'/tasks/t1');
 expect(r.status).toBe(500);expect(JSON.stringify(r.body)).not.toMatch(/Private SQL password/);
 mockActor.value=null;expect((await request(app).get(root+'/tasks/t1')).status).toBe(401);
});
