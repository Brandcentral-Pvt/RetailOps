'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{
   if(!mockActor.value)return res.status(401).json({success:false});
   req.user=mockActor.value;next();
 },
 requirePermission:permission=>(req,res,next)=>{
   if(!req.user.permissions.includes('*')&&!req.user.permissions.includes(permission))
     return res.status(403).json({success:false});
   next();
 }
}));
jest.mock('../../services/tasks/r7AspService',()=>({
 status:jest.fn(),publish:jest.fn(),publishedPolicy:jest.fn(),
 importBaseline:jest.fn(),assign:jest.fn(),list:jest.fn(),workspace:jest.fn(),
 sealedSheet:jest.fn(),
 observe:jest.fn(),command:jest.fn(),review:jest.fn(),createHandoff:jest.fn(),
 vendorReport:jest.fn(),recheck:jest.fn()
}));
const svc=require('../../services/tasks/r7AspService');
const router=require('../../routes/pems/r7AspRoutes');
const app=express();app.use(express.json());app.use('/api/pems/r7/asp',router);
const root='/api/pems/r7/asp';
beforeEach(()=>{
 mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};
 for(const f of Object.values(svc))f.mockReset().mockResolvedValue({status:'ACCEPTED'});
});
test('private ASP pages only consume current actor, filter and valid paging',async()=>{
 let r=await request(app).get(root+'/tasks?mode=employee&page=2&limit=20');
 expect(r.status).toBe(200);
 expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.list).toHaveBeenCalledWith({
   actorId:'worker',mode:'employee',page:2,limit:20
 });
 r=await request(app).get(root+'/tasks/task123?sellerId=s1&page=1&limit=50');
 expect(r.status).toBe(200);
 expect(svc.workspace).toHaveBeenCalledWith({
   actorId:'worker',taskId:'task123',sellerId:'s1',page:1,limit:50
 });
});
test('employee can record only typed observed ASP and task commands, not approvals',async()=>{
 const observation={requestId:'req1',expectedRevision:3,observation:{
   itemId:'item1',source:'BRAND_CENTRAL',price:'105.01'
 }};
 expect((await request(app).post(root+'/tasks/t1/observations').send(observation)).status).toBe(200);
 expect(svc.observe).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...observation});
 expect((await request(app).post(root+'/tasks/t1/reviews').send({})).status).toBe(403);
 expect((await request(app).post(root+'/assignments').send({})).status).toBe(403);
 expect((await request(app).post(root+'/tasks/t1/handoffs').send({})).status).toBe(403);
});
test('only authorized operations manager may publish and import approved prices',async()=>{
 mockActor.value={Id:'manager',permissions:['tasks_view','tasks_manage']};
 const baseline={requestId:'baseline1',expectedRevision:0,rows:[{price:'100.00'}]};
 expect((await request(app).post(root+'/templates/v7/baselines').send(baseline)).status).toBe(200);
 expect(svc.importBaseline).toHaveBeenCalledWith({
   actorId:'manager',versionId:'v7',...baseline
 });
 const assign={requestId:'assign1',expectedRevision:0,
   versionId:'v7',assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1']};
 expect((await request(app).post(root+'/assignments').send(assign)).status).toBe(200);
 expect(svc.assign).toHaveBeenCalledWith({actorId:'manager',...assign});
 expect((await request(app).post(root+'/tasks/t1/observations').send({})).status).toBe(403);
});
test('only current task approver can reach line-manager dispute decision endpoint',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const data={requestId:'review1',expectedRevision:4,submissionId:'submission1',
   decisions:[{itemId:'item1',decision:'APPROVE_DISPUTE'}]};
 const r=await request(app).post(root+'/tasks/t1/reviews').send(data);
 expect(r.status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'t1',...data});
 expect((await request(app).post(root+'/tasks/t1/commands').send({})).status).toBe(403);
});
test('vendor reply and recheck require employee execution and exact handoff route',async()=>{
 const form={requestId:'recheck1',expectedRevision:7,observation:{itemId:'item1'}};
 expect((await request(app).post(root+'/tasks/task1/handoffs/h1/recheck').send(form)).status).toBe(200);
 expect(svc.recheck).toHaveBeenCalledWith({
   actorId:'worker',taskId:'task1',handoffId:'h1',...form
 });
});
test('body and query injection cannot submit self-certified price proof or arbitrary seller scope',async()=>{
 for(const injected of [{actorId:'admin'},{sellerId:'another'},
   {providerProof:{trust:'PROVIDER_ATTESTED'}},{marketplaceWrite:true}]){
   const r=await request(app).post(root+'/tasks/t1/observations').send({
     requestId:'v',expectedRevision:2,observation:{itemId:'x'},...injected
   });
   expect(r.status).toBe(400);
 }
 for(const path of ['/status?actorId=admin',
   '/tasks?admin=true','/tasks/t1?scope=all',
   '/tasks/t1?limit=0','/tasks/t1?limit=invalid']){
   expect((await request(app).get(root+path)).status).toBe(400);
 }
 expect(svc.observe).not.toHaveBeenCalled();
});
test('revoked identity and database error are not leaked in ASP responses',async()=>{
 mockActor.value=null;
 for(const path of ['/status','/tasks','/tasks/task1']){
   expect((await request(app).get(root+path)).status).toBe(401);
 }
 mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};
 svc.workspace.mockRejectedValue(new Error('SELECT private source credentials from production'));
 const r=await request(app).get(root+'/tasks/task1');
 expect(r.status).toBe(500);
 expect(JSON.stringify(r.body)).not.toMatch(/credentials|SELECT|production/);
});

test('sealed ASP review can read only current, server authorized original price facts',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const response=await request(app).get(root+'/tasks/task1/sealed-sheet');
 expect(response.status).toBe(200);
 expect(response.headers['cache-control']).toBe('private, no-store');
 expect(svc.sealedSheet).toHaveBeenCalledWith({actorId:'reviewer',taskId:'task1'});
 expect((await request(app).get(root+'/tasks/task1/sealed-sheet?sellerId=other')).status)
   .toBe(400);
 expect((await request(app).post(root+'/tasks/task1/sealed-sheet').send({close:true})).status)
   .toBe(404);
});
