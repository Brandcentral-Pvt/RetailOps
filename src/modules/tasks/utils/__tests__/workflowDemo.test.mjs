import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {demoProfiles,demoProfile,allowedDemo,demoMode,workflowDemoUrl,workspaceDemoSelection} from '../workflowDemoCatalog.mjs';
import {workflowDemos,workflowDemo} from '../workflowDemoFixtures.mjs';
const require=createRequire(import.meta.url);
const {PROFILE_LIST}=require('../../../../../backend/services/tasks/profileRegistry.js');
const {profiles:canonical}=require('../../../../../backend/services/tasks/r14OperationsPolicy.js');
test('every canonical profile and source-permission contract has one distinct demo',()=>{
 assert.equal(demoProfiles.length,14);
 assert.deepEqual(demoProfiles.map(p=>p.key).sort(),PROFILE_LIST.map(p=>p.profileKey).sort());
 assert.deepEqual(Object.keys(workflowDemos).sort(),demoProfiles.map(p=>p.key).sort());
 for(const p of demoProfiles){
   const real=canonical.find(x=>x.profileKey===p.key);
   assert.equal(p.sourceTaskId,real.sourceTaskId);assert.equal(p.path,real.path);assert.equal(p.priority,real.priority);
   assert.deepEqual([...p.permissions].sort(),[...real.permissions].sort());
 }
 assert.equal(demoProfile('constructor'),null);assert.equal(workflowDemo('constructor'),null);
});
test('fixtures have distinct work area content, valid rows and synthetic evidence',()=>{
 const allowed=['Checked','Needs action','Waiting','Escalated'];
 for(const profile of demoProfiles){
   const demo=workflowDemo(profile.key);
   assert.ok(demo.brief.length>30);assert.ok(demo.review.length>20);assert.ok(demo.areas.length>=2);
   assert.equal(new Set(demo.areas.map(a=>a.title)).size,demo.areas.length);
   for(const area of demo.areas){
     assert.ok(area.columns.length>=3);assert.ok(area.rows.length>0);assert.equal(new Set(area.columns).size,area.columns.length);
     assert.equal(new Set(area.rows.map(r=>r.id)).size,area.rows.length);
     for(const r of area.rows){assert.equal(r.cells.length,area.columns.length,profile.key+' '+area.title);assert.ok(r.cells.every(c=>typeof c==='string'&&c.length));assert.ok(allowed.includes(r.status));assert.ok(r.action.length>10&&r.evidence.length>10);}
   }
 }
 assert.notDeepEqual(workflowDemo('LISTING_MANUAL'),workflowDemo('LISTING_BULK'));
 assert.notDeepEqual(workflowDemo('TOP_ASIN_MONITORING'),workflowDemo('GMS_ANALYSIS'));
 assert.notDeepEqual(workflowDemo('ADS_WALLET_REPORT'),workflowDemo('GMS_DAILY_REPORT'));
});
test('exact preview routing never accepts another workspace or a live task identity',()=>{
 const all=()=>true,none=()=>false,employee=k=>['tasks_view','tasks_execute'].includes(k);
 for(const profile of demoProfiles){
   const url=new URL(workflowDemoUrl(profile.key,'management'),'https://example.invalid');
   const valid=workspaceDemoSelection(url.pathname,url.searchParams,all);
   assert.equal(valid.selected,profile);assert.equal(valid.invalid,false);
   assert.equal(workspaceDemoSelection('/tasks/unknown',url.searchParams,all).invalid,true);
   const task=new URLSearchParams(url.searchParams);task.set('task','real-task');
   assert.equal(workspaceDemoSelection(url.pathname,task,all).invalid,true);
   const duplicate=new URLSearchParams(url.searchParams);duplicate.append('preview',profile.key);
   assert.equal(workspaceDemoSelection(url.pathname,duplicate,all).invalid,true);
   assert.equal(workspaceDemoSelection(url.pathname,url.searchParams,none).invalid,true);
   if(profile.permissions.length)assert.equal(workspaceDemoSelection(url.pathname,url.searchParams,employee).invalid,true);
   assert.equal(demoMode(profile,'management',employee),'employee');
   assert.equal(demoMode(profile,'review',employee),'employee');
 }
 assert.equal(allowedDemo(demoProfile('BUY_BOX_RECOVERY'),employee),true);
 assert.equal(workspaceDemoSelection('/tasks/listing-optimization',new URLSearchParams(),all).available.length,2);
 assert.equal(workflowDemoUrl('UNKNOWN'),null);
});

