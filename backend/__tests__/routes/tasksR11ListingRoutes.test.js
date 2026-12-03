'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false});req.user=mockActor.value;next();},
 requirePermission:name=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(name)?next():res.status(403).json({success:false})
}));
jest.mock('../../services/tasks/r11ListingService',()=>Object.fromEntries(
 ['status','publish','publishedPolicy','assign','list','workspace','catalog','sourceFile','reportFile','createBatch','recordEvent','recordReport','sealedSubmission','command','review'].map(k=>[k,jest.fn()])));
const svc=require('../../services/tasks/r11ListingService'),routes=require('../../routes/pems/r11ListingRoutes');
const app=express();app.use(express.json());app.use('/api/pems/r11/listing',routes);
const root='/api/pems/r11/listing';
beforeEach(()=>{mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};Object.values(svc).forEach(fn=>fn.mockReset().mockResolvedValue({independentlyVerified:false}));});
test('catalog, source and exact task access uses authenticated actor',async()=>{
 const r=await request(app).get(root+'/tasks/t1/catalog?sellerId=s1&search=SKU&page=2&limit=25');
 expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.catalog).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',sellerId:'s1',search:'SKU',page:2,limit:25});
 expect((await request(app).get(root+'/tasks/t1/batches/b1/source')).status).toBe(200);
 expect(svc.sourceFile).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',batchId:'b1'});
});
test('worker creates diffs and source receipts, never approves them',async()=>{
 const b={requestId:'r1',expectedRevision:4,input:{schemaVersion:'RETAILOPS_LISTING_DIFF_CSV_V1',rows:[]}};
 expect((await request(app).post(root+'/tasks/t1/batches').send(b)).status).toBe(200);
 expect(svc.createBatch).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',...b});
 const event={requestId:'r2',expectedRevision:5,evidence:{kind:'SUBMITTED_EXTERNAL'}};
 expect((await request(app).post(root+'/tasks/t1/batches/b1/events').send(event)).status).toBe(200);
 expect(svc.recordEvent).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',batchId:'b1',...event,reviewOnly:false});
 expect((await request(app).post(root+'/tasks/t1/batches/b1/approval').send(event)).status).toBe(403);
 expect((await request(app).post(root+'/tasks/t1/reviews').send({})).status).toBe(403);
});
test('processing report always binds actor, exact task and batch; rejects spoofed status',async()=>{
 const body={requestId:'report1',expectedRevision:5,input:{sourceText:'report'}};
 expect((await request(app).post(root+'/tasks/t1/batches/b1/reports').send(body)).status).toBe(200);
 expect(svc.recordReport).toHaveBeenCalledWith({actorId:'worker',taskId:'t1',batchId:'b1',...body});
 for(const x of [{actorId:'admin'},{batchId:'foreign'},{independentlyVerified:true}])expect((await request(app).post(root+'/tasks/t1/batches/b1/reports').send({...body,...x})).status).toBe(400);
});
test('reviewer may approve exact diff and final submission, not execute external updates',async()=>{
 mockActor.value={Id:'reviewer',permissions:['tasks_view','tasks_approve']};
 const event={requestId:'r2',expectedRevision:5,evidence:{kind:'APPROVE_DIFF',snapshotHash:'a'.repeat(64)}};
 expect((await request(app).post(root+'/tasks/t1/batches/b1/approval').send(event)).status).toBe(200);
 expect(svc.recordEvent).toHaveBeenCalledWith({actorId:'reviewer',taskId:'t1',batchId:'b1',...event,reviewOnly:true});
 expect((await request(app).post(root+'/tasks/t1/batches/b1/events').send(event)).status).toBe(403);
 expect((await request(app).post(root+'/tasks/t1/reviews').send({requestId:'x',expectedRevision:6,submissionId:'sub',decision:'APPROVE_WORK'})).status).toBe(200);
});
test('query validation and authentication do not leak private source information',async()=>{
 expect((await request(app).get(root+'/tasks/t1?actorId=admin')).status).toBe(400);
 svc.workspace.mockRejectedValue(new Error('Private SQL password'));
 const r=await request(app).get(root+'/tasks/t1');expect(r.status).toBe(500);expect(JSON.stringify(r.body)).not.toMatch(/Private SQL password/);
 mockActor.value=null;expect((await request(app).get(root+'/tasks/t1')).status).toBe(401);
});
