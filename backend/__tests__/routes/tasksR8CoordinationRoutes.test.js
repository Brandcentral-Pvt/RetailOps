'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{
   if(!mockActor.value)return res.status(401).json({success:false});
   req.user=mockActor.value;next();
 },
 requirePermission:cap=>(req,res,next)=>{
   if(!req.user.permissions.includes('*')&&!req.user.permissions.includes(cap))
     return res.status(403).json({success:false});
   next();
 }
}));
jest.mock('../../services/tasks/r8CasesCommunicationsService',()=>({
 status:jest.fn(),publish:jest.fn(),publishedPolicy:jest.fn(),
 assign:jest.fn(),list:jest.fn(),detail:jest.fn(),
 findExisting:jest.fn(),createCase:jest.fn(),caseEvent:jest.fn(),
 caseTimeline:jest.fn(),createConversation:jest.fn(),conversationEvent:jest.fn(),
 conversationTimeline:jest.fn(),sealedSubmission:jest.fn(),
 command:jest.fn(),review:jest.fn()
}));
const svc=require('../../services/tasks/r8CasesCommunicationsService');
const router=require('../../routes/pems/r8CasesCommunicationsRoutes');
const app=express();
app.use(express.json());app.use('/api/pems/r8/coordination',router);
const base='/api/pems/r8/coordination';
beforeEach(()=>{
 mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};
 for(const fn of Object.values(svc))fn.mockReset().mockResolvedValue({
   status:'IN_PROGRESS',externalDeliveryConfirmed:false,businessResolved:false});
});
test('private tasks are filtered by current database actor and exact profile',async()=>{
 const response=await request(app)
   .get(base+'/tasks?profileKey=SUPPORT_CASES&mode=employee&page=2&limit=25');
 expect(response.status).toBe(200);
 expect(response.headers['cache-control']).toBe('private, no-store');
 expect(svc.list).toHaveBeenCalledWith({
   actorId:'worker',profileKey:'SUPPORT_CASES',
   mode:'employee',page:2,limit:25
 });
});
test('employee may record an external case and seller response only in own current task',async()=>{
 const caseRecord={requestId:'case123',expectedRevision:4,
   caseData:{sellerId:'s1',providerAccountId:'provider1',externalCaseId:'t100'}};
 const result=await request(app).post(base+'/tasks/task1/cases').send(caseRecord);
 expect(result.status).toBe(200);
 expect(svc.createCase).toHaveBeenCalledWith({actorId:'worker',taskId:'task1',...caseRecord});
 const event={requestId:'reply100',expectedRevision:5,
   event:{eventType:'RESPONSE_RECORDED',businessVerified:false}};
 expect((await request(app).post(base+
   '/tasks/task1/conversations/conversation1/events').send(event)).status).toBe(200);
 expect(svc.conversationEvent).toHaveBeenCalledWith({
   actorId:'worker',taskId:'task1',conversationId:'conversation1',...event
 });
});
test('manager publication and reviewer approval require distinct granted permissions',async()=>{
 expect((await request(app).post(base+'/templates/v1/publish').send({})).status).toBe(403);
 expect((await request(app).post(base+'/assignments').send({})).status).toBe(403);
 expect((await request(app).post(base+'/tasks/task1/reviews').send({})).status).toBe(403);
 expect(svc.assign).not.toHaveBeenCalled();
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const review={requestId:'r100',expectedRevision:5,
   submissionId:'submitted1',decision:'APPROVE_WORK',feedback:null};
 expect((await request(app).post(base+'/tasks/task1/reviews').send(review)).status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'task1',...review});
 expect((await request(app).post(base+'/tasks/task1/cases').send({})).status).toBe(403);
});
test('provider and seller duplicate lookups stay inside the selected task',async()=>{
 const params='kind=CASE&sellerId=s1&marketplace=amazon.in&provider=AMAZON'+
   '&providerAccountId=account1&externalCaseId=C-0001';
 const response=await request(app).get(base+'/tasks/task1/find-existing?'+params);
 expect(response.status).toBe(200);
 expect(svc.findExisting).toHaveBeenCalledWith({
   actorId:'worker',taskId:'task1',kind:'CASE',sellerId:'s1',
   marketplace:'amazon.in',provider:'AMAZON',
   providerAccountId:'account1',externalCaseId:'C-0001'
 });
 expect((await request(app).get(base+'/tasks/task1/find-existing?'+params+
   '&unscoped=true')).status).toBe(400);
});
test('never accept actor, seller overrides or fabricated delivery flags in top-level commands',async()=>{
 const requestBody={requestId:'ok',expectedRevision:1,action:'START'};
 for(const injection of [{actorId:'admin'},{sellerId:'s2'},
   {deliveryConfirmed:true},{businessResolved:true},
   {providerProof:{trust:'PROVIDER_ATTESTED'}}]){
   expect((await request(app).post(base+'/tasks/t1/commands')
     .send({...requestBody,...injection})).status).toBe(400);
 }
 for(const path of ['/status?actorId=admin',
   '/tasks?profileKey=SUPPORT_CASES&admin=1',
   '/tasks/t1?page=0','/tasks/t1?limit=all',
   '/tasks/t1/submission?source=other']){
   expect((await request(app).get(base+path)).status).toBe(400);
 }
 expect(svc.command).not.toHaveBeenCalled();
});
test('unauthenticated access cannot read seller, contact or provider account data',async()=>{
 mockActor.value=null;
 for(const path of ['/status','/tasks?profileKey=SUPPORT_CASES',
   '/tasks/task1','/tasks/task1/cases/C1/timeline']){
   expect((await request(app).get(base+path)).status).toBe(401);
 }
 expect((await request(app).post(base+'/tasks/task1/conversations')
   .send({})).status).toBe(401);
 expect(svc.detail).not.toHaveBeenCalled();
});
test('database errors are private; route never exposes SQL or external contact secrets',async()=>{
 svc.detail.mockRejectedValue(new Error('private email and DB password for seller'));
 const response=await request(app).get(base+'/tasks/task1');
 expect(response.status).toBe(500);
 expect(JSON.stringify(response.body)).not.toMatch(/private email|DB password|password for seller/);
});
