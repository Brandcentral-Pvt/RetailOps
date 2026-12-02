import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import tasksApi from '../../services/tasksApi.js';

const originalFetch = globalThis.fetch;
const originalStorage = globalThis.localStorage;
afterEach(() => { globalThis.fetch = originalFetch; globalThis.localStorage = originalStorage; });
function capture() {
  const requests = [];
  globalThis.localStorage = { getItem: () => null };
  globalThis.fetch = async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ success: true }) }; };
  return requests;
}
test('report methods exist and preserve date and seller filters', async () => {
  const calls = capture(), params = { sellerId: 's1', dateFrom: '2026-11-01', dateTo: '2026-11-30' };
  for (const method of ['getDashboardSummary', 'getDepartmentPerformance', 'getSellerPerformance', 'getBrandManagerPerformance', 'getReviewerPerformance']) await tasksApi[method](params);
  assert.equal(calls.length, 5);
  for (const call of calls) { const url = new URL(call.url, 'https://example.invalid'); for (const [key, value] of Object.entries(params)) assert.equal(url.searchParams.get(key), value); }
});
test('template generation filters and exact version identity reach the server', async () => {
  const calls = capture();
  await tasksApi.getTemplateSummary({ generation: 'legacy' });
  await tasksApi.studioVersions(2, 10, 't1');
  assert.equal(calls[0].url, '/api/pems/templates/summary?generation=legacy');
  assert.equal(calls[1].url, '/api/pems/replacement/studio/versions?page=2&limit=10&templateId=t1');
});
test('existing transition calls use the registered endpoint and accepted body shape', async () => {
  const calls = capture();
  await tasksApi.transitionStatus('t1', 'ACCEPTED', 'Accepted work');
  await tasksApi.bulkTransition(['t1', 't2'], 'ASSIGNED', 'Assigned work');
  assert.equal(calls[0].url, '/api/pems/instances/t1/transition');
  assert.deepEqual(JSON.parse(calls[0].options.body), { toStatus: 'ACCEPTED', details: 'Accepted work' });
  assert.deepEqual(JSON.parse(calls[1].options.body), { ids: ['t1', 't2'], toStatus: 'ASSIGNED', remarks: 'Assigned work' });
});
test('teammate My Day and immutable submission pagination preserve scope parameters', async () => {
  const calls = capture();
  await tasksApi.getMyDay('u1'); await tasksApi.oversightSubmissionItems('reviews', 't1', { page: 2, limit: 25 });
  assert.equal(calls[0].url, '/api/pems/my-day?userId=u1');
  assert.equal(calls[1].url, '/api/pems/replacement/oversight/tasks/t1/submission-items?page=2&limit=25&mode=reviews');
});
test('evidence download authorization failures retain status for clearing private UI state', async () => {
  capture(); globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'Access revoked', code: 'TASK_FORBIDDEN' }) });
  await assert.rejects(tasksApi.oversightEvidence('reviews', 't1', 'e1'), { status: 403, code: 'TASK_FORBIDDEN' });
});
test('review retry command reaches the exact task without changing revision or request identity', async () => {
  const calls = capture();
  const command = { requestId: 'same-retry-id', expectedRevision: 7, submissionId: 'sealed', submissionRevision: 6, decision: 'RETURN_ITEM', itemId: 'item', feedback: 'Provide current evidence.' };
  await tasksApi.reviewDecision('task/one', command);
  await tasksApi.reviewDecision('task/one', command);
  assert.equal(calls[0].url, '/api/pems/replacement/oversight/tasks/task%2Fone/decisions');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), command);
  assert.deepEqual(calls[0], calls[1]);
});
test('notification cursors preserve bigint precision and abort signals', async () => {
  const calls = capture(), controller = new AbortController();
  await tasksApi.employeeWorkspaceEvents({ cursor: '9007199254740993', limit: 50 }, { signal: controller.signal });
  await tasksApi.oversightEvents('reviews', { cursor: '9007199254740993', limit: 50 }, { signal: controller.signal });
  for (const call of calls) {
    assert.equal(new URL(call.url, 'https://example.invalid').searchParams.get('cursor'), '9007199254740993');
    assert.equal(call.options.signal, controller.signal);
  }
  assert.equal(new URL(calls[1].url, 'https://example.invalid').searchParams.get('mode'), 'reviews');
});
test('review history pagination remains task and view scoped', async () => {
  const calls = capture();
  await tasksApi.employeeReviewHistory('task', { page: 2, limit: 25 });
  await tasksApi.oversightReviewHistory('reviews', 'task', { page: 3, limit: 25 });
  assert.equal(calls[0].url, '/api/pems/replacement/employee/tasks/task/review-history?page=2&limit=25');
  assert.equal(calls[1].url, '/api/pems/replacement/oversight/tasks/task/review-history?page=3&limit=25&mode=reviews');
});
