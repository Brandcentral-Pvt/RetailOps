'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/portfolioSchedulePolicy');
const {profiles}=require('../services/tasks/r14OperationsPolicy');
const {issuePortfolio,assertAdmissionContext}=require('../services/tasks/r18AdmissionContext');
const calendar={id:'calendar',revision:1,definition:{name:'Approved India calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5],startLocal:'09:00',endLocal:'18:00',closedDates:[]}};
const now=new Date('2026-12-09T00:00:00Z');
const definition=profileKey=>({profileKey,policy:{assignment:{strategy:'SELLER_OWNER',assigneeIds:null},review:{mode:'HUMAN',routing:'SUPERVISOR'},schedule:{frequency:'MANUAL',calendarId:'calendar',timeZone:'Asia/Kolkata'},deadlines:{workingMinutes:120}}});
const input=profileKey=>({sellerScope:'ALL_ASSIGNED',versionId:'v1',calendarId:'calendar',calendarRevision:1,frequency:'DAILY',localTime:'10:00',weekdays:null,monthDay:null,startDate:'2026-12-10',graceMinutes:60,reason:'Reviewed all-seller workflow',taskRule:{name:'All seller work',trigger:profileKey==='OOS_REPLENISHMENT'?'OPEN_OOS':'NO_OPEN_TASK'}});
test('all fourteen native workflows use one ongoing portfolio approval, without seller or employee selectors',()=>{
 for(const profile of profiles){
  const cfg=input(profile.profileKey),d=definition(profile.profileKey);
  const first=p.forecast(cfg,d,calendar,now);
  assert.equal(first.config.sellerScope,'ALL_ASSIGNED');
  for(const field of ['sellerIds','assigneeId','reviewerId','endDate'])assert.equal(Object.hasOwn(first.config,field),false);
  assert.equal(first.slots[0].localDate,'2026-12-10');
  assert.equal(first.slots[0].atUtc,'2026-12-10T04:30:00.000Z');
  const next=p.forecast(first.config,d,calendar,new Date(first.slots[0].atUtc),first.slots[0].localDate);
  assert.equal(next.slots[0].localDate,'2026-12-11');
  assert.deepEqual(next.config,first.config);
  for(const patch of [{sellerIds:['s1']},{assigneeId:'worker'},{reviewerId:'reviewer'},{endDate:'2026-12-31'},{sellerScope:'SELECTED'}])
   assert.throws(()=>p.normalize({...cfg,...patch},profile.profileKey),{status:400});
  assert.throws(()=>p.forecast(cfg,{...d,policy:{...d.policy,assignment:{strategy:'EXPLICIT',assigneeIds:['worker']},review:{mode:'HUMAN',reviewerId:'reviewer'}}},calendar,now),{status:409});
 }
});
test('report settings do not define seller scope or invent a wallet account',()=>{
 const cfg=p.normalize({...input('ADS_WALLET_REPORT'),reportSettings:[{sellerId:'s1',walletAccountRef:'reviewed-account'}]},'ADS_WALLET_REPORT');
 assert.equal(p.reportConfig(cfg,'s1','ADS_WALLET_REPORT').walletAccountRef,'reviewed-account');
 assert.equal(p.reportConfig(cfg,'new-seller','ADS_WALLET_REPORT'),null);
 assert.deepEqual(p.reportConfig(input('GMS_DAILY_REPORT'),'new-seller','GMS_DAILY_REPORT'),{sellerId:'new-seller',walletAccountRef:null,walletThresholdMinor:null,destinationId:null});
 assert.throws(()=>p.normalize({...input('GMS_DAILY_REPORT'),reportSettings:[{sellerId:'s1',walletAccountRef:'foreign'}]},'GMS_DAILY_REPORT'),{status:400});
});
test('native portfolio assignment context is exact, deterministic and cannot be fabricated in HTTP',()=>{
 const tx={request(){}},args={runId:'r1',assigneeId:'worker',reviewerId:'reviewer',sellerIds:['s2','s1'],atUtc:'2026-12-10T04:30:00.000Z'};
 const a=issuePortfolio(tx,args),b=issuePortfolio(tx,{...args,sellerIds:['s1','s2']});
 assert.equal(a.requestId,b.requestId);
 assert.equal(a.kind,'PORTFOLIO');assert.doesNotThrow(()=>assertAdmissionContext(a,a.requestId,['s1','s2']));
 assert.throws(()=>assertAdmissionContext(a,a.requestId,['s1']),{status:400});
 assert.throws(()=>assertAdmissionContext({...a},a.requestId,['s1','s2']),{status:400});
 assert.throws(()=>assertAdmissionContext(null,a.requestId),{status:400});
});
