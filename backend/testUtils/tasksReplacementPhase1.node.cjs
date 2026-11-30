'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {definition,utc,enabled,assertPortfolio,assertTask}=require('../services/pems/replacementFoundation');
const security=require('../services/sellerSecurity');
const {explicitSeller}=require('../services/adsCanonicalScope');
const deps={security,explicitSeller};
const workflow={schemaVersion:'2.0',phases:[{key:'inspect',title:'Inspect',activities:[{
  key:'verify',title:'Check offer',instructions:'Inspect the evidence.',type:'CHECKLIST',required:true,evidenceRequired:false,
  validatorKey:'BOOLEAN_CONFIRMED',fields:[{key:'checked',label:'Checked',type:'boolean',required:true}]
}]}]};
const draft=()=>({name:'Monitoring',viewKey:'STANDARD_V1',marketplace:'amazon.in',assigneeIds:['worker'],reviewerId:'reviewer',slaHours:8,workflow:structuredClone(workflow)});
const actor=(Id,permissions,assignedSellers=['s1','s2'],role='brand_manager')=>({Id,permissions,assignedSellers,role:{name:role}});
const rows=[{Id:'s1',Marketplace:'amazon.in',IsActive:true},{Id:'s2',Marketplace:'amazon.in',IsActive:true}];
const task={AssignedTo:'worker',ReviewerId:'reviewer'};
test('definition is bounded and hash canonical across object-key ordering',()=>{
  const a=draft(),b=Object.fromEntries(Object.entries(a).reverse());
  assert.equal(definition(a).hash,definition(b).hash);
  assert.throws(()=>definition({...a,script:'return true'}),{code:'TASK_FOUNDATION_INVALID'});
  assert.throws(()=>definition({...a,viewKey:'BUY_BOX_V1'}),{code:'TASK_FOUNDATION_INVALID'});
  assert.throws(()=>definition({...a,reviewerId:'worker'}),{code:'TASK_FOUNDATION_INVALID'});
  assert.throws(()=>definition({...a,assigneeIds:['worker','worker']}),{code:'TASK_FOUNDATION_INVALID'});
  assert.throws(()=>definition({...a,marketplace:'ajio'}),{code:'TASK_FOUNDATION_INVALID'});
});
test('conditional definitions may be previewed but never published yet',()=>{
  const a=draft();a.workflow.phases[0].activities.push({
    key:'reason',title:'Reason',instructions:'Record reason',type:'FORM_INPUT',required:true,evidenceRequired:false,
    validatorKey:'FIELDS_VALID',fields:[{key:'reason',type:'text',label:'Reason',required:true}],
    visibleWhen:{field:'verify.checked',operator:'equals',value:true}
  });
  assert.equal(definition(a).value.workflow.phases[0].activities.length,2);
  assert.throws(()=>definition(a,{publishing:true}),{code:'TASK_FOUNDATION_CONDITIONS_PENDING'});
});
test('UTC occurrence rejects rollover, timezone ambiguity and malformed date',()=>{
  assert.equal(utc('2026-11-30T09:00:00.000Z').toISOString(),'2026-11-30T09:00:00.000Z');
  for(const x of ['2026-02-30T09:00:00.000Z','2026-11-30','2026-11-30T09:00:00+05:30'])assert.throws(()=>utc(x));
});
test('portfolio authorization denies partial assignment and narrowed marketplace even for global roles',()=>{
  assert.doesNotThrow(()=>assertPortfolio(actor('worker',['tasks_view']),rows,deps));
  assert.throws(()=>assertPortfolio(actor('worker',['tasks_view'],['s1']),rows,deps),{status:403});
  assert.throws(()=>assertPortfolio(actor('admin',['tasks_manage','marketplace_ajio'],[],'admin'),rows,deps),{status:403});
  assert.throws(()=>assertPortfolio(actor('worker',['tasks_view']),[],deps),{status:403});
});
test('review capability, independent reviewer and execution ownership are enforced separately',()=>{
  assert.doesNotThrow(()=>assertTask(actor('worker',['tasks_view','tasks_execute']),task,rows,'execute',deps));
  assert.doesNotThrow(()=>assertTask(actor('reviewer',['tasks_view','tasks_approve']),task,rows,'review',deps));
  assert.throws(()=>assertTask(actor('worker',['*'],[],'admin'),task,rows,'review',deps),{status:403});
  assert.throws(()=>assertTask(actor('reviewer',['tasks_view']),task,rows,'review',deps),{status:403});
  assert.throws(()=>assertTask(actor('other',['tasks_view','tasks_execute']),task,rows,'view',deps),{status:403});
  assert.throws(()=>assertTask(actor('manager',['tasks_view'],[],'admin'),task,rows,'view',deps),{status:403});
});
test('foundation cannot be activated in production even if all flags are true',()=>{
  const keys=['NODE_ENV','PEMS_REPLACEMENT_FOUNDATION_ENABLED','PEMS_PIN_VIEW_SNAPSHOTS','PEMS_STRICT_ACTIVITY_GATES','PEMS_V2_EXECUTION_ENABLED'];
  const prev=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  try {
    process.env.NODE_ENV='test';keys.slice(1).forEach(k=>process.env[k]='true');assert.equal(enabled(),true);
    process.env.NODE_ENV='production';assert.equal(enabled(),false);
    process.env.NODE_ENV='test';delete process.env.PEMS_REPLACEMENT_FOUNDATION_ENABLED;assert.equal(enabled(),false);
  }finally{for(const k of keys){if(prev[k]===undefined)delete process.env[k];else process.env[k]=prev[k];}}
});
