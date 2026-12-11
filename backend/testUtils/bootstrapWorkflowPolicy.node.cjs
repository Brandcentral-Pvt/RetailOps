'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const p=require('../services/tasks/bootstrapWorkflowPolicy');
const contracts=require('../services/tasks/canonicalContracts');
const master=require('../services/tasks/masterTemplateSource').loadMaster();
const {buildPlan}=require('../services/tasks/r18SchedulePolicy');
const cli=require('../scripts/bootstrapTasks');
const calendar={id:'calendar-1',revision:1,hash:'a'.repeat(64),definition:{name:'Approved test calendar',timeZone:'Asia/Kolkata',workingDays:[1,2,3,4,5,6],startLocal:'09:00',endLocal:'18:00',closedDates:[]}};
const fixture=()=>cli.initialConfig('admin',calendar,new Date('2026-12-05T00:00:00Z'));
const approved=(key,o)=>({...o,processing:key==='ASP_RECONCILIATION'?{taxBasis:'INCLUSIVE',unitBasis:'EACH'}:key==='PO_LIFECYCLE'?{priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH',allowPartialLines:true,allowPartialInvoices:false}:o.processing});
test('all fourteen master SOPs produce validated canonical and specialist settings with real financial choices',async()=>{
 const {applyStandardSettings}=await import('../../src/modules/tasks/utils/simpleTemplateSettings.mjs');
 const c=fixture();assert.equal(Object.keys(c.workflows).length,14);
 assert.equal(cli.validateConfig(c),c);
 for(const source of master.profiles){
  const key=source.profileKey,o=approved(key,c.workflows[key]);
  const before=structuredClone(source.definition);
  const d=p.preparedDefinition({definition:source.definition,actorId:'admin',calendar,options:o,standard:applyStandardSettings}).value;
  assert.deepEqual(source.definition,before,key);
  assert.deepEqual(d.source,before.source,key);
  for(const a of before.activities)assert.deepEqual(d.activities.find(x=>x.key===a.key),a,key);
  assert.equal(contracts.readiness(d).policyComplete,true,key);
  const processing=p.processingFor(key,d,calendar,o);
  const entry={key,versionId:'version-1',definition:d,processing};
  const body=p.publicationArgs(key,{id:'version-1',templateId:'template-1',revision:0},'admin','test-command',processing);
  if(key==='BUY_BOX_RECOVERY'){assert.equal(processing.catalogMonitoring,true);assert.deepEqual(processing.merchantMappings,[]);assert.equal(body.verification,undefined);}
  if(o.frequency!=='MANUAL'){
   c.workflows[key]=o;
   const input=cli.scheduleInput(c,calendar,entry,{assigneeId:'employee',reviewerId:'supervisor',sellerIds:['seller-1']},{'seller-1':{walletAccountRef:'verified-test-account',destinationId:'destination-1'}});
   const plan=buildPlan({input,definition:d,templateId:'template-1',calendar,now:new Date('2026-12-05T00:00:00Z')});
   assert.ok(plan.slots.some(s=>s.state==='PENDING'),key);
   assert.equal(plan.config.reviewerId,'supervisor');
   if(key==='PO_LIFECYCLE')assert.deepEqual(plan.config.weekdays,[1,4]);
  }
 }
});
test('unknown price basis blocks publication; source choices are not silently replaced',async()=>{
 const {applyStandardSettings}=await import('../../src/modules/tasks/utils/simpleTemplateSettings.mjs');
 for(const key of ['ASP_RECONCILIATION','PO_LIFECYCLE']){
  const source=master.profiles.find(x=>x.profileKey===key),options=p.defaults(key);
  const d=p.preparedDefinition({definition:source.definition,actorId:'admin',calendar,options,standard:applyStandardSettings}).value;
  assert.throws(()=>p.processingFor(key,d,calendar,options),key);
 }
 const source=master.profiles.find(x=>x.profileKey==='BUY_BOX_RECOVERY');
 const d=structuredClone(source.definition);d.policy={...d.policy,schedule:{calendarId:'another-calendar',timeZone:'Asia/Kolkata'}};
 assert.throws(()=>p.preparedDefinition({definition:d,actorId:'admin',calendar,options:p.defaults(d.profileKey),standard:applyStandardSettings}),/different working calendar/);
});
test('unique current employee and supervisor groups; ambiguous and oversized portfolios are blocked',()=>{
 const route=(assigneeId,reviewerId)=>({assigneeId,reviewerId});
 const r=p.groupRoutes([
  {sellerId:'s2',routes:[route('w1','r1')]},{sellerId:'s1',routes:[route('w1','r1')]},
  {sellerId:'s3',routes:[route('w2','r2'),route('w3','r3')]},{sellerId:'s4',routes:[]},
  {sellerId:'s5',routes:[route('w4','r4')]},{sellerId:'s6',routes:[route('w4','r5')]},
  ...Array.from({length:21},(_,i)=>({sellerId:'large'+i,routes:[route('w5','r6')]}))
 ]);
 assert.deepEqual(r.groups,[{assigneeId:'w1',reviewerId:'r1',sellerIds:['s1','s2']}]);
 assert.equal(r.blocked.length,4);
});
test('default workload is staggered; listing and management remain on-demand; date horizon is bounded',()=>{
 const c=fixture(),items=Object.values(c.workflows).filter(x=>x.frequency!=='MANUAL').sort((a,b)=>a.localTime.localeCompare(b.localTime));
 assert.equal(items.length,11);assert.equal(c.workflows.MANAGEMENT_REQUEST.frequency,'MANUAL');
 assert.equal(c.workflows.LISTING_MANUAL.frequency,'MANUAL');assert.equal(c.workflows.LISTING_BULK.frequency,'MANUAL');
 assert.ok(items.reduce((n,x)=>n+x.workingMinutes,0)<=540);
 const mins=t=>Number(t.slice(0,2))*60+Number(t.slice(3,5));
 for(let i=1;i<items.length;i++)assert.ok(mins(items[i].localTime)>=mins(items[i-1].localTime)+items[i-1].workingMinutes);
 assert.throws(()=>cli.validateConfig({...c,endDate:'2027-12-01'}),/90 days/);
 assert.throws(()=>cli.validateConfig({...c,allAmazonSellers:false,sellerIds:[]}),/seller IDs/);
});
test('existing identical active schedules are reused; overlapping seller or worker slots never duplicate',()=>{
 const input={assigneeId:'worker',reviewerId:'supervisor',sellerIds:['s1'],versionId:'v1'};
 const slot={localDate:'2026-12-08'};
 const existing={planId:'p1',templateId:'t1',profileKey:'BUY_BOX_RECOVERY',assigneeId:'worker',state:'ACTIVE',config:input,dates:[slot.localDate]};
 const proposed={templateId:'t1',profileKey:'BUY_BOX_RECOVERY',input,slots:[slot]};
 assert.deepEqual(cli.collision([existing],proposed),{reused:'p1'});
 assert.match(cli.collision([{...existing,state:'STOPPED'}],proposed).block,/Overlaps/);
 assert.match(cli.collision([existing],{...proposed,input:{...input,reviewerId:'new-supervisor'}}).block,/Overlaps/);
 assert.match(cli.collision([existing],{...proposed,templateId:'t2',input:{...input,assigneeId:'new-owner'}}).block,/Overlaps/);
 assert.deepEqual(cli.collision([existing],{...proposed,profileKey:'SUPPORT_CASES'}),{});
 const a=cli.requestId('plan',{b:1,a:2}),b=cli.requestId('plan',{a:2,b:1});
 assert.equal(a,b);assert.ok(a.length<=50);
});

test('R34 summarizes repeated routing errors without losing exact profile or stage',()=>{
 const rows=[{profile:'DF_ORDER_OPERATIONS',stage:'ASSIGNMENT',sellerId:'s1',reason:'No eligible owner/supervisor pair'},
 {profile:'DF_ORDER_OPERATIONS',stage:'ASSIGNMENT',sellerId:'s2',reason:'No eligible owner/supervisor pair'},
 {profile:'ASP_RECONCILIATION',stage:'TEMPLATE',reason:'Price basis required'},
 {profile:'DF_ORDER_OPERATIONS',stage:'ASSIGNMENT',sellerIds:['s2','s3'],reason:'No eligible owner/supervisor pair'}];
 assert.deepEqual(cli.blockerSummary(rows),[
 {profile:'DF_ORDER_OPERATIONS',stage:'ASSIGNMENT',reason:'No eligible owner/supervisor pair',count:3,affectedSellers:3},
 {profile:'ASP_RECONCILIATION',stage:'TEMPLATE',reason:'Price basis required',count:1,affectedSellers:0}
 ]);
});
test('R34 stage is part of reviewed plan identity and OOS is opted into affected-only scheduling',()=>{
 assert.notEqual(cli.digest({stage:'templates',config:fixture()}),cli.digest({stage:'schedules',config:fixture()}));
 assert.deepEqual(p.scheduleExtras('OOS_REPLENISHMENT',{},['s1'],{}),{onlyAffected:true});
 assert.deepEqual(p.scheduleExtras('BUY_BOX_RECOVERY',{},['s1'],{}),{});
});
