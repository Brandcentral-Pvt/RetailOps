'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { makeExecution } = require('../services/rulesV2/execution');
const { hash } = require('../services/rulesV2/lifecycle');

const actorId = 'manager';
const ruleId = 'stock-rule';
const input = { requestId: 'run-1', expectedRevision: 3, expectedVersion: 1 };
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const catalog = { name: 'Stock rule', source: 'AMAZON_CATALOG', sellerIds: ['s1'],
  condition: { field: 'stock', operator: 'eq', value: 0 }, action: 'REPORT' };
const ads = { name: 'Ads rule', source: 'AMAZON_ADS', sellerIds: ['s1'], window: { days: 7 },
  condition: { field: 'adsSpend', operator: 'gt', value: 0 }, action: 'REPORT' };
const version = (number, config) => ({ version: number, config, hash: hash(config) });
const result = { evaluated: 1, matched: 1, unmatched: 0, unknown: 0,
  items: [{ catalogId: 'c1', sellerId: 's1', asin: 'B000000001', sku: 'SKU1',
    verdict: 'MATCHED', evidence: { stock: 0 }, action: 'REPORT' }],
  metadata: { source: 'STORED_CATALOG', temporal: 'current', timeZone: 'Asia/Kolkata', liveProof: false } };

function fixture(automatic) {
  const control = { rejectEvaluation: null, loseCommit: null, beforeEvaluation: null, afterCommit: null,
    grants: new Set(['AMAZON_CATALOG', 'AMAZON_ADS']), canRead: true, canManage: true, sellersActive: true };
  const rule = { Id: ruleId, State: 'ACTIVE', Revision: 3, LastActivationRevision: 3, DraftVersion: 1, PublishedVersion: 1 };
  const versions = new Map([[1, version(1, catalog)], [2, version(2, ads)]]);
  const evaluated = [];
  let serial = Promise.resolve(), nextId = 1;
  let state = { runs: new Map(), items: new Map() };
  // Queue each transaction as SQL SERIALIZABLE would. Roll back fixture writes
  // on exceptions and optionally drop the acknowledgement after a real commit.
  const db = {
    transaction(work) {
      const current = serial.then(async () => {
        const tx = structuredClone(state);
        const value = await work(tx);
        const stage = tx.stage;
        delete tx.stage;
        state = tx;
        if (control.afterCommit) control.afterCommit(stage, tx);
        if (stage && control.loseCommit === stage) {
          control.loseCommit = null;
          throw failure(503, 'TASKS_COMMIT_OUTCOME_UNKNOWN');
        }
        return value;
      });
      serial = current.catch(() => {});
      return current;
    },
  };
  const authorize = async (_tx, id, write) => {
    if (!control.canRead || (write && !control.canManage)) throw failure(403, 'DENIED');
    return { Id: id };
  };
  const portfolio = async (_tx, _user, config, active) => {
    if (!control.grants.has(config.source) || (active && !control.sellersActive)) throw failure(403, 'DENIED');
  };
  const loadRule = async (tx, user, id) => {
    if (rule.Id !== id) throw failure(404, 'NOT_FOUND');
    const draft = versions.get(rule.DraftVersion), published = versions.get(rule.PublishedVersion) || null;
    await portfolio(tx, user, draft.config, false);
    if (published) await portfolio(tx, user, published.config, false);
    return { r: { ...rule }, draft, published };
  };
  const loadVersion = async (_tx, _id, num) => {
    if (!versions.has(num)) throw failure(404, 'NOT_FOUND');
    return versions.get(num);
  };
  const setStage = (tx, stage, run) => {
    tx.stage = stage;
    tx.runs.set(run.id, run);
    return structuredClone(run);
  };
  const store = {
    async ready() {},
    async findRequest(tx, actor, request) {
      return [...tx.runs.values()].find(run => run.actorId === actor && run.requestId === request) || null;
    },
    async findById(tx, rule, id) {
      const run = tx.runs.get(id);
      return run?.ruleId === rule ? run : null;
    },
    async findActive(tx,rule,excludeId){return [...tx.runs.values()].find(r=>r.ruleId===rule&&r.status==='RUNNING'&&r.id!==excludeId)||null;},
    async createClaim(tx, values) {
      assert.equal(await this.findRequest(tx, values.actorId, values.requestId), null);
      return setStage(tx, 'claim', { ...values, status: 'RUNNING', attempts: 1, leaseExpired: false,
        admittedAtMs: Date.parse('2026-02-01T10:00:00Z'), leaseUntilUtc: new Date('2026-02-01T10:02:00Z'), createdAtUtc: new Date('2026-02-01T10:00:00Z'),
        completedAtUtc: null, failureCode: null, retryable: false, metadata: null,
        evaluated: 0, matched: 0, unmatched: 0, unknown: 0 });
    },
    async reclaim(tx, id, token) {
      const run = tx.runs.get(id);
      if (!run || run.attempts >= 3 || !(run.status === 'RUNNING' && run.leaseExpired || run.status === 'FAILED' && run.retryable)) return null;
      return setStage(tx, 'claim', { ...run, status: 'RUNNING', token, attempts: run.attempts + 1,
        completedAtUtc: null, leaseExpired: false, retryable: false, failureCode: null });
    },
    async expireExhausted(tx, id) {
      const run = tx.runs.get(id);
      if (run.status !== 'RUNNING' || !run.leaseExpired || run.attempts < 3) return null;
      return setStage(tx, 'failure', { ...run, status: 'FAILED', retryable: false, token: null,
        failureCode: 'RULES_ATTEMPTS_EXHAUSTED', completedAtUtc: new Date() });
    },
    async endFailure(tx, id, token, { code, retryable }) {
      const run = tx.runs.get(id);
      if (run?.status !== 'RUNNING' || token !== run.token) return null;
      return setStage(tx, 'failure', { ...run, status: 'FAILED', token: null, retryable: retryable && run.attempts < 3,
        failureCode: code, completedAtUtc: new Date() });
    },
    async complete(tx, id, token, output) {
      const run = tx.runs.get(id);
      if (run?.status !== 'RUNNING' || token !== run.token) return null;
      const rows = output.items;
      tx.items.set(id, structuredClone(rows));
      return setStage(tx, 'complete', { ...run, status: 'SUCCEEDED', token: null, completedAtUtc: new Date(),
        metadata: output.metadata, evaluated: rows.length, matched: rows.filter(r => r.verdict === 'MATCHED').length,
        unmatched: rows.filter(r => r.verdict === 'UNMATCHED').length, unknown: rows.filter(r => r.verdict === 'UNKNOWN').length });
    },
    async list(tx, rule, allowed, page, limit) {
      const runs = [...tx.runs.values()].filter(r => r.ruleId === rule && allowed.includes(versions.get(r.version).config.source));
      return { runs: runs.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: runs.length } };
    },
    async items(tx, id, page, limit) {
      const rows = tx.items.get(id) || [];
      return { items: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length } };
    },
  };
  const engine = makeExecution({ sql: {}, db, store, automatic, authorize, portfolio, allowedSources: () => [...control.grants],
    loadRule, loadVersion, generateId: () => 'id-' + nextId++,
    evaluateRun: async (_tx, _sql, config, now) => {
      evaluated.push({ config, now });
      if (control.beforeEvaluation) await control.beforeEvaluation();
      if (control.rejectEvaluation) throw control.rejectEvaluation;
      return structuredClone(result);
    } });
  const execute = (changes = {}) => engine.execute({ actorId, ruleId, input, ...changes });
  const run = () => [...state.runs.values()][0];
  return { control, rule, versions, evaluated, engine, execute, run, state: () => state };
}

