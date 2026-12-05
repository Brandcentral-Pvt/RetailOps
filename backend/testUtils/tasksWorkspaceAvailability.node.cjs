'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const p=require('../services/tasks/workspaceAvailability');
const {rewriteEnv,persistEnv}=require('../scripts/tasksWorkspaceConfig');
const schema={ready:true,work:{verification:[],scheduleSlots:[]}},runtime={ready:true,mode:'OPEN'};
const assess=(mode,overrides={})=>p.activationAssessment({mode,env:{},schema,runtime,evidenceReady:true,...overrides});
test('read workspace defaults on, explicit pause and malformed settings remain closed',()=>{
 assert.equal(p.operationsEnabled({}),true);
 assert.equal(p.operationsEnabled({[p.OPERATIONS_FLAG]:'true'}),true);
 for(const value of ['false','','TRUE','yes',null,1,true])assert.equal(p.operationsEnabled({[p.OPERATIONS_FLAG]:value}),false);
 assert.equal(p.operationsPauseReason({[p.OPERATIONS_FLAG]:'false'}),'OPERATOR_PAUSED');
 assert.equal(p.configurationAssessment({},'workspace').ready,true);
 assert.equal(p.configurationAssessment({[p.OPERATIONS_FLAG]:'false'},'workspace').ready,false);
 assert.equal(p.configurationAssessment({},'manual').ready,false);
});
test('only allowlisted manual or recurring switches are activated; trusted providers never inherit activation',()=>{
 assert.deepEqual(p.requestedFlags('workspace'),[p.OPERATIONS_FLAG]);
 assert.ok(p.requestedFlags('manual').includes('TASKS_R4_MANAGEMENT_ENABLED'));
 assert.ok(p.requestedFlags('manual').includes('TASKS_R4_CALENDAR_ENABLED'));
 assert.equal(p.requestedFlags('manual').includes('TASKS_R18_RECURRENCE_ENABLED'),false);
 assert.ok(p.requestedFlags('recurring').includes('TASKS_R18_RECURRENCE_ENABLED'));
 assert.ok(p.requestedFlags('recurring').includes('TASKS_R26_ATTENTION_ENABLED'));
 assert.ok(p.SPECIALIST_FLAGS.every(k=>p.requestedFlags('all-recurring').includes(k)));
 for(const mode of p.MODES)for(const forbidden of ['TASKS_CANONICAL_CORE_ENABLED','TASKS_R5_TRUSTED_PROVIDER_ENABLED','TASKS_R6_TRUSTED_STOCK_ENABLED','TASKS_R6_VERIFICATION_ENABLED','TASKS_R20_LEGACY_RETIRED','AUTOMATION_ENABLED'])assert.equal(p.requestedFlags(mode).includes(forbidden),false);
 assert.throws(()=>p.requestedFlags('everything'),/Unknown/);
});
test('activation checks live schema, runtime, evidence scanner and pending work',()=>{
 assert.equal(assess('workspace',{evidenceReady:false}).ready,true);
 assert.equal(assess('workspace',{runtime:{ready:false}}).ready,false);
 assert.equal(assess('workspace',{schema:{ready:false}}).ready,false);
 assert.ok(assess('manual',{evidenceReady:false}).blockers.includes('TASK_EVIDENCE_SCANNER_NOT_READY'));
 assert.equal(assess('manual',{runtime:{ready:true,mode:'DRAINING'}}).ready,false);
 assert.equal(assess('manual',{runtime:{ready:true,mode:'RETIRED'}}).ready,false);
 const work={ready:true,work:{verification:[{phase:'R5',state:'PENDING',total:2}],scheduleSlots:[{state:'PENDING',total:3}]}};
 const result=assess('all-recurring',{schema:work});
 assert.equal(result.ready,false);assert.equal(result.pendingSchedules,3);assert.equal(result.pendingBuyBox,2);
 assert.deepEqual(result.blockers,['EXISTING_SCHEDULES_REQUIRE_REVIEW','EXISTING_BUY_BOX_JOBS_REQUIRE_REVIEW']);
 assert.equal(assess('all-recurring',{schema:work,approvePending:true}).ready,true);
 assert.equal(assess('manual',{schema:{ready:true}}).ready,false);
});
test('env rewrite preserves unrelated settings and removes duplicate task keys',()=>{
 const parse=require('dotenv').parse;
 const initial='# keep me\r\nDB_PASSWORD="fixture secret # not a comment"\r\nTASKS_R14_OPERATIONS_ENABLED=false # paused\r\nexport TASKS_R14_OPERATIONS_ENABLED=\'false\'\r\nTASKS_R5_TRUSTED_PROVIDER_ENABLED=false\r\n';
 const updated=rewriteEnv(initial,p.requestedFlags('workspace'),parse);
 assert.equal(parse(updated).DB_PASSWORD,parse(initial).DB_PASSWORD);
 assert.equal(parse(updated).TASKS_R5_TRUSTED_PROVIDER_ENABLED,'false');
 assert.equal(parse(updated).TASKS_R14_OPERATIONS_ENABLED,'true');
 assert.equal(updated.match(/TASKS_R14_OPERATIONS_ENABLED=/g).length,1);
 assert.ok(updated.includes('# keep me'));
 assert.equal(rewriteEnv(updated,p.requestedFlags('workspace'),parse),updated);
 assert.throws(()=>rewriteEnv('TASKS_R14_OPERATIONS_ENABLED=not-a-boolean\n',p.requestedFlags('workspace'),parse),/Unsupported/);
});
test('env updater makes a private backup and refuses concurrent changes',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tasks-config-test-'));
 try{
  const file=path.join(dir,'.env'),original='DB_PASSWORD=fixture\n',next=original+'TASKS_R14_OPERATIONS_ENABLED=true\n';
  fs.writeFileSync(file,original,{mode:0o600});
  const result=persistEnv(file,original,next);
  assert.equal(result.changed,true);assert.equal(fs.readFileSync(file,'utf8'),next);
  const backup=path.join(dir,result.backup);assert.equal(fs.readFileSync(backup,'utf8'),original);
  if(process.platform!=='win32')assert.equal(fs.statSync(backup).mode&0o777,0o600);
  assert.equal(persistEnv(file,next,next).changed,false);
  assert.throws(()=>persistEnv(file,original,next+'EXTRA=false\n'),/concurrently/);
  assert.equal(fs.readFileSync(file,'utf8'),next);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
