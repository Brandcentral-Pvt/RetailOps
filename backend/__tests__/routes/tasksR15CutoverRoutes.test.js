'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false});req.user=mockActor.value;next();},
 requirePermission:name=>(req,res,next)=>req.user.permissions.includes(name)?next():res.status(403).json({success:false})
}));
jest.mock('../../services/tasks/r15CutoverService',()=>({status:jest.fn(),archive:jest.fn()}));
const svc=require('../../services/tasks/r15CutoverService'),routes=require('../../routes/pems/r15CutoverRoutes');
const app=express();app.use('/api/pems/r15/cutover',routes);const root='/api/pems/r15/cutover';
beforeEach(()=>{mockActor.value={Id:'worker',permissions:['tasks_view']};svc.status.mockReset().mockResolvedValue({mode:'ARCHIVED',epoch:2});svc.archive.mockReset().mockResolvedValue({readOnly:true,rows:[]});});
test('status and archive use server actor and no-store',async()=>{
 const s=await request(app).get(root+'/status');expect(s.status).toBe(200);expect(s.headers['cache-control']).toBe('private, no-store');
 expect(svc.status).toHaveBeenCalledWith({actorId:'worker'});
 const r=await request(app).get(root+'/archive?taskId=old1');expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.archive).toHaveBeenCalledWith({actorId:'worker',page:undefined,limit:undefined,search:'',taskId:'old1'});
});
test('scope tampering, stale auth and direct cutover mutation are denied',async()=>{
 expect((await request(app).get(root+'/archive?actorId=admin')).status).toBe(400);
 expect((await request(app).get(root+'/archive?page=0')).status).toBe(400);
 expect((await request(app).post(root+'/transition').send({mode:'ARCHIVED'})).status).toBe(404);
 svc.archive.mockRejectedValue(Object.assign(Error('Not authorized'),{code:'TASKS_CORE_FORBIDDEN',status:403}));
 expect((await request(app).get(root+'/archive?taskId=foreign')).status).toBe(403);
 mockActor.value=null;expect((await request(app).get(root+'/status')).status).toBe(401);
});
test('unexpected SQL error is sanitized',async()=>{
 svc.archive.mockRejectedValue(Error('Private DB connection credentials'));
 const r=await request(app).get(root+'/archive');expect(r.status).toBe(500);expect(JSON.stringify(r.body)).not.toContain('Private DB connection credentials');
});