test('execution pins the approved version when a newer draft is already saved', async () => {
  const f = fixture();
  f.rule.DraftVersion = 2;
  const output = await f.execute();
  assert.equal(output.status, 'SUCCEEDED');
  assert.equal(output.version, 1);
  assert.equal(output.configHash, hash(catalog));
  assert.equal(f.evaluated[0].config.source, 'AMAZON_CATALOG');
  assert.equal(output.matched, 1);
  assert.equal(f.state().items.get(output.id).length, 1);
  assert.equal('token' in output, false);
});

test('stale revision, stale published version and inactive rules are rejected before a claim', async () => {
  for (const setup of [f => { f.rule.Revision++; }, f => { f.rule.PublishedVersion = 2; },
    f => { f.rule.State = 'PAUSED'; }, f => { f.rule.State = 'DRAFT'; f.rule.PublishedVersion = null; }]) {
    const f = fixture();
    setup(f);
    await assert.rejects(f.execute(), { status: 409 });
    assert.equal(f.state().runs.size, 0);
    assert.equal(f.evaluated.length, 0);
  }
});

test('execution refuses unapproved command fields and revoked operating access', async () => {
  const f = fixture();
  for (const extras of [{ expectedVersion: 0 }, { expectedRevision: '3' },
    { requestId: 'all' }, { source: 'AMAZON_ADS' }, { config: catalog }]) {
    await assert.rejects(f.execute({ input: { ...input, ...extras } }), { status: 400 });
  }
  for (const control of [{ canManage: false }, { canRead: false }, { sellersActive: false }, { grants: new Set() }]) {
    const denied = fixture();
    Object.assign(denied.control, control);
    await assert.rejects(denied.execute(), { status: 403 });
    assert.equal(denied.state().runs.size, 0);
  }
});

