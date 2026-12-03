'use strict';
const express=require('express'),request=require('supertest');
const mockActor={value:{Id:'worker',permissions:['tasks_view','tasks_execute']}};
jest.mock('../../middleware/auth',()=>({
 auth:(req,res,next)=>{if(!mockActor.value)return res.status(401).json({success:false});req.user=mockActor.value;next();},
 requirePermission:name=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(name)?next():res.status(403).json({success:false})
}));
jest.mock('../../services/tasks/r14OperationsService',()=>({status:jest.fn(),overview:jest.fn(),exportWorkload:jest.fn()}));
const svc=require('../../services/tasks/r14OperationsService'),routes=require('../../routes/pems/r14OperationsRoutes');
const app=express();app.use('/api/pems/r14/operations',routes);const root='/api/pems/r14/operations';
beforeEach(()=>{mockActor.value={Id:'worker',permissions:['tasks_view','tasks_execute']};Object.values(svc).forEach(fn=>fn.mockReset().mockResolvedValue({enabled:true}));});
test('current actor and private headers are used by status and scoped overview',async()=>{
 const r=await request(app).get(root+'/overview?mode=employee&profile=GMS_DAILY_REPORT&page=2&limit=25&actionPage=3&actionLimit=50');
 expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
 expect(svc.overview).toHaveBeenCalledWith({actorId:'worker',mode:'employee',profile:'GMS_DAILY_REPORT',page:2,limit:25,actionPage:3,actionLimit:50});
 expect((await request(app).get(root+'/status')).status).toBe(200);expect(svc.status).toHaveBeenCalledWith({actorId:'worker'});
});
test('arbitrary actor IDs, seller injection and array queries are rejected before service access',async()=>{
 for(const q of ['actorId=admin','sellerIds=s2','page=-1','limit=1.5','profile=A&profile=B'])expect((await request(app).get(root+'/overview?'+q)).status).toBe(400);
 expect(svc.overview).not.toHaveBeenCalled();
});
test('management export is separately permission gated',async()=>{
 expect((await request(app).get(root+'/export?mode=management')).status).toBe(403);
 mockActor.value={Id:'admin',permissions:['tasks_view','tasks_manage']};
 expect((await request(app).get(root+'/export?mode=management&bucket=OVERDUE')).status).toBe(200);
 expect(svc.exportWorkload).toHaveBeenCalledWith({actorId:'admin',mode:'management',bucket:'OVERDUE'});
});
test('current permission loss and unavailable source fail closed',async()=>{
 svc.overview.mockRejectedValue(Object.assign(Error('Current permission revoked'),{code:'TASKS_CORE_FORBIDDEN',status:403}));
 expect((await request(app).get(root+'/overview')).status).toBe(403);
 svc.overview.mockRejectedValue(Error('Private SQL credentials'));
 const r=await request(app).get(root+'/overview');expect(r.status).toBe(500);expect(JSON.stringify(r.body)).not.toContain('Private SQL credentials');
 mockActor.value=null;expect((await request(app).get(root+'/overview')).status).toBe(401);
});
