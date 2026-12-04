'use strict';
const express=require('express'),request=require('supertest');
const inventory=require('../../testUtils/r20RetiredRouteInventory.json');
const {makeRouter:makePems}=require('../../routes/pems/retiredPemsRoutes');
const {makeRouter:makeStandalone}=require('../../routes/retiredStandaloneTasksRoutes');
const auth=(req,res,next)=>{if(req.get('x-actor')!=='fixture')return res.status(401).json({success:false,error:'Login required'});req.user={Id:'fixture'};return next();};
const stub=(label,entries)=>{
 const r=express.Router();
 for(const [method,path] of entries)r[method](path,(req,res)=>res.json({success:true,data:label}));
 return r;
};
let downloads,foundation,read,app;
beforeEach(()=>{
 downloads=jest.fn(()=>stub('scoped historical OOS attachment',[['get','/instances/:id/oos/imports/:importId/download'],['get','/instances/:id/oos/exports/:exportId/download']]));
 foundation=jest.fn(kind=>stub('scoped historical '+kind+' evidence',[['get','/tasks/:taskId/evidence/:evidenceId'],['post','/tasks/:taskId/commands']]));
 read=jest.fn((req,res)=>res.json({success:true,data:['historical dashboard fixture']}));
 const archive=stub('archive',[['get','/status'],['get','/archive']]);
 const bridge=stub('read-only bridge',[['get','/status'],['get','/tasks/:taskId/continuity']]);
 const reconciliation=stub('canonical reconciliation',[['get','/status'],['get','/tasks/:taskId/preview'],['get','/tasks/:taskId/preflight'],['post','/tasks/:taskId/reviews']]);
 const notifications=stub('owned notification compatibility',[['get','/'],['get','/merged'],['post','/:id/read'],['post','/read-all']]);
 app=express();app.use(express.json());
 app.use('/api/tasks-workspace',stub('canonical service',[['get','/r14/operations/status'],['post','/r5/buy-box/assignments']]));
 app.use('/api/tasks',makeStandalone({auth,read}));
 app.use('/api/pems',makePems({auth,archive,oosBridge:bridge,reconciliation,notifications,loadDownloads:downloads,loadFoundationEvidence:foundation}));
 app.use((req,res)=>res.status(418).json({success:true,data:'unexpected fallback'}));
});
const exact=row=>row.path.replace(/:\w+/g,'fixture-id');
test('all retired method/path identities return 410 before a historical controller or fallback loads',async()=>{
 for(const row of inventory.filter(r=>!r.retained)){
  const r=await request(app)[row.method](exact(row)).set('x-actor','fixture').send({});
  expect({endpoint:row.method+' '+row.path,status:r.status,cache:r.headers['cache-control'],code:r.body.code}).toEqual({endpoint:row.method+' '+row.path,status:410,cache:'private, no-store',code:'TASKS_LEGACY_ARCHIVED'});
 }
 expect(downloads).not.toHaveBeenCalled();expect(foundation).not.toHaveBeenCalled();expect(read).not.toHaveBeenCalled();
});
test('read-only archive, exact attachment routes, shared dashboard reader and canonical reconciliation survive retirement',async()=>{
 for(const row of inventory.filter(r=>r.retained)){
  const r=await request(app)[row.method](exact(row)).set('x-actor','fixture');
  expect({endpoint:row.method+' '+row.path,status:r.status}).toEqual({endpoint:row.method+' '+row.path,status:200});
 }
 expect(downloads).toHaveBeenCalledTimes(2);
 expect(foundation.mock.calls.map(x=>x[0]).sort()).toEqual(['employee','oversight']);
 const old=await request(app).get('/api/tasks').set('x-actor','fixture');expect(old.headers['x-tasks-data-scope']).toBe('historical');
 expect((await request(app).get('/api/pems/r15/cutover/archive').set('x-actor','fixture')).status).toBe(200);
 expect((await request(app).get('/api/pems/r6/oos/tasks/fixture-id/continuity').set('x-actor','fixture')).status).toBe(200);
 expect((await request(app).post('/api/pems/r15/cutover/archive').set('x-actor','fixture')).status).toBe(410);
 expect((await request(app).post('/api/pems/r6/oos/tasks/fixture-id/continuity').set('x-actor','fixture')).status).toBe(410);
});
test('unknown methods, old aliases and unauthenticated calls cannot reach retained writers; new API is separate',async()=>{
 for(const [method,path] of [['post','/api/pems/replacement/employee/tasks/t/commands'],['delete','/api/pems/replacement/employee/tasks/t/evidence/e'],['get','/api/pems/unknown'],['post','/api/tasks/generate']]){
  expect((await request(app)[method](path).set('x-actor','fixture')).status).toBe(410);
  expect((await request(app)[method](path)).status).toBe(401);
 }
 expect((await request(app).get('/api/pems/replacement/employee/tasks/t/evidence/e')).status).toBe(401);
 expect(downloads).not.toHaveBeenCalled();expect(foundation).not.toHaveBeenCalled();
 expect((await request(app).get('/api/tasks-workspace/r14/operations/status')).body.data).toBe('canonical service');
 expect((await request(app).post('/api/tasks-workspace/r5/buy-box/assignments')).body.data).toBe('canonical service');
});