test('concurrent submissions and subsequent exact replays produce one evaluation and one report', async () => {
  const f = fixture();
  const parallel = await Promise.all([f.execute(), f.execute()]);
  assert.equal(parallel[0].id, parallel[1].id);
  assert.ok(parallel.every(r => ['RUNNING', 'SUCCEEDED'].includes(r.status)));
  const replay = await f.execute();
  assert.equal(replay.status, 'SUCCEEDED');
  assert.equal(replay.replayed, true);
  assert.equal(f.state().runs.size, 1);
  assert.equal(f.evaluated.length, 1);
  assert.equal(f.run().attempts, 1);
  assert.equal(f.state().items.get(replay.id).length, 1);
  await assert.rejects(f.execute({ input: { ...input, expectedVersion: 2 } }), { status: 409 });
});

test('a lost commit response can be reconciled using the original request identity', async () => {
  const f = fixture();
  f.control.loseCommit = 'complete';
  await assert.rejects(f.execute(), { status: 503, code: 'TASKS_COMMIT_OUTCOME_UNKNOWN' });
  const replay = await f.execute();
  assert.equal(replay.status, 'SUCCEEDED');
  assert.equal(f.evaluated.length, 1);
  assert.equal(f.state().items.size, 1);
});

test('an unacknowledged claim can be inspected and recovered after lease expiry', async () => {
  const f = fixture();
  f.control.loseCommit = 'claim';
  await assert.rejects(f.execute(), { status: 503, code: 'TASKS_COMMIT_OUTCOME_UNKNOWN' });
  assert.equal(f.run().status, 'RUNNING');
  assert.equal((await f.execute()).status, 'RUNNING');
  assert.equal(f.evaluated.length, 0);
  f.run().leaseExpired = true;
  const recovered = await f.execute();
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(recovered.attempts, 2);
  assert.equal(f.evaluated.length, 1);
});

test('retryable failures exhaust a fixed budget on the same request and persist no partial results', async () => {
  const f = fixture();
  f.control.rejectEvaluation = failure(503, 'TASKS_DATABASE_UNAVAILABLE');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const run = await f.execute();
    assert.equal(run.status, 'FAILED');
    assert.equal(run.attempts, attempt);
    assert.equal(run.retryable, attempt < 3);
    assert.equal(f.state().items.size, 0);
  }
  assert.equal((await f.execute()).attempts, 3);
  assert.equal(f.evaluated.length, 3);
});

test('an exhausted crashed claim becomes terminal without another evaluation', async () => {
  const f = fixture();
  f.control.loseCommit = 'claim';
  await assert.rejects(f.execute(), { status: 503, code: 'TASKS_COMMIT_OUTCOME_UNKNOWN' });
  Object.assign(f.run(), { leaseExpired: true, attempts: 3 });
  const terminal = await f.execute();
  assert.equal(terminal.status, 'FAILED');
  assert.equal(terminal.retryable, false);
  assert.equal(terminal.attempts, 3);
  assert.equal(f.evaluated.length, 0);
});

test('terminal condition failures cannot be retried with the same request', async () => {
  const f = fixture();
  f.control.rejectEvaluation = failure(400, 'RULES_INVALID');
  assert.equal((await f.execute()).status, 'FAILED');
  const replay = await f.execute();
  assert.equal(replay.status, 'FAILED');
  assert.equal(replay.retryable, false);
  assert.equal(f.evaluated.length, 1);
});

