'use strict';
const express=require('express');
const supertest=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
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
jest.mock('../../services/tasks/r6OosService',()=>({
 status:jest.fn(),publish:jest.fn(),publishedPolicy:jest.fn(),assign:jest.fn(),
 list:jest.fn(),detail:jest.fn(),recordAction:jest.fn(),command:jest.fn(),review:jest.fn(),
 escalationQueue:jest.fn()
}));
const svc=require('../../services/tasks/r6OosService');
const router=require('../../routes/pems/r6OosRoutes');
const app=express();
app.use(express.json());
app.use('/api/pems/r6/oos-work',router);
const prefix='/api/pems/r6/oos-work';
beforeEach(()=>{
 mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};
 for(const f of Object.values(svc))f.mockReset().mockResolvedValue({status:'ACCEPTED'});
});
test('authenticated current actor controls employee endpoints and private cache',async()=>{
 const r=await supertest(app).get(prefix+'/tasks?page=1&limit=25');
 expect(r.status).toBe(200);
 expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.list).toHaveBeenCalledWith({actorId:'worker',mode:'employee',page:1,limit:25});
 const command={requestId:'request1',expectedRevision:1,action:'ACCEPT'};
 expect((await supertest(app).post(prefix+'/tasks/task1/commands').send(command)).status).toBe(200);
 expect(svc.command).toHaveBeenCalledWith({actorId:'worker',taskId:'task1',...command});
});
test('manager publication and review demand independent relevant capabilities',async()=>{
 const publish={requestId:'publish1',expectedRevision:0,verification:{}};
 expect((await supertest(app).post(prefix+'/templates/v1/publish').send(publish)).status).toBe(403);
 expect((await supertest(app).post(prefix+'/assignments').send({})).status).toBe(403);
 expect((await supertest(app).post(prefix+'/tasks/task1/reviews').send({})).status).toBe(403);
 expect(svc.publish).not.toHaveBeenCalled();
 expect(svc.review).not.toHaveBeenCalled();
});
test('no auth must short-circuit all service actions',async()=>{
 mockActor.value=null;
 for(const action of [
  ['get',prefix+'/status'],['get',prefix+'/tasks'],['get',prefix+'/tasks/task1'],
  ['post',prefix+'/tasks/task1/actions'],['post',prefix+'/tasks/task1/commands']
 ]){
  expect((await supertest(app)[action[0]](action[1])).status).toBe(401);
 }
 expect(svc.list).not.toHaveBeenCalled();
});
test('spoofed seller, actor, item, system proof and unknown fields are rejected',async()=>{
 const valid={requestId:'x',expectedRevision:1,action:'ACCEPT'};
 const extra=[{actorId:'admin'},{sellerId:'other'},
   {proof:{trust:'PROVIDER_ATTESTED'}},{recovered:true}];
 for(const value of extra){
  expect((await supertest(app).post(prefix+'/tasks/task1/commands')
    .send({...valid,...value})).status).toBe(400);
 }
 expect((await supertest(app).get(prefix+'/tasks?actorId=admin')).status).toBe(400);
 expect((await supertest(app).get(prefix+'/tasks/task1?sellerId=s2&override=1')).status).toBe(400);
 expect(svc.command).not.toHaveBeenCalled();
});
test('reviewer observes only authorized server-side request identity',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const form={requestId:'re1',expectedRevision:5,submissionId:'submitted',
  decision:'APPROVE_WORK',feedback:null};
 expect((await supertest(app).post(prefix+'/tasks/task1/reviews').send(form)).status).toBe(200);
 expect(svc.review).toHaveBeenCalledWith({actorId:'reviewer',taskId:'task1',...form});
 expect((await supertest(app).post(prefix+'/tasks/task1/actions').send({})).status).toBe(403);
});
test('unknown server errors are not reflected in private HTTP responses',async()=>{
 svc.detail.mockRejectedValue(new Error('private SQL connection password'));
 const r=await supertest(app).get(prefix+'/tasks/task1');
 expect(r.status).toBe(500);
 expect(JSON.stringify(r.body)).not.toMatch(/password|connection/);
});

test('OOS escalation queue receives only server authenticated reviewer or manager context',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const response=await supertest(app).get(prefix+'/escalations?mode=review&page=2&limit=10');
 expect(response.status).toBe(200);
 expect(response.headers['cache-control']).toBe('private, no-store');
 expect(svc.escalationQueue).toHaveBeenCalledWith({
   actorId:'reviewer',mode:'review',page:2,limit:10
 });
 expect((await supertest(app).get(prefix+'/escalations?actorId=admin')).status).toBe(400);
 expect((await supertest(app).get(prefix+'/escalations?scope=all')).status).toBe(400);
 mockActor.value=null;
 expect((await supertest(app).get(prefix+'/escalations')).status).toBe(401);
});

test('routine monitoring note is forwarded from the authenticated executor only',async()=>{
 const command={requestId:'routine-report',expectedRevision:3,action:'SUBMIT',monitoringNote:'Follow up on unlinked inventory signals.'};
 expect((await supertest(app).post(prefix+'/tasks/task1/commands').send(command)).status).toBe(200);
 expect(svc.command).toHaveBeenCalledWith({actorId:'worker',taskId:'task1',...command});
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 expect((await supertest(app).post(prefix+'/tasks/task1/commands').send(command)).status).toBe(403);
});
