'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {makeFakePool,FAKE_SQL}=require('./fakePool');
const {makeLegacyOosBridge,verifyBindingScope,normalizeRunRow}=require('../services/tasks/r6LegacyOosBridge');

const market=v=>String(v||'').toLowerCase();
const sellers=[{Id:'s1',Marketplace:'amazon.in',MarketplaceSnapshot:'amazon.in',IsActive:true}];
const row={id:'binding1',sellerId:'s1',channel:'amazon.in',state:'OPEN',
  legacyRunId:'oldrun1',linked:1,runDate:'2026-12-01',runStatus:'OPEN'};
const original=process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED;
const restore=()=>original===undefined?delete process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED:
  process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED=original;
process.on('exit',restore);

function fixture(options={}){
  const calls=[];
  const userRows=options.revoked?[]:[{
    Id:'worker',IsActive:true,RoleActive:true,ForcePasswordReset:false,
    IsFirstLogin:false,SetupCompletedAt:new Date()
  }];
  const routes=[
    {match:/FROM dbo.Users U/,rows:userRows},
    {match:/FROM dbo.PemsTaskInstances i WITH\(HOLDLOCK\)/,
      rows:options.notOos?[]:[{Id:'oldtask',Title:'OOS monitoring',Status:'ASSIGNED',
        AssignedTo:'worker',ReviewerId:'reviewer',TaskCode:'OOS-RECON-001'}]},
    {match:/SELECT b.SellerId AS Id,b.MarketplaceSnapshot/,
      rows:options.sellers||sellers},
    {match:/FROM dbo.OosTaskBindings b\s+LEFT JOIN dbo.OosRuns/,
      rows:options.bindings||[row]},
    {match:/FROM dbo.OosObservations o/,
      rows:[{source:'BRAND_CENTRAL',records:2,withoutObservationTime:2,
        latestObservedAtUtc:null}]},
    {match:/SELECT COUNT_BIG\(\*\) total FROM dbo.OosIncidents/,
      rows:[{total:1}]},
    {match:/SELECT i.Id id,i.SellerId sellerId,i.Channel marketplace/,
      rows:[{id:'incident1',sellerId:'s1',marketplace:'amazon.in',asin:'B000000001',
        status:'OPEN',ownerId:'worker',communicationStatus:'PENDING',etaDate:null,
        followUpDate:null,nextAction:'Confirm vendor replenishment status'}]}
  ];
  const pool=makeFakePool(routes);
  class Transaction {
    constructor(p){this.pool=p;}
    async begin(){calls.push('begin');}
    request(){return this.pool.request();}
    async commit(){calls.push('commit');}
    async rollback(){calls.push('rollback');}
  }
  const sql={...FAKE_SQL,Transaction,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'}};
  const svc=makeLegacyOosBridge({sql,getPool:async()=>pool,
    resolveAccessProfile:async()=>({permissions:options.permissions||['tasks_view','tasks_execute']}),
    security:{market,assertMarket:(_actor,m)=>{if(m!=='amazon.in')throw Error('denied');},
      globalUser:()=>false},
    explicitSeller:(_user,sellerId)=>{
      if(sellerId!=='s1'||options.revokeSeller)throw Error('Seller out of scope');
    }});
  return {svc,pool,calls};
}
test('R6 bridge is off by default and disabled requests cannot touch legacy data',async()=>{
  delete process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED;
  const {svc,pool}=fixture();
  assert.equal((await svc.status({actorId:'worker'})).enabled,false);
  await assert.rejects(()=>svc.continuity({actorId:'worker',taskId:'oldtask'}),{status:409});
  assert.equal(pool.callsWhere(/FROM dbo.OosTaskBindings/).length,0);
  restore();
});
test('only existing OOS tasks with current authenticated seller scope are readable',async()=>{
  process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED='true';
  for(const opt of [{revoked:true},{revokeSeller:true},{notOos:true},
      {permissions:['tasks_manage']}]){
    const {svc,pool}=fixture(opt);
    await assert.rejects(()=>svc.continuity({actorId:'worker',taskId:'oldtask'}),err=>
      [403,404].includes(err.status));
    assert.equal(pool.callsWhere(/FROM dbo.OosObservations/).length,0);
  }
  restore();
});
test('entire portfolio is rejected on partial seller revocation, not silently redacted',async()=>{
  process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED='true';
  const {svc,pool}=fixture({sellers:[
    ...sellers,{Id:'s2',Marketplace:'amazon.in',MarketplaceSnapshot:'amazon.in',IsActive:true}]});
  await assert.rejects(()=>svc.continuity({actorId:'worker',taskId:'oldtask'}),{status:403});
  assert.equal(pool.callsWhere(/FROM dbo.OosTaskBindings/).length,0);
  restore();
});
test('invalid bound seller or marketplace denies the entire protected response',()=>{
  assert.throws(()=>verifyBindingScope(sellers,[{...normalizeRunRow(row),sellerId:'s2'}],market),{status:403});
  assert.throws(()=>verifyBindingScope(sellers,[{...normalizeRunRow(row),marketplace:'ajio'}],market),{status:403});
});
test('missing and duplicate task bindings are warnings, not a recovery certification',()=>{
  const report=verifyBindingScope(sellers,[],market);
  assert.equal(report.safeToCutOver,false);
  assert.deepEqual(report.problems,[{sellerId:'s1',reason:'NO_LEGACY_RUN_BINDING'}]);
  const duplicate=verifyBindingScope(sellers,[normalizeRunRow(row),normalizeRunRow({...row,id:'binding2',linked:0})],market);
  assert.equal(duplicate.problems.some(x=>x.reason==='DUPLICATE_SELLER_CHANNEL'),true);
  assert.equal(duplicate.problems.some(x=>x.reason==='RUN_MISSING_OR_SCOPE_MISMATCH'),true);
});
test('current scoped read exposes original incident identities, without claiming verified recovery',async()=>{
  process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED='true';
  const {svc,pool,calls}=fixture();
  const result=await svc.continuity({actorId:'worker',taskId:'oldtask',page:1,limit:20});
  assert.equal(result.overview.safeToCutOver,false);
  assert.equal(result.incidents[0].id,'incident1');
  assert.equal(result.sources[0].withoutObservationTime,2);
  assert.equal(result.sources[0].latestObservedAtUtc,null);
  assert.equal(result.recoveryCertification,'UNAVAILABLE_PENDING_TRUSTED_SOURCE');
  assert.equal(calls.at(-1),'commit');
  const queries=pool.callsWhere(/OosIncidents/);
  for(const q of queries)assert.equal(q.inputs.task,'oldtask');
  restore();
});
test('malformed pagination and unavailable R6 scope fail before data reads',async()=>{
  process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED='true';
  const {svc,pool}=fixture();
  await assert.rejects(()=>svc.continuity({actorId:'worker',taskId:'oldtask',limit:200}),{status:400});
  await assert.rejects(()=>svc.continuity({actorId:'worker',taskId:'bad id'}),{status:400});
  assert.equal(pool.callsWhere(/FROM dbo.OosTaskBindings/).length,0);
  restore();
});
