'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { makeTick } = require('../services/rulesV2/automaticRuntime');
const { makeDispatchService } = require('../services/rulesV2/dispatchService');

function runner(results, enabled = () => true) {
  const finished = [];
  let claims = 0;
  return { finished, claims: () => claims, tick: makeTick({
    db: { transaction: fn => fn({}) }, enabled,
    store: {
      claim: async () => results.length ? { id: ++claims } : null,
      finish: async (_tx, c, result) => { finished.push([c.id, result]); return true; },
    },
    execute: async () => { const result = results.shift(); if (result instanceof Error) throw result; return result; },
  }) };
}
const error = (code, status, number) => Object.assign(new Error(code), { code, status, number });

test('dispatch budgets limit work on each tick and a disabled worker takes no claims', async () => {
  const results = Array.from({ length: 7 }, (_, i) => ({ id: String(i), status: 'SUCCEEDED' }));
  const off = runner(results, () => false);
  assert.deepEqual(await off.tick(), { processed: 0 });
  assert.equal(off.claims(), 0);
  const on = runner(results);
  assert.deepEqual(await on.tick(), { processed: 5 });
  assert.deepEqual(await on.tick(), { processed: 2 });
  assert.equal(on.finished.length, 7);
});

test('lease loss, missed schedules, revocation, deadlocks and interrupted commits have distinct outcomes', async () => {
  const r = runner([error('RULES_DISPATCH_LEASE_LOST', 409), error('RULES_SCHEDULE_MISSED', 409),
    error('DENIED', 403), error('TASKS_CORE_CONFLICT', 409, 1205), { id: 'r', status: 'RUNNING' },
    error('TASKS_COMMIT_OUTCOME_UNKNOWN', 503)]);
  await r.tick();
  assert.deepEqual(r.finished.map(([id, v]) => [id, v.status]), [[2,'MISSED'],[3,'FAILED'],[4,'RETRY'],[5,'RETRY']]);
  assert.equal(r.finished.at(-1)[1].delaySeconds, 125);
  await assert.rejects(r.tick(), { code: 'TASKS_COMMIT_OUTCOME_UNKNOWN' });
  assert.equal(r.finished.length, 4);
});

test('trigger approval pins the active version, rejects multi-seller syncs and checks historical grants before listing', async () => {
  const rule = { r: { State: 'ACTIVE', Revision: 4, LastActivationRevision: 3 },
    published: { version: 1, config: { source: 'AMAZON_CATALOG', sellerIds: ['s1'] } } };
  let binding = null, listed = 0, authorized = 0;
  const svc = makeDispatchService({ db: { transaction: fn => fn({}) }, enabled: () => false,
    authorize: async (_tx, id, write) => { assert.equal(write, true); return { Id: id }; },
    loadRule: async () => rule,
    loadVersion: async () => ({ config: { source: 'AMAZON_ADS' } }),
    portfolio: async (_tx, _user, config) => { if (config.source === 'AMAZON_ADS') throw error('DENIED',403); },
    definitionPortfolio: async () => { authorized++; },
    store: { get: async () => binding, put: async (_tx, args) => (binding = { ...args, enabled: true, generation: 1 }),
      listOccurrences: async () => { listed++; } },
  });
  const p = { actorId: 'u', ruleId: 'r' };
  const input = { expectedGeneration: 0, expectedRevision: 4, expectedVersion: 1, trigger: { kind: 'POST_SYNC' } };
  rule.published.config.sellerIds.push('s2');
  await assert.rejects(svc.setDispatch({ ...p, input }), { status: 400 });
  rule.published.config.sellerIds.pop();
  await assert.rejects(svc.setDispatch({ ...p, input: { ...input, expectedVersion: 2 } }), { status: 409 });
  const saved = await svc.setDispatch({ ...p, input });
  assert.equal(saved.activationRevision, 3);
  assert.equal(authorized, 2);
  assert.equal((await svc.getDispatch(p)).ruleApprovalCurrent, true);
  await assert.rejects(svc.setDispatch({ ...p, input }), { status: 409 });
  rule.published.version++;
  await assert.rejects(svc.listDispatch(p), { status: 403 });
  assert.equal(listed, 0);
});

test('retry acceleration requires a current approval and both managers to retain grants',async()=>{
  const occurrenceId='11111111-2222-4333-8444-555555555555';
  const target={actorId:'manager',ruleId:'r',occurrenceId,input:{expectedGeneration:2,expectedAttempts:1}};
  const rule={r:{State:'ACTIVE',Revision:5,LastActivationRevision:4},published:{version:1,config:{source:'AMAZON_CATALOG',sellerIds:['s1']}}};
  const binding={id:'binding',generation:2,actorId:'approver',enabled:true,version:1,activationRevision:4,config:{kind:'SCHEDULE',calendarId:'calendar',calendarRevision:1}};
  let dispatchEnabled=true,calendarRevision=1,denied=null,called=0;
  const actors=[];
  const service=makeDispatchService({
    db:{transaction:fn=>fn({})},enabled:()=>dispatchEnabled,
    authorize:async(_tx,id,write)=>{assert.equal(write,true);if(id===denied)throw error('DENIED',403);return {Id:id};},
    loadRule:async()=>rule,portfolio:async(_tx,user)=>{actors.push(user.Id);},
    getCalendar:async()=>({revision:calendarRevision}),
    store:{get:async()=>binding,listOccurrences:async()=>({occurrences:[]}),expediteRetry:async(_tx,args)=>{called++;assert.deepEqual(args,{ruleId:'r',occurrenceId,expectedGeneration:2,expectedAttempts:1});return {queued:true};}}
  });
  assert.equal((await service.listDispatch({actorId:'manager',ruleId:'r'})).retryAllowed,true);
  for(const patch of [{expectedGeneration:1},{expectedAttempts:0},{expectedAttempts:6},{requestId:'new-run'},{actorId:'other'}]){
    await assert.rejects(service.retryDispatch({...target,input:{...target.input,...patch}}));
  }
  await assert.rejects(service.retryDispatch({...target,occurrenceId:'not-a-uuid'}),{status:400});
  denied='manager';await assert.rejects(service.retryDispatch(target),{status:403});
  denied='approver';await assert.rejects(service.retryDispatch(target),{status:403});
  denied=null;
  dispatchEnabled=false;await assert.rejects(service.retryDispatch(target),{code:'RULES_DISPATCH_DISABLED'});
  dispatchEnabled=true;
  binding.enabled=false;await assert.rejects(service.retryDispatch(target),{code:'RULES_DISPATCH_SUPERSEDED'});
  binding.enabled=true;
  rule.r.State='PAUSED';await assert.rejects(service.retryDispatch(target),{code:'RULES_DISPATCH_SUPERSEDED'});
  rule.r.State='ACTIVE';
  rule.r.LastActivationRevision=5;await assert.rejects(service.retryDispatch(target),{code:'RULES_DISPATCH_SUPERSEDED'});
  rule.r.LastActivationRevision=4;
  calendarRevision=2;await assert.rejects(service.retryDispatch(target),{code:'RULES_DISPATCH_CALENDAR_CHANGED'});
  calendarRevision=1;
  assert.equal(called,0);
  actors.length=0;
  assert.equal((await service.retryDispatch(target)).queued,true);
  assert.deepEqual(actors,['manager','approver']);
  assert.equal(called,1);
  await assert.rejects(service.listDispatch({actorId:'manager',ruleId:'r',state:'RUNNING'}),{status:400});
});
