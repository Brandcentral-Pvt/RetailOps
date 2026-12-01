import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskLanding, taskRedirect, visibleTaskSections } from '../taskNavigation.js';

const granted = (...permissions) => value => permissions.includes(value);
test('employee navigation has one execution entry and no template or review entry', () => {
  const can = granted('tasks_view', 'tasks_execute');
  assert.equal(taskLanding(can), '/tasks/my-day');
  assert.deepEqual(visibleTaskSections(can).map(item => item.path), ['/tasks/my-day', '/tasks/operations', '/tasks/reports']);
});
test('manager and reviewer landing respect their different responsibilities', () => {
  assert.equal(taskLanding(granted('tasks_view', 'tasks_manage')), '/tasks/operations');
  assert.equal(taskLanding(granted('tasks_view', 'tasks_approve')), '/tasks/reviews');
  const paths = visibleTaskSections(granted('tasks_view', 'tasks_manage', 'tasks_approve')).map(item => item.path);
  assert.equal(paths.length, 5); assert.equal(new Set(paths).size, 5);
  assert.deepEqual(visibleTaskSections(granted('tasks_manage')).map(item => item.path), ['/tasks/templates']);
  assert.equal(taskLanding(granted('tasks_manage')), '/tasks/templates');
});
test('historical redirects preserve task identity, seller filters, anchors, and explicit selection', () => {
  assert.equal(taskRedirect('/tasks/my-day', '?task=t1&sellerId=s1', '#proof', { taskSystem: 'versioned' }), '/tasks/my-day?task=t1&sellerId=s1&taskSystem=versioned#proof');
  assert.equal(taskRedirect('/tasks/reports', '?report=analytics&taskSystem=existing', '', { report: 'overview' }), '/tasks/reports?report=analytics&taskSystem=existing');
});
