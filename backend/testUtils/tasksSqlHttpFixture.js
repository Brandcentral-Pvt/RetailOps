'use strict';
// Test-only harness: synthetic incoming login, real service, SQL and scope resolution.
const express=require('express'),request=require('supertest');
const {prepareResponse,workspaceError}=require('../services/tasks/httpContract');
function makeSqlHttp({prefix,makeRouter,service,permissions}){
 const root='/api/tasks-workspace/'+prefix,app=express();
 const auth=(req,res,next)=>{
  const Id=req.get('x-fixture-actor');if(!Id)return res.status(401).json({success:false});
  req.user={Id,permissions:permissions(Id)};return next();
 };
 const requirePermission=name=>(req,res,next)=>req.user.permissions.includes('*')||req.user.permissions.includes(name)?next():res.status(403).json({success:false});
 app.use('/api/tasks-workspace',prepareResponse);app.use(express.json({limit:'10mb'}));
 app.use(root,makeRouter({core:service,svc:service,auth,requirePermission}));app.use(workspaceError);
 return (actor,method,path,body)=>{
  let call=request(app)[method](root+path);
  if(actor)call=call.set('x-fixture-actor',actor);
  if(body!==undefined)call=call.send(body);
  return call;
 };
}
module.exports={makeSqlHttp};
