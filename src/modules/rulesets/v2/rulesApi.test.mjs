import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRulesApi } from './rulesApi.mjs';

test('selected options retain empty and explicit identities, use current credentials and accept cancellation', async () => {
  const calls = [];
  const api = makeRulesApi({ baseUrl: '/api/', fetcher: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ success: true, data: { sellers: [] } });
  } });
  const { signal } = new AbortController();
  assert.deepEqual(await api.sellers({ ids: [], signal }), { sellers: [] });
  await api.templates({ ids: ['a', 'b'], search: 'Ops & quality', page: 2, limit: 12 });
  assert.equal(calls[0].url, '/api/rulesets-v2/options/sellers?ids=&page=1&limit=25');
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(calls[0].options.signal.aborted,false);
  assert.equal(calls[0].options.credentials, 'include');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[1].url, '/api/rulesets-v2/options/templates?ids=a%2Cb&search=Ops+%26+quality&page=2&limit=12');
});

test('authorization denial survives a non-JSON response and an invalid success response fails closed', async () => {
  const denied = makeRulesApi({ fetcher: async () => new Response('Access denied', { status: 403 }) });
  await assert.rejects(denied.schema(), { status: 403 });
  const bad = makeRulesApi({ fetcher: async () => Response.json({ success: true }) });
  await assert.rejects(bad.detail('id'), { status: 502 });
});

test('run command preserves the exact approved revision, publication and operation identity', async () => {
  const body = { expectedRevision: 3, expectedVersion: 1, requestId: 'receipt-7' };
  const api = makeRulesApi({ fetcher: async (url, options) => {
    assert.equal(url, '/api/rulesets-v2/rules/rule-123/runs');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), body);
    return Response.json({ success: true, data: { id: 'run-77', status: 'RUNNING' } }, { status: 202 });
  } });
  assert.equal((await api.run('rule-123', body)).id, 'run-77');
});

test('legacy review and cutover use separate commands tied to the same rule and review', async () => {
  const calls = [];
  const api = makeRulesApi({ fetcher: async (url, options) => {
    calls.push({ url, method: options.method, body: options.body && JSON.parse(options.body), signal: options.signal });
    return Response.json({ success: true, data: {} });
  } });
  const { signal } = new AbortController();
  const identity = 'original/1';
  const reviewId = '1c70a150-08dd-40c4-9245-098e4cdaac29';
  await api.legacyList({ page: 2, limit: 25 }, { signal });
  await api.legacyDetail(identity, { signal });
  await api.compareLegacy(identity, { templateVersionId: 'v7' }, { signal });
  await api.migrateLegacy(identity, reviewId, { signal });
  assert.deepEqual(calls.map(c => [c.url, c.method, c.body]), [
    ['/api/rulesets-v2/legacy?page=2&limit=25', 'GET', undefined],
    ['/api/rulesets-v2/legacy/original%2F1', 'GET', undefined],
    ['/api/rulesets-v2/legacy/original%2F1/compare', 'POST', { templateVersionId: 'v7' }],
    ['/api/rulesets-v2/legacy/original%2F1/apply', 'POST', { reviewId, confirm: true }],
  ]);
  assert.ok(calls.slice(0,2).every(c=>c.signal instanceof AbortSignal&&!c.signal.aborted));
  assert.ok(calls.slice(2).every(c=>c.signal===signal));
});

test('combined template picker sends the selected source while ordinary options are unchanged',async()=>{
  const calls=[];
  const api=makeRulesApi({fetcher:async url=>{calls.push(url);return Response.json({success:true,data:{templates:[]}});}});
  await api.templates({source:'CATALOG_GMS',ids:['v1'],limit:100});
  await api.sellers({source:'CATALOG_GMS'});
  assert.deepEqual(calls,[
    '/api/rulesets-v2/options/templates?ids=v1&page=1&limit=100&source=CATALOG_GMS',
    '/api/rulesets-v2/options/sellers?page=1&limit=25'
  ]);
});
