import test from 'node:test';
import assert from 'node:assert/strict';
import { changeTaskSystem, existingTaskLocation, initialTaskSystem, readTaskSystem } from '../taskExperience.js';

test('old task, create, seller and user links keep their compatible handler after rollout', () => {
  for (const query of ['task=old-task', 'template=old-template&new=1', 'sellerId=seller-1', 'userId=employee-1']) {
    assert.equal(initialTaskSystem(new URLSearchParams(query), { enabled: true }), 'existing');
  }
});

test('explicit template workflow links never fall through to old record APIs when disabled', () => {
  const params = new URLSearchParams('taskSystem=versioned&task=new-task');
  assert.equal(initialTaskSystem(params, { enabled: false }), 'versioned');
  assert.equal(params.get('task'), 'new-task');
});

test('new navigation uses available template workflows and closed environments keep existing work', () => {
  assert.equal(initialTaskSystem(new URLSearchParams(), { enabled: true }), 'versioned');
  assert.equal(initialTaskSystem(new URLSearchParams(), { enabled: false }), 'existing');
  assert.equal(initialTaskSystem(new URLSearchParams('taskSystem=existing'), { enabled: true }), 'existing');
});

test('switching generations discards task IDs and create commands while preserving seller/date filters', () => {
  const params = new URLSearchParams('taskSystem=existing&task=task-1&template=template-1&new=1&sellerId=seller-1&startDate=2026-11-01&endDate=2026-11-30');
  const next = changeTaskSystem(params, 'versioned');
  assert.equal(next.get('taskSystem'), 'versioned');
  for (const key of ['task', 'template', 'new']) assert.equal(next.has(key), false);
  assert.equal(next.get('sellerId'), 'seller-1');
  assert.equal(next.get('startDate'), '2026-11-01');
  assert.equal(next.get('endDate'), '2026-11-30');
  assert.equal(params.get('task'), 'task-1');
});

test('unknown selectors cannot bypass compatibility routing', () => {
  const params = new URLSearchParams('taskSystem=unknown&task=old-task');
  assert.equal(readTaskSystem(params), null);
  assert.equal(initialTaskSystem(params, { enabled: true }), 'existing');
  assert.throws(() => changeTaskSystem(params, 'unknown'));
});

test('existing report and review links preserve record identity and choose compatible handlers', () => {
  for (const section of ['operations', 'reviews']) {
    const url = new URL(existingTaskLocation(section, 'task/id & identity'), 'https://example.test');
    assert.equal(url.pathname, `/tasks/${section}`);
    assert.equal(url.searchParams.get('task'), 'task/id & identity');
    assert.equal(initialTaskSystem(url.searchParams, { enabled: true }), 'existing');
    const listing = new URL(existingTaskLocation(section), 'https://example.test');
    assert.equal(listing.searchParams.has('task'), false);
    assert.equal(listing.searchParams.get('taskSystem'), 'existing');
  }
});
