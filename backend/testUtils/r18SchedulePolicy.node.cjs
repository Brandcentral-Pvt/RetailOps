'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const rules=require('../services/tasks/r18SchedulePolicy');
const planner=require('../services/tasks/r4CalendarPlanner');
const {profiles}=require('../services/tasks/r14OperationsPolicy');
const {requestIdentity,issue,assertAdmissionContext}=require('../services/tasks/r18AdmissionContext');
const calendar={id:'calendar',revision:1,definition:{name:'Reviewed work calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5],startLocal:'09:00',endLocal:'18:00',closedDates:['2026-12-07']}};
function definition(profileKey){return {profileKey,policy:{schedule:{frequency:'MANUAL',calendarId:'calendar',timeZone:'Asia/Kolkata'},assignment:{strategy:'EXPLICIT',assigneeIds:['worker']},review:{reviewerId:'reviewer'},deadlines:{workingMinutes:120}}};}
function input(profileKey){let extras={};if(profileKey==='MANAGEMENT_REQUEST')extras={category:'GENERAL',objective:'Review current seller stock',successCriteria:'Evidence recorded for review',deliverableKind:'TEXT',deliverableLabel:'Seller stock evidence',minimumEvidence:0};if(profileKey==='ADS_WALLET_REPORT')extras={brandConfigs:[{sellerId:'s1',walletAccountRef:'approved-account',walletThresholdMinor:100}]};if(profileKey==='GMS_DAILY_REPORT')extras={brandConfigs:[{sellerId:'s1'}]};
 return {versionId:'v1',assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s1'],calendarId:'calendar',calendarRevision:1,frequency:'DAILY',localTime:'17:00',weekdays:null,monthDay:null,missedRun:'SKIP',startDate:'2026-12-04',endDate:'2026-12-08',graceMinutes:30,reason:'Reviewed recurring workload',extras};}
const build=(profile,override={})=>rules.buildPlan({input:{...input(profile),...override},definition:definition(profile),templateId:'template',calendar,now:new Date('2026-12-04T00:00:00Z')});
test('all 14 profiles require explicit policy and create stable date-specific schedule identities',()=>{
 assert.equal(profiles.length,14);
 for(const p of profiles){
  const result=build(p.profileKey);
  assert.deepEqual(result.slots.map(s=>s.state),['PENDING','DEFERRED','DEFERRED','DEFERRED','PENDING']);
  assert.equal(result.slots[0].atUtc,'2026-12-04T11:30:00.000Z');
  assert.equal(result.slots[0].dueAtUtc,'2026-12-08T04:30:00.000Z');
  assert.equal(new Set(result.slots.map(s=>s.requestId)).size,5);
  assert.equal(build(p.profileKey,{versionId:'v2'}).slots[0].requestId,result.slots[0].requestId);
 }
});
test('manual and event schedules are not silently converted, and invalid approvals are rejected',()=>{
 for(const patch of [{frequency:'MANUAL'},{frequency:'EVENT'},{calendarRevision:2},{assigneeId:'reviewer'},{sellerIds:['s1','s1']},{localTime:'18:00'},{endDate:'2027-12-04'},{graceMinutes:0},{extras:{actorId:'admin'}}]){
  assert.throws(()=>build('BUY_BOX_RECOVERY',patch));
 }
 assert.throws(()=>build('ADS_WALLET_REPORT',{extras:{brandConfigs:[{sellerId:'s1'}]}}));
 assert.throws(()=>build('GMS_DAILY_REPORT',{extras:{brandConfigs:[{sellerId:'s1',walletThresholdMinor:1}]}}));
});
test('missed runs never create catch-up tasks after the reviewed grace or deadline',()=>{
 const slot=build('BUY_BOX_RECOVERY').slots[0];
 const t=Date.parse(slot.atUtc);
 assert.equal(rules.decision(slot,new Date(t-1),30),'WAIT');
 assert.equal(rules.decision(slot,new Date(t),30),'ADMIT');
 assert.equal(rules.decision(slot,new Date(t+31*60000),30),'MISSED');
 assert.equal(rules.decision({...slot,dueAtUtc:slot.atUtc},new Date(t),30),'MISSED');
});
test('calendar closure, weekly and monthly policies are explicit',()=>{
 const w=build('BUY_BOX_RECOVERY',{frequency:'WEEKLY',weekdays:[2]});assert.deepEqual(w.slots.map(s=>s.localDate),['2026-12-08']);
 assert.throws(()=>build('BUY_BOX_RECOVERY',{frequency:'TWICE_WEEKLY',weekdays:[2]}));
 assert.throws(()=>build('BUY_BOX_RECOVERY',{frequency:'MONTHLY',monthDay:31,startDate:'2026-02-01',endDate:'2026-02-28'}));
});
test('internal scheduled context is not available to public command payloads',()=>{
 const slot={templateId:'template',assigneeId:'worker',localDate:'2026-12-04',atUtc:'2026-12-04T11:30:00.000Z'};
 const req=requestIdentity(slot);
 assert.throws(()=>assertAdmissionContext(null,req));
 assert.throws(()=>assertAdmissionContext({requestId:req},req));
 const context=issue({request(){}},slot);
 assert.doesNotThrow(()=>assertAdmissionContext(context,req));
 assert.throws(()=>assertAdmissionContext(context,'different'));
});

test('general schedule rejects a weakened proof policy and one-time custom versions before enrollment',()=>{
 const d=definition('MANAGEMENT_REQUEST');d.policy.evidence={minimumCount:1};
 const cfg=input('MANAGEMENT_REQUEST');
 const args={definition:d,templateId:'template',calendar,now:new Date('2026-12-04T00:00:00Z')};
 assert.throws(()=>rules.buildPlan({...args,input:cfg}),/minimum proof count/);
 const valid={...cfg,extras:{...cfg.extras,minimumEvidence:1}};
 assert.ok(rules.buildPlan({...args,input:valid}).slots.length);
 assert.throws(()=>rules.buildPlan({...args,input:valid,definition:{...d,oneOff:true}}),/one-time/);
});

test('R34 affected-only OOS recurrence is explicit and preserves historical empty extras',()=>{
 const old=rules.normalizedInput(input('OOS_REPLENISHMENT'),'OOS_REPLENISHMENT');
 assert.deepEqual(old.extras,{});
 const reviewed=build('OOS_REPLENISHMENT',{extras:{onlyAffected:true}});
 assert.deepEqual(reviewed.config.extras,{onlyAffected:true});
 assert.deepEqual(rules.normalizedInput(reviewed.config,'OOS_REPLENISHMENT'),reviewed.config);
 assert.throws(()=>build('OOS_REPLENISHMENT',{extras:{onlyAffected:false}}));
 assert.throws(()=>build('BUY_BOX_RECOVERY',{extras:{onlyAffected:true}}));
});
test('R34 affected seller selection never widens the approved seller scope',()=>{
 const {affectedSellerIds}=require('../services/tasks/r6AssignmentSources');
 assert.deepEqual(affectedSellerIds(['s1','s2','s3'],[{sellerId:'s3'},{sellerId:'s1'},{sellerId:'s3'}]),['s1','s3']);
 assert.deepEqual(affectedSellerIds(['s1'],[]),[]);
 assert.throws(()=>affectedSellerIds(['s1'],[{sellerId:'unapproved'}]),/unapproved seller/);
});

test('R37 named task automation pins approved trigger without changing historical schedule serialization',()=>{
 const {hash}=require('../services/tasks/canonicalContracts');
 const old=rules.normalizedInput(input('BUY_BOX_RECOVERY'),'BUY_BOX_RECOVERY');
 assert.equal(Object.hasOwn(old,'taskRule'),false);
 assert.equal(hash(old),hash(rules.normalizedInput(old,'BUY_BOX_RECOVERY')));
 const rule={name:'Daily Buy Box check',trigger:'NO_OPEN_TASK'};
 const result=build('BUY_BOX_RECOVERY',{taskRule:rule});
 assert.deepEqual(result.config.taskRule,rule);
 assert.notEqual(hash(result.config),hash(old));
 assert.equal(result.slots[0].requestId,build('BUY_BOX_RECOVERY').slots[0].requestId);
 const inventory=build('OOS_REPLENISHMENT',{taskRule:{name:'New stock issue',trigger:'OPEN_OOS'}});
 assert.deepEqual(inventory.config.extras,{onlyAffected:true});
 assert.deepEqual(rules.normalizedInput(inventory.config,'OOS_REPLENISHMENT'),inventory.config);
 for(const taskRule of [{name:'Wrong trigger',trigger:'OPEN_OOS'},{name:'Arbitrary SQL',trigger:'SQL'},{name:'x',trigger:'SCHEDULED'},{name:'Injected',trigger:'SCHEDULED',query:'SELECT *'}])assert.throws(()=>build('BUY_BOX_RECOVERY',{taskRule}));
 assert.throws(()=>build('OOS_REPLENISHMENT',{taskRule:{name:'Wrong mode',trigger:'SCHEDULED'}}));
});
test('R37 named rules require both effective rules grants while existing schedules remain compatible',()=>{
 const {assertRuleManager}=require('../services/tasks/taskAutomationPolicy');
 const config={taskRule:{name:'Daily work',trigger:'SCHEDULED'}};
 assert.doesNotThrow(()=>assertRuleManager({Id:'admin',permissions:['tasks_manage']},{}));
 for(const permissions of [['tasks_manage'],['rules_view'],['rules_manage']])assert.throws(()=>assertRuleManager({Id:'admin',permissions},config),{status:403});
 assert.doesNotThrow(()=>assertRuleManager({Id:'admin',permissions:['rules_view','rules_manage']},config));
});
test('R37 conditions use exact scope and defer when open work or duplicate rule dates exist',async()=>{
 const {hasOpenWork,assertNoRuleOverlap,assertAspSource}=require('../services/tasks/taskAutomationPolicy');
 const sql={VarChar:()=>0,NVarChar:()=>0,Bit:0,DateTime2:()=>0,MAX:-1};
 const fixture=rows=>{const params={};let statement;const req={input:(k,t,v)=>{params[k]=v;return req;},query:async q=>{statement=q;return {recordset:rows};}};return {tx:{request:()=>req},params,statement:()=>statement};};
 const seller=fixture([{present:1}]);assert.equal(await hasOpenWork(seller.tx,sql,{profileKey:'BUY_BOX_RECOVERY',sellerIds:['s1']}),true);
 assert.equal(seller.params.profile,'BUY_BOX_RECOVERY');assert.equal(seller.params.sellers,'["s1"]');assert.match(seller.statement(),/PemsTaskBrands/);
 const team=fixture([]);assert.equal(await hasOpenWork(team.tx,sql,{profileKey:'MANAGEMENT_REQUEST',sellerIds:[],teamId:'team1'}),false);assert.match(team.statement(),/PemsTaskInternalScopes/);
 const data={profileKey:'BUY_BOX_RECOVERY',config:{sellerIds:['s1'],taskRule:{name:'Daily work',trigger:'SCHEDULED'}},slots:[{localDate:'2026-12-08'}]};
 await assert.rejects(assertNoRuleOverlap(seller.tx,sql,data),{status:409});
 assert.equal(seller.params.dates,'["2026-12-08"]');
 await assert.doesNotReject(assertNoRuleOverlap(team.tx,sql,data));
 await assert.rejects(assertAspSource(team.tx,sql,{versionId:'v1',sellerIds:['s1']},new Date()),{status:409});
 await assert.rejects(assertAspSource(fixture([{sellerId:'s1',n:201}]).tx,sql,{versionId:'v1',sellerIds:['s1']},new Date()),{status:409});
 await assert.doesNotReject(assertAspSource(fixture([{sellerId:'s1',n:1}]).tx,sql,{versionId:'v1',sellerIds:['s1']},new Date()));
});

test('RS20 ongoing named workflow approvals have no end date and plan rolling windows for every profile',()=>{
 for(const profile of profiles){
   const cfg=input(profile.profileKey);
   delete cfg.endDate;
   cfg.taskRule={name:'Reviewed ongoing work',trigger:profile.profileKey==='OOS_REPLENISHMENT'?'OPEN_OOS':'NO_OPEN_TASK'};
   const args={input:cfg,definition:definition(profile.profileKey),templateId:'template',calendar,now:new Date('2026-12-04T00:00:00Z')};
   const initial=rules.buildPlan(args);
   assert.equal(Object.hasOwn(initial.config,'endDate'),false);
   assert.equal(initial.plannedThrough,'2027-01-17');
   assert.equal(initial.slots.length,45);
   const renewal=rules.buildPlan({...args,rangeStart:'2027-01-18',now:new Date('2027-01-01T00:00:00Z')});
   assert.equal(renewal.slots[0].localDate,'2027-01-18');
   assert.equal(renewal.plannedThrough,'2027-03-03');
   assert.deepEqual(renewal.config,initial.config);
   assert.equal(new Set([...initial.slots,...renewal.slots].map(s=>s.requestId)).size,90);
   assert.throws(()=>rules.buildPlan({...args,input:{...cfg,frequency:'MONTHLY',monthDay:31}}));
   assert.throws(()=>rules.buildPlan({...args,input:{...cfg,missedRun:'MANUAL_REPLAY'}}));
 }
 const legacy=build('BUY_BOX_RECOVERY');assert.equal(legacy.config.endDate,'2026-12-08');assert.equal(Object.hasOwn(legacy,'plannedThrough'),false);
});
