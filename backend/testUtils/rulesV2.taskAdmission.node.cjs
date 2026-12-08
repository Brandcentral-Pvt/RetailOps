'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ruleScope, oneRoute, MAX_ITEMS } = require('../services/tasks/ruleTaskScope');
const { makeRuleAdmission } = require('../services/tasks/ruleAdmission');
const { issueRule, issueManual, assertAdmissionContext } = require('../services/tasks/r18AdmissionContext');

const item = (catalogId, asin) => ({ catalogId, asin, sellerId: 'seller1', verdict: 'MATCHED' });
const first = item('catalog1','B000000001'), second = item('catalog2','B000000002');
const args = { actorId: 'manager', ruleId: 'rule1', runId: 'run1', versionId: 'version', sellerId: 'seller1', items: [first,second] };

function fixture(options = {}) {
  const calls = [];
  const tx = { request() { return {
    input() { return this; },
    async query() { return { recordset: [{ offsetMs: 0 }] }; },
  }; } };
  const profile = { profileKey: options.profile || 'MANAGEMENT_REQUEST', permissions: options.permissions || [] };
  const definition = {
    name: 'Review stock shortages', description: 'Investigate the matched catalog items.',
    policy: { schedule: { calendarId: 'calendar', timeZone: 'Asia/Kolkata' },
      review: { routing: 'SUPERVISOR' }, assignment: { strategy: options.strategy || 'SELLER_OWNER' },
      deadlines: { workingMinutes: 60 }, evidence: { minimumCount: 1 },
      completion: { criteria: 'Record an explanation and attach proof.' } },
  };
  const calendar = { timeZone: 'Asia/Kolkata', definition: { timeZone: 'Asia/Kolkata', workingDays: [1,2,3,4,5],
    startLocal: '09:00', endLocal: '17:00', closedDates: ['2026-12-07'] } };
  const sql = { VarChar: n=>n, DateTime2: n=>n };
  const api = makeRuleAdmission({ sql, manager: async()=>({ Id: 'manager',
    permissions: options.actorPermissions || ['tasks_manage','tasks_view','rules_manage'] }),
    version: async()=>({ row:{ Id:'version',TemplateId:'template' },profile,definition }), getCalendar: async()=>calendar,
    routes: options.resolveRoutes || (async (current, manager, sellers, usedProfile, usedDefinition) => {
      assert.equal(current,tx);
      assert.equal(manager.Id,'manager');
      assert.equal(sellers.length,1);
      assert.equal(usedProfile,profile);
      assert.equal(usedDefinition,definition);
      const [sellerId] = sellers;
      calls.push('route');
      return { sellers:[{id:sellerId,name:'Store '+sellerId}],
        routes: options.routesForSeller ? options.routesForSeller(sellerId) :
          options.routes || [{assigneeId:'employee',reviewerId:'supervisor'}] };
    }),
    runtime: { assertAllowed: async (mode,opts) => { assert.equal(opts.transaction,tx); assert.equal(mode,'admit'); calls.push('gate'); } },
    engine: () => ({ assign: async (input,context) => { calls.push({input,context});return {id:'created',status:'ASSIGNED'}; } }),
    clock: () => new Date('2026-12-04T11:00:00.000Z'), // Friday at 16:30 in India
  });
  return { tx, api, calls };
}

test('rule admission identities bind the run, seller and sorted matched catalog set', () => {
  const { requestId,catalog } = ruleScope(args);
  assert.deepEqual(catalog.map(x=>x.catalogId),['catalog1','catalog2']);
  assert.equal(ruleScope({...args,items:[second,first]}).requestId,requestId);
  assert.notEqual(ruleScope({...args,runId:'run2'}).requestId,requestId);
  assert.notEqual(ruleScope({...args,items:[second]}).requestId,requestId);
  for(const bad of [[first,first], [{...first,sellerId:'foreign'}], [{...first,verdict:'UNKNOWN'}],
    [{...first,asin:null}], [{...first,asin:' B000000001'}]]) {
    assert.throws(()=>ruleScope({...args,items:bad}),{code:'RULES_TASK_SCOPE_CHANGED'});
  }
  assert.throws(()=>ruleScope({...args,items:Array(MAX_ITEMS+1).fill(first)}),{status:400});
});

