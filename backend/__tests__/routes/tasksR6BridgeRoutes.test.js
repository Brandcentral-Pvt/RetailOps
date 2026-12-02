'use strict';

const express=require('express');
const request=require('supertest');
const mockActor={current:{Id:'worker',permissions:['tasks_view']}};
jest.mock('../../middleware/auth',()=>({
  auth:(req,res,next)=>{
    if(!mockActor.current)return res.status(401).json({success:false,error:'Authentication required'});
    req.user=mockActor.current;next();
  },
  requirePermission:permission=>(req,res,next)=>{
    if(!req.user.permissions.includes('*')&&!req.user.permissions.includes(permission))
      return res.status(403).json({success:false,error:'Permission required'});
    next();
  }
}));
jest.mock('../../services/tasks/r6LegacyOosBridge',()=>({
  status:jest.fn(),
  continuity:jest.fn()
}));
const bridge=require('../../services/tasks/r6LegacyOosBridge');
const router=require('../../routes/pems/r6OosBridgeRoutes');
const app=express();
app.use(express.json());
app.use('/api/pems/r6/oos',router);

beforeEach(()=>{
  mockActor.current={Id:'worker',permissions:['tasks_view']};
  jest.clearAllMocks();
  bridge.status.mockResolvedValue({enabled:true,canonicalR6ExecutionEnabled:false});
  bridge.continuity.mockResolvedValue({
    task:{id:'task1'},sellers:[{id:'s1',marketplace:'amazon.in'}],
    incidents:[],recoveryCertification:'UNAVAILABLE_PENDING_TRUSTED_SOURCE'
  });
});
test('status and continuity reject missing auth and missing current permission',async()=>{
  mockActor.current=null;
  expect((await request(app).get('/api/pems/r6/oos/status')).status).toBe(401);
  expect((await request(app).get('/api/pems/r6/oos/tasks/task1/continuity')).status).toBe(401);
  mockActor.current={Id:'worker',permissions:['tasks_execute']};
  expect((await request(app).get('/api/pems/r6/oos/status')).status).toBe(403);
  expect((await request(app).get('/api/pems/r6/oos/tasks/task1/continuity')).status).toBe(403);
  expect(bridge.status).not.toHaveBeenCalled();
  expect(bridge.continuity).not.toHaveBeenCalled();
});
test('private reads use server authenticated actor, exact task and bounded paging',async()=>{
  const a=await request(app).get('/api/pems/r6/oos/status');
  expect(a.status).toBe(200);
  expect(a.headers['cache-control']).toBe('private, no-store');
  expect(bridge.status).toHaveBeenCalledWith({actorId:'worker'});
  const b=await request(app).get('/api/pems/r6/oos/tasks/task1/continuity?page=2&limit=20');
  expect(b.status).toBe(200);
  expect(b.body.data.recoveryCertification).toBe('UNAVAILABLE_PENDING_TRUSTED_SOURCE');
  expect(bridge.continuity).toHaveBeenCalledWith({
    actorId:'worker',taskId:'task1',page:2,limit:20
  });
});
test('spoofed actor and seller query parameters cannot reach business service',async()=>{
  for(const suffix of [
    '/status?actorId=admin','/tasks/task1/continuity?actorId=admin',
    '/tasks/task1/continuity?sellerId=other','/tasks/task1/continuity?page=0',
    '/tasks/task1/continuity?limit=any'
  ]){
    const response=await request(app).get('/api/pems/r6/oos'+suffix);
    expect(response.status).toBe(400);
  }
  expect(bridge.status).not.toHaveBeenCalled();
  expect(bridge.continuity).not.toHaveBeenCalled();
});
test('service revocation and disabled mode propagate without exposing private data',async()=>{
  bridge.continuity.mockRejectedValue(Object.assign(new Error('Task operation is not authorized.'),{
    status:403,code:'TASK_FOUNDATION_FORBIDDEN'
  }));
  const forbidden=await request(app).get('/api/pems/r6/oos/tasks/task1/continuity');
  expect(forbidden.status).toBe(403);
  expect(forbidden.body.data).toBeUndefined();
  bridge.continuity.mockRejectedValue(Object.assign(new Error('R6 legacy continuity is disabled.'),{
    status:409,code:'TASKS_R6_BRIDGE_DISABLED'
  }));
  const disabled=await request(app).get('/api/pems/r6/oos/tasks/task1/continuity');
  expect(disabled.status).toBe(409);
  expect(disabled.body.data).toBeUndefined();
});
test('unknown database errors are private and never reflected into the HTTP response',async()=>{
  bridge.continuity.mockRejectedValue(new Error('SELECT secret from production'));
  const response=await request(app).get('/api/pems/r6/oos/tasks/task1/continuity');
  expect(response.status).toBe(500);
  expect(response.body.error).toBe('The continuity view is currently unavailable.');
  expect(JSON.stringify(response.body)).not.toContain('production');
});
