'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {commandInput,evidenceFile}=require('../services/pems/replacementExecutionPersistence');
const {executionEnabled}=require('../services/pems/replacementFoundation');
test('command rejects forged actor, unknown command, unbounded revision and inappropriate output',()=>{
  const c={requestId:'r1',expectedRevision:0,command:'ACCEPT'};
  for(const bad of [{...c,actorId:'admin'},{...c,command:'APPROVE'},{...c,expectedRevision:-1},{...c,output:{}},{...c,activityId:'foreign'}])assert.throws(()=>commandInput(bad),{status:400});
  assert.equal(commandInput(c).commandHash,commandInput(c).commandHash);
});
test('evidence parser accepts bounded matching files and rejects disguised content',()=>{
  const file={name:'proof.pdf',mime:'application/pdf',base64:Buffer.from('%PDF-1.4\nfixture').toString('base64')};
  assert.equal(evidenceFile(file).mime,'application/pdf');
  for(const bad of [{...file,name:'../proof.pdf'},{...file,mime:'image/png'},{...file,base64:'YQ'},{...file,base64:Buffer.alloc(524289).toString('base64')}])assert.throws(()=>evidenceFile(bad),{status:400});
});
test('production hard denial cannot be bypassed by execution flag',()=>{
  const keys=['NODE_ENV','PEMS_REPLACEMENT_FOUNDATION_ENABLED','PEMS_PIN_VIEW_SNAPSHOTS','PEMS_STRICT_ACTIVITY_GATES','PEMS_V2_EXECUTION_ENABLED','PEMS_REPLACEMENT_EXECUTION_ENABLED'];
  const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  try{keys.slice(1).forEach(k=>process.env[k]='true');process.env.NODE_ENV='production';assert.equal(executionEnabled(),false);process.env.NODE_ENV='test';assert.equal(executionEnabled(),true);delete process.env.PEMS_REPLACEMENT_EXECUTION_ENABLED;assert.equal(executionEnabled(),false);}
  finally{for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}}
});

test('idempotency hash ignores JSON object property ordering',()=>{
  const a={requestId:'r',expectedRevision:1,command:'SAVE',activityId:'act',activityRevision:0,output:{b:1,a:false}};
  const b={...a,output:{a:false,b:1}};
  assert.equal(commandInput(a).commandHash,commandInput(b).commandHash);
});