import {demoTaskId,makeDemoWorkData,demoWorkKeys} from '../workflowDemoData.mjs';
import {makeWorkflowDemoApi} from '../workflowDemoApi.mjs';
const phases={TOP_ASIN_MONITORING:'r12',BUY_BOX_RECOVERY:'r5',ASP_RECONCILIATION:'r7',OOS_REPLENISHMENT:'r6',
 DF_ORDER_OPERATIONS:'r9',PO_LIFECYCLE:'r10',SUPPORT_CASES:'r8',SELLER_COMMUNICATION:'r8',
 MANAGEMENT_REQUEST:'r4',LISTING_MANUAL:'r11',LISTING_BULK:'r11',GMS_ANALYSIS:'r12',ADS_WALLET_REPORT:'r13',GMS_DAILY_REPORT:'r13'};
test('every real specialist response uses only its exact synthetic task and variant',async()=>{
 assert.deepEqual([...demoWorkKeys].sort(),demoProfiles.map(p=>p.key).sort());
 for(const key of demoWorkKeys){
   const api=makeWorkflowDemoApi(key),method=phases[key]+'Task',id=demoTaskId(key);
   const response=await api[method](id);
   assert.equal(response.data.task.id,id);
   assert.equal(response.data.task.profileKey,key);
   assert.equal(response.data.task.status,'IN_PROGRESS');
   await assert.rejects(api[method]('actual-production-task'),{code:'DEMO_ONLY'});
   await assert.rejects(api[phases[key]+'Command'](id,{expectedRevision:1,action:'SUBMIT'}),{code:'DEMO_ONLY'});
   await assert.rejects(api.createTask({}),{code:'DEMO_ONLY'});
   const initial=makeDemoWorkData(key);
   response.data.task.status='APPROVED';
   assert.equal((await api[method](id)).data.task.status,initial.task.status);
 }
});
test('Buy Box filters, local actions, export and reset use the same sample population',async()=>{
 const id=demoTaskId('BUY_BOX_RECOVERY'),api=makeWorkflowDemoApi('BUY_BOX_RECOVERY');
 const all=(await api.r5Task(id)).data;
 assert.equal(all.items.length,6);assert.equal(all.summary.needsAction,4);
 const filtered=(await api.r5Task(id,{search:'DEMOASIN02',stock:'OUT_OF_STOCK'})).data;
 assert.equal(filtered.items.length,1);assert.equal(filtered.items[0].asin,'DEMOASIN02');
 const first=all.items[0];
 await api.r5Action(id,{expectedRevision:1,item:{itemId:first.id,reason:'PRICE',evidenceLevel:'SUSPECTED',disposition:'ACTION_TAKEN',note:'Synthetic correction'}});
 assert.equal((await api.r5Task(id)).data.summary.needsAction,3);
 const updated=(await api.r5Task(id,{search:first.asin})).data.items[0];
 assert.equal(updated.remarks,'Synthetic correction');assert.equal(updated.proofStatus,'PENDING');
 assert.equal((await api.r5ItemHistory(id,first.id)).data.actions.length,1);
 const csv=(await api.r5Export(id,{format:'csv',filters:{search:first.asin}})).data;
 assert.equal(csv.count,1);assert.match(csv.data,/DEMOASIN01/);assert.doesNotMatch(csv.data,/DEMOASIN02/);
 assert.equal((await makeWorkflowDemoApi('BUY_BOX_RECOVERY').r5Task(id)).data.summary.needsAction,4);
 await assert.rejects(api.r5BulkUpdate(id,{}),{code:'DEMO_ONLY'});
});
test('source capture and marketplace side effects never fall back to the live transport',async()=>{
 const api=makeWorkflowDemoApi('ADS_WALLET_REPORT'),id=demoTaskId('ADS_WALLET_REPORT');
 await assert.rejects(api.r13Capture(id,{}),{code:'DEMO_ONLY'});
 await assert.rejects(api.r13Delivery(id,'demo-artifact',{}),{code:'DEMO_ONLY'});
 await assert.rejects(api.r13Wallet(id,'DEMO-SELLER-01',{expectedRevision:1,evidence:{kind:'RECHARGE_CLAIMED',rechargeMinor:100}}),{code:'DEMO_ONLY'});
 assert.equal((await api.r13Task(id)).data.task.revision,1);
 await api.r13Wallet(id,'DEMO-SELLER-01',{expectedRevision:1,evidence:{kind:'BALANCE_OBSERVED',balanceMinor:60000,observedAtUtc:'2026-12-09T06:00:00Z'}});
 const d=(await api.r13Task(id)).data;
 assert.equal(d.brands[0].wallet.balanceMinor,60000);assert.equal(d.task.revision,2);
});