test('only an issued internal context can use the reserved rule identity', () => {
  const { tx } = fixture();
  const context = issueRule(tx,args,'2026-12-04T11:00:00.000Z');
  assert.equal(context.tx,tx);
  assert.ok(Object.isFrozen(context.catalog[0]));
  assert.doesNotThrow(()=>assertAdmissionContext(context,context.requestId));
  assert.throws(()=>assertAdmissionContext({...context},context.requestId),{status:400});
  assert.throws(()=>assertAdmissionContext(null,context.requestId.toUpperCase()),{status:400});
  assert.throws(()=>issueManual(tx,context.requestId),{status:400});
});

test('canonical admission pins routing, runs inside the caller transaction and uses the working calendar', async () => {
  const { tx, api, calls } = fixture();
  const prepared = await api.prepare(tx,'manager','version');
  const result = await api.admit(tx,{...args,prepared});
  assert.deepEqual(result,{id:'created',versionId:'version',profileKey:'MANAGEMENT_REQUEST',assigneeId:'employee',reviewerId:'supervisor'});
  const { input,context } = calls[2];
  assert.equal(context.tx,tx);
  assert.equal(input.dueAtUtc,'2026-12-08T04:00:00.000Z'); // remaining 30 minutes after the weekend and closure
  assert.equal(input.minimumEvidence,1);
  assert.equal(input.objective,'Investigate the matched catalog items.');
  assert.equal(input.successCriteria,'Record an explanation and attach proof.');
  assert.deepEqual(context.catalog.map(x=>x.catalogId),['catalog1','catalog2']);
  await api.admit(tx,{...args,items:[second],prepared});
  assert.equal(calls.filter(x=>x==='route').length,1);
  await assert.rejects(api.admit({}, {...args,prepared}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  await assert.rejects(api.admit(tx,{...args,actorId:'another',prepared}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
});

test('unsupported workflows, team-only versions, missing grants and nonunique seller routes fail closed', async () => {
  for(const options of [{profile:'GMS_ANALYSIS'},{strategy:'MANAGER_ASSIGNMENT'}]){
    const { tx,api }=fixture(options);
    await assert.rejects(api.prepare(tx,'manager','version'),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  }
  const { tx,api }=fixture({permissions:['adsreport_view']});
  await assert.rejects(api.prepare(tx,'manager','version'),{status:403});
  assert.throws(()=>oneRoute([]),{code:'RULES_TASK_ROUTE_UNAVAILABLE'});
  assert.throws(()=>oneRoute([{assigneeId:'a',reviewerId:'r'},{assigneeId:'b',reviewerId:'r'}]),
    {code:'RULES_TASK_ROUTE_AMBIGUOUS'});
});

test('task routing preview checks each selected seller independently and reveals only a single eligible pair', async () => {
  const pair = {assigneeId:'e1',assigneeName:'Riya',reviewerId:'r1',reviewerName:'Nilesh'};
  const extra = {assigneeId:'e2',assigneeName:'Manish',reviewerId:'r2',reviewerName:'Kiran'};
  const candidates = {seller1:[pair], seller2:[], seller3:[pair,extra]};
  const {tx,api,calls} = fixture({profile:'BUY_BOX_RECOVERY', routesForSeller:sellerId=>candidates[sellerId]});
  const prepared = await api.prepare(tx,'manager','version');
  const input = {actorId:'manager',versionId:'version',prepared,sellerIds:['seller1','seller2','seller3']};
  assert.deepEqual(await api.previewRouting(tx,input), {ready:false,sellers:[
    {sellerId:'seller1',sellerName:'Store seller1',status:'READY',assignee:{id:'e1',name:'Riya'},reviewer:{id:'r1',name:'Nilesh'}},
    {sellerId:'seller2',sellerName:'Store seller2',status:'UNAVAILABLE',assignee:null,reviewer:null},
    {sellerId:'seller3',sellerName:'Store seller3',status:'AMBIGUOUS',assignee:null,reviewer:null},
  ]});
  assert.deepEqual(calls,['route','route','route']);
  await assert.rejects(api.previewRouting({},input),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  await assert.rejects(api.previewRouting(tx,{...input,actorId:'other'}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  await assert.rejects(api.previewRouting(tx,{...input,versionId:'other'}),{code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  assert.equal((await api.previewRouting(tx,{...input,sellerIds:['seller1']})).ready,true);
  candidates.seller1 = [];
  // A read preview never supplies a cached admission decision, even if reused in this transaction.
  await assert.rejects(api.admit(tx,{...args,prepared}), {code:'RULES_TASK_ROUTE_UNAVAILABLE'});
});

test('task routing preview refuses names when rule management is missing and propagates a seller scope denial', async () => {
  const viewer = fixture({actorPermissions:['tasks_view','tasks_manage']});
  const request = {actorId:'manager',versionId:'version',sellerIds:['seller1']};
  const prepared = await viewer.api.prepare(viewer.tx,'manager','version');
  await assert.rejects(viewer.api.previewRouting(viewer.tx,{...request,prepared}),{status:403});
  assert.deepEqual(viewer.calls,[]);
  const denied = fixture({ routesForSeller(sellerId) {
    if (sellerId === 'denied') throw Object.assign(new Error('Seller permission changed.'),{status:403});
    return [];
  } });
  const checked = await denied.api.prepare(denied.tx,'manager','version');
  await assert.rejects(denied.api.previewRouting(denied.tx,{...request,prepared:checked,sellerIds:['seller1','denied']}),{status:403});
  assert.deepEqual(denied.calls,['route','route']);
});

test('only the raw candidate limit leaves an unchecked seller alongside the other preview results', async () => {
  const pair = {assigneeId:'employee',assigneeName:'Riya',reviewerId:'supervisor',reviewerName:'Nilesh'};
  let databaseError;
  const {tx,api} = fixture({resolveRoutes: async (_tx,_user,[sellerId],_profile,_definition,{rulePreview}) => {
    assert.ok(rulePreview.actors instanceof Map);
    if (databaseError) throw databaseError;
    const sellers = [{id:sellerId,name:'Store '+sellerId}];
    return sellerId === 'large' ? {sellers,routes:[],reason:'CANDIDATE_LIMIT'} : {sellers,routes:[pair]};
  }});
  const prepared = await api.prepare(tx,'manager','version');
  const request = {actorId:'manager',versionId:'version',prepared,sellerIds:['large','small']};
  const result = await api.previewRouting(tx,request);
  assert.equal(result.ready,false);
  assert.deepEqual(result.sellers[0], {sellerId:'large',sellerName:'Store large',status:'UNAVAILABLE',
    reason:'CANDIDATE_LIMIT',assignee:null,reviewer:null});
  assert.equal(result.sellers[1].assignee.id,'employee');
  for (const status of [403,409,503]) {
    databaseError = Object.assign(new Error('unrelated assignment read failure'),{status});
    await assert.rejects(api.previewRouting(tx,request),e=>e===databaseError);
  }
});

test('canonical lookup limits only previews, shares actor reads and rechecks each seller and pair', async () => {
  const {candidateRoutes} = require('../services/tasks/assignmentRouting');
  const actorsRead = [], availability = [];
  const manager = {Id:'manager', permissions:['*']}, profile = {permissions:[]};
  const access = {
    async actor(_tx,person) { actorsRead.push(person); return {Id:person,permissions:['*']}; },
    assertPortfolio(user,rows) {
      if (user.Id==='w2' && rows[0].Id==='single') {
        throw Object.assign(new Error('Worker lacks this seller.'),{code:'TASK_FOUNDATION_FORBIDDEN',status:403});
      }
      if (rows[0].Id==='denied') throw Object.assign(new Error('Manager lacks this seller.'),{status:403});
    },
  };
  const pair = assigneeId=>({assigneeId,reviewerId:'supervisor',firstName:assigneeId,reviewerFirst:'Supervisor'});
  const tx = {request() {
    const inputs = {};
    return {
      input(key,_type,value) { inputs[key]=value; return this; },
      async query(statement) {
        if (statement.includes('SELECT s.Id,s.Name')) {
          const [Id]=JSON.parse(inputs.ids);
          return {recordset:[{Id,Name:Id,IsActive:1,Marketplace:'amazon.in'}]};
        }
        if (statement.includes('WITH owners AS')) {
          const [seller]=JSON.parse(inputs.ids);
          if (seller==='large') return {recordset:Array(201).fill(pair('raw'))};
          if (seller==='denied') assert.fail('Candidate count queried before manager authorization');
          return {recordset:(seller==='single'?['w1','w2']:['w1','w2','w3']).map(pair)};
        }
        if (statement.includes('SchemaMigrations')) return {recordset:[{installed:1,present:1,guarded:1}]};
        if (statement.includes('FROM dbo.PemsTaskAssignmentPauses')) {
          availability.push(JSON.parse(inputs.ids)); return {recordset:[]};
        }
        throw Error('Unexpected routing query');
      },
    };
  }};
  const types = {VarChar:n=>n,NVarChar:n=>n,Int:0,Bit:0,MAX:-1};
  const opts = {rulePreview:{actors:new Map()}};
  const routes = (seller,options) => candidateRoutes(tx,types,access,manager,[seller],profile,null,options);
  await assert.rejects(routes('denied',opts),{status:403});
  assert.deepEqual(await routes('large',opts),{sellers:[{id:'large',name:'large'}],routes:[],reason:'CANDIDATE_LIMIT'});
  await assert.rejects(routes('large'),{status:409});
  assert.deepEqual(actorsRead,[]);
  assert.deepEqual((await routes('multiple',opts)).routes.map(p=>p.assigneeId),['w1','w2']);
  assert.deepEqual((await routes('single',opts)).routes.map(p=>p.assigneeId),['w1']);
  assert.deepEqual(actorsRead,['w1','supervisor','w2']);
  assert.deepEqual(availability,[['w1','supervisor'],['w2','supervisor'],['w1','supervisor']]);
  assert.deepEqual((await routes('multiple')).routes.map(p=>p.assigneeId),['w1','w2','w3']);
});

test('a grouped rule context binds the exact seller set and exact catalog identities, including identical ASINs across accounts',()=>{
  const {tx}=fixture();
  const {sellerId,...common}=args;
  const other={...second,sellerId:'seller2',asin:first.asin};
  const grouped={...common,sellerIds:['seller2','seller1'],items:[other,first]};
  const context=issueRule(tx,grouped,'2026-12-04T11:00:00.000Z');
  assert.deepEqual(context.sellerIds,['seller1','seller2']);
  assert.equal(context.employeeGrouped,true);
  assert.equal(issueRule(tx,{...common,sellerIds:[sellerId]},context.atUtc).employeeGrouped,true);
  assert.equal(issueRule(tx,args,context.atUtc).employeeGrouped,false);
  assert.deepEqual(context.catalog.map(i=>[i.sellerId,i.asin]),[['seller1',first.asin],['seller2',other.asin]]);
  assert.equal(ruleScope({...grouped,sellerIds:['seller1','seller2'],items:[first,other]}).requestId,context.requestId);
  assert.equal(ruleScope({...common,sellerIds:[sellerId]}).requestId,ruleScope(args).requestId);
  assertAdmissionContext(context,context.requestId,['seller2','seller1']);
  for(const bad of [['seller1'],['seller1','seller3'],['seller2','seller2']]) {
    assert.throws(()=>assertAdmissionContext(context,context.requestId,bad),{status:400});
  }
  assert.throws(()=>ruleScope({...grouped,sellerIds:['seller1','seller2','no-matches']}),{code:'RULES_TASK_SCOPE_CHANGED'});
  assert.throws(()=>ruleScope({...grouped,sellerIds:['seller1']}),{code:'RULES_TASK_SCOPE_CHANGED'});
  assert.throws(()=>ruleScope({...grouped,sellerIds:Array.from({length:21},(_,i)=>'s'+i)}),{status:400});
});

test('group admissions consume transaction-bound unique pairs and reject unplanned, ambiguous and mixed supervisor scopes before a task is written',async()=>{
  const firstPair={assigneeId:'employee',assigneeName:'Riya',reviewerId:'r1',reviewerName:'Nilesh'};
  const secondPair={...firstPair,reviewerId:'r2'};
  const eligible={seller1:[firstPair],seller2:[firstPair],other:[secondPair],ambiguous:[firstPair,secondPair],none:[]};
  const {tx,api,calls}=fixture({routesForSeller:s=>eligible[s]});
  const prepared=await api.prepare(tx,'manager','version');
  const common={...args,sellerId:undefined,prepared};
  await api.planRouting(tx,{actorId:'manager',versionId:'version',sellerIds:Object.keys(eligible),prepared});
  const scope=['seller1','seller2'];
  await api.admit(tx,{...common,sellerIds:scope,items:[first,{...second,sellerId:'seller2'}]});
  assert.deepEqual(calls.find(c=>c?.input).input.sellerIds,scope);
  for(const seller of ['other','ambiguous','none','never-planned']) {
    await assert.rejects(api.admit(tx,{...common,sellerIds:['seller1',seller],items:[first,{...second,sellerId:seller}]}),
      {code:'RULES_TASK_ROUTE_UNAVAILABLE'});
  }
  assert.equal(calls.filter(c=>c==='route').length,Object.keys(eligible).length);
  assert.equal(calls.filter(c=>c?.input).length,1);
});
