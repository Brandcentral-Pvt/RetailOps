'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {command,withinWindow,retryDue,checkAction}=require('../services/tasks/portfolioScheduleResolution');
const {partial,terminal,historySql,recordAction,processOne}=require('../services/rulesV2/failureManagement');
const {profiles}=require('../services/tasks/r14OperationsPolicy');
const {eligibleProfiles}=require('../services/tasks/portfolioScheduleFailures');
const base={requestId:'rs22-review',expectedRevision:0,expectedAttempts:1,action:'REVIEWED',reason:'Reviewed seller owner'};
const now=new Date('2026-12-09T05:00:00Z');
const run={AtUtc:'2026-12-09T04:30:00Z',DueAtUtc:'2026-12-09T06:00:00Z'};
test('RS22 validates exact recovery commands and immutable outcomes',()=>{
 assert.deepEqual(command(base),base);
 assert.throws(()=>command({...base,expectedAttempts:4}),{status:400});
 assert.throws(()=>command({...base,taskId:'other-task'}),{status:400});
 assert.throws(()=>command({...base,action:'LINK_TASK'}),{status:400});
 assert.equal(command({...base,action:'LINK_TASK',taskId:'task1'}).taskId,'task1');
 assert.throws(()=>command({...base,reason:'no'}),{status:400});
 assert.equal(withinWindow(run,{graceMinutes:60},now),true);
 assert.equal(withinWindow(run,{graceMinutes:20},now),false);
 assert.equal(withinWindow(run,{graceMinutes:120},new Date(run.DueAtUtc)),false);
 assert.equal(withinWindow(run,{graceMinutes:60},new Date('2026-12-09T04:00:00Z')),false);
 const work={State:'BLOCKED',AttemptCount:1};
 assert.doesNotThrow(()=>checkAction(work,base,[],now));
 assert.throws(()=>checkAction(work,base,[{action:'REVIEWED'}],now),{status:409});
 assert.throws(()=>checkAction(work,{...base,action:'RECOVER'},[{taskId:'existing'}],now),{status:409});
 assert.throws(()=>checkAction({...work,AttemptCount:2},base,[],now),{status:409});
 const pending={State:'PENDING',AttemptCount:1,NextAttemptAtUtc:'2026-12-09T05:30:00Z'},retry={...base,action:'RETRY_NOW'};
 assert.doesNotThrow(()=>checkAction(pending,retry,[],now));
 assert.throws(()=>checkAction(pending,retry,[{action:'RETRY_NOW',attempts:1}],now),{status:409});
 assert.throws(()=>checkAction({...pending,AttemptCount:3},{...retry,expectedAttempts:3},[],now),{status:409});
 assert.throws(()=>checkAction(work,retry,[],now),{status:409});
 assert.match(retryDue('x',true),/fa.AttemptCount=x.AttemptCount/);
 assert.equal(retryDue('x',false),'(x.NextAttemptAtUtc<=@now)');
});
test('RS22 all fourteen native profiles use current source grants',()=>{
 assert.equal(profiles.length,14);
 assert.equal(eligibleProfiles({permissions:['*']}).length,14);
 assert.ok(!eligibleProfiles({permissions:['tasks_view']}).includes('ADS_WALLET_REPORT'));
 assert.ok(!eligibleProfiles({permissions:['tasks_view']}).includes('GMS_ANALYSIS'));
 assert.match(partial('o'),/skippedSellers/);
 assert.match(terminal('o'),/RULES_SCHEDULE_MISSED/);
 assert.match(historySql('o',true),/RulesV2FailureActions/);
 assert.doesNotMatch(historySql('o',false),/FROM dbo.RulesV2FailureActions/);
});
const sql={VarChar:n=>n,NVarChar:n=>n,UniqueIdentifier:'uuid',Int:'int'};
function fixture({ready=true,row={occurrenceId:'11111111-2222-4333-8444-555555555555',ruleId:'rule1',actorId:'manager',kind:'PARTIAL'},lock=0,accepted=1,replayed=0}={}){
 const calls=[];
 const tx={request(){const params={};return {input(k,t,v){params[k]=v;return this;},async query(q){calls.push({q,params:{...params}});if(q.includes('SchemaMigrations'))return {recordset:[{ready:ready?1:0}]};if(q.includes('sp_getapplock'))return {recordset:[{result:lock}]};if(q.includes('SELECT TOP(1) OccurrenceId'))return {recordset:row?[row]:[]};if(q.includes('DECLARE @replayed'))return {recordset:[{accepted,replayed}]};return {recordset:[]};}};}};
 return {tx,calls};
}
test('RS22 product notification is private, attributed to an authorized approver and reconciles atomically',async()=>{
 const f=fixture();assert.deepEqual(await processOne(f.tx,sql,async row=>{assert.equal(row.actorId,'manager');return {allowed:true};}),{processed:true,status:'DELIVERED'});
 const notice=f.calls.find(x=>x.q.includes('INSERT dbo.Notifications'));assert.equal(notice.params.actor,'manager');
 assert.match(notice.params.message,/seller coverage exceptions/);assert.match(notice.params.id,/^pf_[a-f0-9]{40}$/);
 assert.equal(f.calls.at(-1).params.notification,notice.params.id);
 const denied=fixture();assert.deepEqual(await processOne(denied.tx,sql,async()=>({reason:'APPROVER_ACCESS_CHANGED'})),{processed:true,status:'MANAGER_REVIEW'});
 assert.ok(!denied.calls.some(x=>x.q.includes('INSERT dbo.Notifications')));
 for(const options of [{ready:false},{row:null},{lock:-1}]){
  const idle=fixture(options);assert.deepEqual(await processOne(idle.tx,sql,async()=>{throw Error('Must not resolve recipient');}),{processed:false});
 }
});
test('RS22 product action history requires guarded storage and does not overwrite another review',async()=>{
 const input={occurrenceId:'11111111-2222-4333-8444-555555555555',generation:1,attempts:2,actorId:'manager',action:'REVIEWED',reason:'Reviewed actual failure'};
 assert.deepEqual(await recordAction(fixture().tx,sql,input),{replayed:false});
 assert.deepEqual(await recordAction(fixture({replayed:1}).tx,sql,input),{replayed:true});
 await assert.rejects(recordAction(fixture({accepted:0}).tx,sql,input),{status:409});
 await assert.rejects(recordAction(fixture({ready:false}).tx,sql,input),{status:503});
});
