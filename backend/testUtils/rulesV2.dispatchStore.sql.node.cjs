'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('RS06 SQL queue fences concurrent workers, replays committed syncs, and closes abandoned runs', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const database = 'RulesDispatch_' + randomUUID().replaceAll('-', '');
  const config = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    options: { encrypt: false, trustServerCertificate: true, useUTC: false } };
  const admin = await new sql.ConnectionPool(config).connect();
  let pool;
  try {
    await admin.request().query('CREATE DATABASE [' + database + '] COLLATE SQL_Latin1_General_CP1_CI_AS');
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    await require('../migrations/149_rules_v2_lifecycle').up(pool);
    await require('../migrations/150_rules_v2_execution').up(pool);
    const migration = require('../migrations/152_rules_v2_dispatch');
    await migration.up(pool);
    await migration.up(pool);
    await require('../migrations/155_rules_v2_ongoing_dispatch').up(pool);
    const q = stmt => pool.request().query(stmt);
    await q(`INSERT dbo.RulesV2Rules(Id,CreatedBy,State,Revision,DraftVersion,PublishedVersion)
      VALUES ('r','u','ACTIVE',3,1,1);
      INSERT dbo.RulesV2Versions(RuleId,Version,Name,ConfigJson,ConfigHash,CreatedBy)
        VALUES('r',1,'Report','{"action":"REPORT"}',REPLICATE('a',64),'u');
      INSERT dbo.RulesV2Audit(RuleId,Revision,ActorId,Event,DetailsJson) VALUES('r',3,'u','ACTIVATE','{}');`);
    const db = require('../services/tasks/corePersistence').makePersistence({ sql, getPool: async () => pool });
    const store = require('../services/rulesV2/dispatchStore').makeDispatchStore(sql);
    const canonical = require('../services/rulesV2/runStore').makeRunStore(sql);
    const tx = fn => db.transaction(fn);
    const next = () => tx(t => store.claim(t));
    const event = (eventId, sellerId='s') => tx(t => store.enqueueSync(t, { source:'AMAZON_CATALOG',sellerId,eventId }));
    const history = () => tx(t => store.listOccurrences(t,'r',1,100));
    const put = (expectedGeneration, config, slots=[]) => tx(t => store.put(t, {
      actorId:'u',ruleId:'r',version:1,activationRevision:3,expectedGeneration,source:'AMAZON_CATALOG',
      sellerIds:['s'],config,slots,
    }));
    const bindRun = c => tx(async t => {
      await store.fence(t,c);
      const run = await canonical.createClaim(t, { id:randomUUID(),ruleId:'r',actorId:'u',requestId:c.requestId,
        revision:3,version:1,configHash:'a'.repeat(64),token:randomUUID() });
      await store.attachRun(t,c,run.id);
      return run;
    });
    await event('old');
    const binding = await put(0,{kind:'POST_SYNC'});
    assert.equal(binding.generation,1);
    assert.equal(await next(),null);
    await event('other','another-seller');
    assert.equal(await next(),null);
    const duplicates = await Promise.all([event('SYNC'),event('SYNC')]);
    assert.deepEqual(duplicates.sort(),[false,true]);
    assert.equal(await event('sync'),true);
    await assert.rejects(tx(async t => {
      await store.enqueueSync(t,{source:'AMAZON_CATALOG',sellerId:'s',eventId:'rolled-back'});
      throw Error('source rolled back');
    }), /source rolled back/);
    const claims = (await Promise.all([next(),next()])).filter(Boolean);
    assert.equal(claims.length,1);
    const c = claims[0];
    assert.equal(c.ruleId,'r');
    assert.equal((await history()).occurrences[0].eventId,'sync');
    assert.match(c.requestId,/^rs06\.[0-9a-f]{40}$/);
    const run = await bindRun(c);
    await q("UPDATE dbo.RulesV2Occurrences SET LeaseUntilUtc=DATEADD(second,-1,SYSUTCDATETIME()) WHERE Status='RUNNING'");
    const recovered = await next();
    assert.equal(recovered.id,c.id);
    assert.equal(recovered.requestId,c.requestId);
    assert.equal(recovered.runId,run.id);
    assert.notEqual(recovered.token,c.token);
    await assert.rejects(tx(t=>store.fence(t,c)),{code:'RULES_DISPATCH_LEASE_LOST'});
    assert.equal(await tx(t=>store.finish(t,c,{status:'FAILED'})),false);
    await tx(async t => {
      await store.fence(t,recovered);
      await canonical.complete(t,run.id,run.token,{metadata:{source:'STORED_CATALOG'},items:[]});
      assert.equal(await store.finish(t,recovered,{status:'SUCCEEDED',runId:run.id}),true);
    });
    assert.equal(await tx(t=>store.finish(t,recovered,{status:'SUCCEEDED',runId:run.id})),true);
    assert.equal(await event('sync'),false);
    assert.equal(await next(),null);

    await event('crash-after-attach');
    const interrupted = await next();
    const abandoned = await bindRun(interrupted);
    const stop = () => tx(t => store.stop(t,{ruleId:'r',expectedGeneration:1}));
    assert.equal((await stop()).enabled,false);
    await assert.rejects(stop(),{code:'RULES_DISPATCH_CONFLICT'});
    await assert.rejects(tx(t=>store.fence(t,interrupted)),{code:'RULES_DISPATCH_SUPERSEDED'});
    const closed = await tx(t=>canonical.findById(t,'r',abandoned.id));
    assert.equal(closed.status,'FAILED');
    assert.equal(closed.retryable,false);
    assert.equal((await history()).pagination.total,0);

    const now = Date.now();
    const slot = (localDate,offset) => ({localDate,atUtc:new Date(now+offset).toISOString(),state:'PENDING',reason:null});
    await put(2,{kind:'SCHEDULE',graceMinutes:5},[slot('2026-01-01',-3600000),slot('2026-01-02',-1000),slot('2026-01-03',3600000)]);
    const onTime=await next();
    assert.equal(onTime.kind,'SCHEDULE');
    assert.deepEqual((await history()).occurrences.map(o=>o.status),['PENDING','RUNNING','MISSED']);
    const attemptsRun=await bindRun(onTime);
    await q("UPDATE dbo.RulesV2Occurrences SET Attempts=6,LeaseUntilUtc=DATEADD(second,-1,SYSUTCDATETIME()) WHERE Status='RUNNING'");
    assert.equal(await next(),null);
    assert.equal((await history()).occurrences.find(o=>o.id===onTime.id).failureCode,'RULES_DISPATCH_EXHAUSTED');
    assert.equal((await tx(t=>canonical.findById(t,'r',attemptsRun.id))).status,'FAILED');

    await put(3,{kind:'POST_SYNC'});
    await q("UPDATE dbo.RulesV2Rules SET State='PAUSED',Revision=Revision+1 WHERE Id='r'");
    await event('while-paused');
    assert.equal(await next(),null);
    await q(`UPDATE dbo.RulesV2Rules SET State='ACTIVE',Revision=Revision+1 WHERE Id='r';
      INSERT dbo.RulesV2Audit(RuleId,Revision,ActorId,Event,DetailsJson) VALUES('r',5,'u','ACTIVATE','{}');`);
    await event('new-activation');
    assert.equal(await next(),null);
    assert.equal((await history()).pagination.total,0);
  } finally {
    if (pool) await pool.close();
    try { await admin.request().query("IF DB_ID('" + database + "') IS NOT NULL BEGIN ALTER DATABASE [" + database +
      '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']; END;'); }
    finally { await admin.close(); }
  }
});