test('historical runs recheck their pinned source after the active publication changes', async () => {
  const f = fixture();
  const run = await f.execute();
  f.rule.DraftVersion = f.rule.PublishedVersion = 2;
  f.rule.Revision++;
  f.control.canManage = false;
  const request = { actorId: 'reader', ruleId, runId: run.id, page: 1, limit: 10 };
  const historical = await f.engine.getRun(request);
  assert.equal(historical.version, 1);
  assert.equal('token' in historical, false);
  assert.equal((await f.engine.getRunItems(request)).items[0].evidence.stock, 0);
  f.control.grants.delete('AMAZON_CATALOG');
  await assert.rejects(f.engine.getRun(request), { status: 403 });
  await assert.rejects(f.engine.getRunItems(request), { status: 403 });
  assert.equal((await f.engine.listRuns(request)).pagination.total, 0);
  await assert.rejects(f.engine.getRun({ ...request, ruleId: 'another-rule' }), { status: 404 });
});


test('recovery after a draft-only edit still uses the original accepted time and publication', async () => {
  const f = fixture();
  f.control.loseCommit = 'claim';
  await assert.rejects(f.execute(), { status: 503 });
  Object.assign(f.rule, { Revision: 4, DraftVersion: 2 });
  f.run().leaseExpired = true;
  const completed = await f.execute();
  assert.equal(completed.version, 1);
  assert.equal(completed.status, 'SUCCEEDED');
  assert.equal(Number(f.evaluated[0].now), Date.parse('2026-02-01T10:00:00Z'));
});

test('a stale worker whose lease was reclaimed cannot evaluate or finish the replacement worker’s run', async () => {
  const f = fixture();
  f.control.afterCommit = (stage, tx) => {
    if (stage !== 'claim') return;
    const admitted = [...tx.runs.values()][0];
    tx.runs.set(admitted.id, { ...admitted, token: 'replacement-owner', attempts: 2 });
  };
  const response = await f.execute();
  assert.equal(response.status, 'RUNNING');
  assert.equal(f.evaluated.length, 0);
  assert.equal(f.state().items.size, 0);
  assert.equal('token' in response, false);
});

test('a claim pending across pause and reactivation cannot run under the new activation', async () => {
  const f = fixture();
  f.control.loseCommit = 'claim';
  await assert.rejects(f.execute(), { status: 503 });
  Object.assign(f.rule, { LastActivationRevision: 5, Revision: 5 });
  f.run().leaseExpired = true;
  const failed = await f.execute();
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.retryable, false);
  assert.equal(f.evaluated.length, 0);
});

test('access revoked between durable admission and evaluation prevents any item reads or report writes', async () => {
  const f = fixture();
  f.control.afterCommit = stage => {
    if (stage === 'claim') f.control.grants.delete('AMAZON_CATALOG');
  };
  await assert.rejects(f.execute(), { status: 403 });
  assert.equal(f.evaluated.length, 0);
  assert.equal(f.state().items.size, 0);
});

test('history refuses evidence if the pinned version hash disagrees with the recorded run', async () => {
  const f = fixture();
  const run = await f.execute();
  f.versions.set(1, { ...f.versions.get(1), hash: 'f'.repeat(64) });
  const request = { actorId, ruleId, runId: run.id, page: 1, limit: 10 };
  await assert.rejects(f.engine.getRun(request), { status: 503 });
  await assert.rejects(f.engine.getRunItems(request), { status: 503 });
});

test('automatic admission survives a lost acknowledgement and a draft edit with one canonical run', async () => {
  const occurrence = { actorId, ruleId, version: 1, activationRevision: 3, requestId: 'rs06.' + 'a'.repeat(40) };
  const automatic = {
    async fence(_tx, c, rule) { assert.equal(c.activationRevision, rule.r.LastActivationRevision); },
    async attachRun(tx, _c, id) { assert.ok(!tx.link || tx.link === id); tx.link = id; },
    async finish(tx, _c, outcome) {
      assert.equal(tx.runs.get(tx.link).status, 'SUCCEEDED');
      assert.equal(outcome.runId, tx.link); tx.occurrenceStatus = outcome.status; return true;
    },
  };
  const f = fixture(automatic);
  await assert.rejects(f.execute({ input: { ...input, requestId: occurrence.requestId } }), { status: 400 });
  f.rule.Revision++;
  f.control.loseCommit = 'claim';
  await assert.rejects(f.engine.executeAutomatic(occurrence), { code: 'TASKS_COMMIT_OUTCOME_UNKNOWN' });
  assert.equal(f.run().revision, 4);
  f.rule.Revision++;
  f.run().leaseExpired = true;
  const retried = await f.engine.executeAutomatic(occurrence);
  assert.deepEqual([retried.id, retried.revision, retried.status], [f.state().link, 4, 'SUCCEEDED']);
  assert.equal(f.state().occurrenceStatus, 'SUCCEEDED');
  assert.equal(f.evaluated.length, 1);
  assert.equal(f.state().runs.size, 1);
});

