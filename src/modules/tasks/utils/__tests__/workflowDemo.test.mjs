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
