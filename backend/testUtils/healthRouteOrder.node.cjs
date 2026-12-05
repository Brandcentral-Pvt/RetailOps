'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
test('public health routes precede every mounted API router without bypassing security middleware',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const business=source.indexOf("app.use('/api/tasks-workspace', require('./routes/tasksWorkspaceRoutes'));");
 assert.ok(business>0);
 for(const route of ['/api/health','/api/health/gms','/api/health/ads','/api/health/ads-imports','/api/health/liveness','/api/health/readiness']){
  const index=source.indexOf("app.get('"+route+"',");
  assert.ok(index>source.indexOf('app.use(httpsRedirect);')&&index>source.indexOf('app.use(requestGuard);')&&index<business,route);
  assert.equal(source.split("app.get('"+route+"',").length,2,route);
 }
 assert.ok(business<source.indexOf("app.use('/api', dataRoutes);"));
});