test('replacing an automatic trigger between admission and performance prevents evaluation', async () => {
  let active = true;
  const occurrence = { actorId, ruleId, version: 1, activationRevision: 3, requestId: 'rs06.' + 'b'.repeat(40) };
  const f = fixture({
    async fence() { if (!active) throw failure(409, 'RULES_DISPATCH_SUPERSEDED'); },
    async attachRun(tx, _c, id) { tx.link = id; },
    async finish() { assert.fail('a retired approval must never complete'); },
  });
  f.control.afterCommit = stage => { if (stage === 'claim') active = false; };
  await assert.rejects(f.engine.executeAutomatic(occurrence), { code: 'RULES_DISPATCH_SUPERSEDED' });
  assert.equal(f.evaluated.length, 0);
  assert.equal(f.state().items.size, 0);
});

test('candidate overflow and merchant mapping problems retain distinct failure codes',async()=>{
  for(const code of ['RULES_PORTFOLIO_LIMIT','RULES_TASK_MERCHANT_MAPPING_MISSING']){
    const f=fixture();
    f.control.rejectEvaluation=failure(400,code);
    const run=await f.execute();
    assert.equal(run.status,'FAILED');
    assert.equal(run.failureCode,code);
    assert.equal(run.retryable,false);
  }
});

test('new request cannot bypass an existing unfinished manual run; same identity can recover',async()=>{
  const f=fixture();
  f.control.loseCommit='claim';
  await assert.rejects(f.execute(),{code:'TASKS_COMMIT_OUTCOME_UNKNOWN'});
  const original=f.run().id;
  await assert.rejects(f.execute({input:{...input,requestId:'different-request'}}),{code:'RULES_RUN_ALREADY_RUNNING'});
  assert.equal(f.state().runs.size,1);
  assert.equal(f.evaluated.length,0);
  f.run().leaseExpired=true;
  const observed=await f.engine.getRun({actorId,ruleId,runId:original});
  assert.equal(observed.leaseExpired,true);
  assert.equal(observed.requestId,input.requestId);
  const recovered=await f.execute();
  assert.equal(recovered.id,original);
  assert.equal(recovered.status,'SUCCEEDED');
  assert.equal(recovered.attempts,2);
  assert.equal(f.evaluated.length,1);
});
test('execution timeout is persisted as retryable and contains no partial evidence',async()=>{
  const f=fixture();f.control.rejectEvaluation=failure(503,'RULES_RUN_TIMEOUT');
  const run=await f.execute();
  assert.equal(run.status,'FAILED');assert.equal(run.failureCode,'RULES_RUN_TIMEOUT');assert.equal(run.retryable,true);
  assert.equal(f.state().items.size,0);
  f.control.rejectEvaluation=null;
  const retried=await f.execute();assert.equal(retried.id,run.id);assert.equal(retried.status,'SUCCEEDED');
});

test('wrapped SQL lock and query failures keep distinct durable retry codes',async()=>{
  for(const [cause,expected] of [
    [{number:1222},'RULES_DATABASE_LOCK_TIMEOUT'],
    [{number:1205},'RULES_DATABASE_DEADLOCK'],
    [{code:'ETIMEOUT'},'RULES_QUERY_TIMEOUT'],
    [{code:'ESOCKET'},'RULES_DATABASE_CONNECTION_UNAVAILABLE']
  ]){
    const f=fixture();
    f.control.rejectEvaluation=Object.assign(failure(503,'TASKS_DATABASE_UNAVAILABLE'),{cause});
    const result=await f.execute();
    assert.equal(result.status,'FAILED');
    assert.equal(result.failureCode,expected);
    assert.equal(result.retryable,true);
    assert.equal(f.state().items.size,0);
  }
});
