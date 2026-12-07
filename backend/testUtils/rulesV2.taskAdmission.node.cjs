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
  const api = makeRuleAdmission({ sql, manager: async()=>({ Id: 'manager', permissions: ['tasks_manage','tasks_view'] }),
    version: async()=>({ row:{ Id:'version',TemplateId:'template' },profile,definition }), getCalendar: async()=>calendar,
    routes: async current => { assert.equal(current,tx); calls.push('route'); return { routes: options.routes || [{assigneeId:'employee',reviewerId:'supervisor'}] }; },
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
