'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../services/tasks/r14OperationsPolicy'),registry=require('../services/tasks/profileRegistry');
const security={globalUser:u=>u.scope==='global'};
const actor=(permissions,scope='assigned')=>({Id:'worker',permissions,scope});
test('all fourteen source profiles are distinct, retain exact variants and resolve real specialist workspaces',()=>{
 assert.equal(p.profiles.length,14);assert.equal(new Set(p.profiles.map(x=>x.profileKey)).size,14);
 assert.deepEqual(p.profiles.map(x=>x.profileKey).sort(),registry.PROFILE_LIST.map(x=>x.profileKey).sort());
 const reports=p.profiles.filter(x=>x.sourceTaskId==='DLY-0012');
 assert.equal(reports.length,2);assert.equal(new Set(reports.map(x=>x.variantKey)).size,2);
 for(const x of p.profiles){for(const m of p.modes){
   const route=p.route(x,m,'task-1');assert.ok(route.startsWith('/tasks/'));assert.ok(route.endsWith('&task=task-1'));assert.ok(route.includes('mode='+(m==='management'&&['R4','R5'].includes(x.phase)?'manager':m)));
 }}
 assert.equal(p.profiles.find(x=>x.profileKey==='BUY_BOX_RECOVERY').renderer,'BUY_BOX_RECOVERY_V1');
});
test('role and capability matrix never promotes a scoped manager or unassigned reviewer to management',()=>{
 assert.equal(p.viewMode(actor(['tasks_view']),'employee',security),'employee');
 assert.throws(()=>p.viewMode(actor(['tasks_view']),'review',security),e=>e.status===403);
 assert.throws(()=>p.viewMode(actor(['tasks_view','tasks_manage']),'management',security),e=>e.status===403);
 assert.equal(p.viewMode(actor(['tasks_view','tasks_manage'],'global'),'management',security),'management');
 assert.equal(p.viewMode(actor(['tasks_view','tasks_approve']),'review',security),'review');
 assert.throws(()=>p.viewMode(actor(['tasks_manage'],'global'),'management',security),e=>e.status===403);
});
test('financial profiles require ordinary source permissions as well as task access',()=>{
 const ids=u=>p.admittedProfiles(u).map(x=>x.profileKey);
 assert.equal(ids(actor(['tasks_view'])).length,10);
 const financial=ids(actor(['tasks_view','gms_tracker_view','asinmanager_view']));
 assert.ok(financial.includes('TOP_ASIN_MONITORING'));assert.ok(!financial.includes('ADS_WALLET_REPORT'));assert.ok(!financial.includes('GMS_DAILY_REPORT'));
 assert.equal(ids(actor(['*'],'global')).length,14);
});
test('filters reject unauthorized payloads and bound task/action page sizes independently',()=>{
 const d=p.viewInput({});assert.equal(d.limit,25);assert.equal(d.actionLimit,25);
 assert.throws(()=>p.viewInput({actorId:'admin'}),/Unexpected/);
 assert.throws(()=>p.viewInput({profile:'INVALID'}),/Invalid/);
 assert.throws(()=>p.viewInput({limit:101}),/bounded/);
 assert.throws(()=>p.viewInput({actionPage:0}),/bounded/);
 assert.deepEqual(p.viewInput({mode:'review',profile:'GMS_DAILY_REPORT',bucket:'REVIEW',queue:'REPORT_DELIVERY',page:2,limit:50,actionPage:3,actionLimit:25,search:'  title '}),{mode:'review',profile:'GMS_DAILY_REPORT',bucket:'REVIEW',queue:'REPORT_DELIVERY',page:2,limit:50,actionPage:3,actionLimit:25,search:'title'});
});
test('flags, schema guards and runtime are separate from live certification',()=>{
 for(const x of p.profiles){
   const env={[x.flag]:'true'},open={mode:'OPEN',epoch:0};
   assert.equal(p.health(x,{ready:1},open,env).state,'CONFIGURED');
   assert.equal(p.health(x,{ready:1},open,env).liveCertified,false);
   assert.equal(p.health(x,{ready:1},{mode:'DRAINING'},env).admissionReady,false);
   assert.equal(p.health(x,{ready:1},{mode:'RETIRED'},env).state,'RETIRED');
   assert.equal(p.health(x,{ready:0},open,env).state,'SCHEMA_UNAVAILABLE');
   assert.equal(p.health(x,{ready:1},open,{}).state,'DISABLED');
 }
 assert.equal(p.health(p.profiles.find(x=>x.phase==='R5'),{ready:1},{mode:'OPEN'},{TASKS_R5_BUY_BOX_ENABLED:'true',TASKS_R5_TRUSTED_PROVIDER_ENABLED:'true'}).automation,'PROVIDER_CERTIFICATION_REQUIRED');
});
test('CSV exports only approved metadata fields and neutralize spreadsheet formula injection',()=>{
 const out=p.csv([{id:'task1',profileKey:'GMS_ANALYSIS',title:'  =HYPERLINK("evil")',priority:'P2',status:'APPROVED',assignedTo:'@worker',reviewerId:'reviewer',sellerCount:2,overdue:false,privateEvidence:'DO_NOT_EXPORT'}]);
 assert.ok(out.includes("'  =HYPERLINK"));assert.ok(out.includes("'@worker"));assert.ok(out.includes('"Yes","No"'));assert.ok(!out.includes('DO_NOT_EXPORT'));
});

test('seller workload filter is an exact bounded internal identifier',()=>{
 assert.equal(p.viewInput({sellerId:'s1'}).sellerId,'s1');
 for(const sellerId of ['','ALL','s1,s2','s1/s2',[],null])assert.throws(()=>p.viewInput({sellerId}),/identifier/);
});

test('R36 exports current display names while preserving original workload columns and formula safety',()=>{
 const out=p.csv([{id:'task1',profileKey:'BUY_BOX_RECOVERY',title:'Buy Box',priority:'P1',status:'ASSIGNED',assignedTo:'worker',reviewerId:'reviewer',sellerCount:1,assigneeName:'Assigned Manager',reviewerName:'Review Supervisor',sellerName:'=unsafe',teamName:null}]);
 const lines=out.split('\r\n');
 assert.ok(lines[0].endsWith('"Assignee name","Reviewer name","Seller name","Team name"'));
 assert.ok(lines[1].includes('"worker","reviewer"'));
 assert.ok(lines[1].endsWith('"Assigned Manager","Review Supervisor","\'=unsafe",""'));
});
