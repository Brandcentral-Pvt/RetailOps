import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import tasksApi from '../../services/retainedTasksApi.js';

const originalFetch = globalThis.fetch;
const originalStorage = globalThis.localStorage;
afterEach(() => { globalThis.fetch = originalFetch; globalThis.localStorage = originalStorage; });
function capture() {
  const requests = [];
  globalThis.localStorage = { getItem: () => null };
  globalThis.fetch = async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ success: true, data: {} }) }; };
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

test('canonical identity asks the server for the selected version format and preserves cancellation', async () => {
  const calls = capture(), controller = new AbortController();
  await tasksApi.canonicalTemplate('template/one', { versionId: 'old?version', signal: controller.signal });
  await tasksApi.canonicalVersions({ latestOnly: true, page: 2, limit: 10 }, { signal: controller.signal });
  await tasksApi.canonicalSource('template/one', 'version/two', { signal: controller.signal });
  assert.equal(calls[0].url, '/api/tasks-workspace/core/templates/template%2Fone?versionId=old%3Fversion');
  assert.equal(calls[1].url, '/api/tasks-workspace/core/versions?latestOnly=true&page=2&limit=10');
  assert.equal(calls[2].url, '/api/tasks-workspace/core/templates/template%2Fone/versions/version%2Ftwo/source');
  for (const call of calls) assert.equal(call.options.signal, controller.signal);
});

test('canonical save retries preserve the entire definition and exact request identity', async () => {
  const calls = capture();
  const command = { requestId: 'draft_same_command', expectedRevision: 8,
    definition: { schemaVersion: 1, profileKey: 'MANAGEMENT_REQUEST', source: null, policy: { assignment: null } } };
  await tasksApi.canonicalUpdateDraft('t1', 'v1', command);
  await tasksApi.canonicalUpdateDraft('t1', 'v1', command);
  assert.equal(calls[0].url, '/api/tasks-workspace/core/templates/t1/versions/v1');
  assert.equal(calls[0].options.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].options.body), command);
  assert.deepEqual(calls[0], calls[1]);
});

test('workbook preview and commit retain the file and explicit report mappings without setting a multipart boundary', async () => {
  const calls = capture(), controller = new AbortController();
  const file = new File(['synthetic bytes'], 'daily.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const mappings = [{ groupKey: 'report_group', profileKey: 'ADS_WALLET_REPORT' }];
  const command = { requestId: 'import_same_command', expectedRevision: 0, previewHash: 'a'.repeat(64), profileMappings: mappings };
  await tasksApi.canonicalImportPreview(file, mappings, { signal: controller.signal });
  await tasksApi.canonicalImportCommit(file, command);
  await tasksApi.canonicalImportCommit(file, command);
  assert.equal(calls[0].url, '/api/tasks-workspace/core/imports/preview');
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(calls[1].url, '/api/tasks-workspace/core/imports/commit');
  for (const call of calls) {
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.headers['Content-Type'], undefined);
    assert.equal(call.options.body.get('file'), file);
    assert.deepEqual(JSON.parse(call.options.body.get('profileMappings')), mappings);
  }
  for (const call of calls.slice(1)) {
    assert.equal(call.options.body.get('requestId'), command.requestId);
    assert.equal(call.options.body.get('expectedRevision'), '0');
    assert.equal(call.options.body.get('previewHash'), command.previewHash);
  }
});

test('workbook access loss and stale preview errors retain status and source diagnostics', async () => {
  capture();
  const payload = { success: false, code: 'TASKS_WORKBOOK_PREVIEW_STALE', error: 'The target draft changed.', details: { profileKey: 'GMS_DAILY_REPORT' } };
  globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => payload });
  await assert.rejects(tasksApi.canonicalImportCommit(new File(['x'], 'daily.xlsx'), { requestId: 'same', expectedRevision: 0 }),
    error => error.status === 409 && error.code === payload.code && error.payload === payload);
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ success: false, error: 'Access revoked', code: 'TASKS_CORE_FORBIDDEN' }) });
  await assert.rejects(tasksApi.canonicalImportPreview(new File(['x'], 'daily.xlsx')), { status: 403, code: 'TASKS_CORE_FORBIDDEN' });
});
