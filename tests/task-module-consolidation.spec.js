import { test, expect } from '@playwright/test';

// Real App navigation and employee/report screens with synthetic responses.
// Production credentials, databases, and provider requests are never involved.
const manager = { Id: 'manager', _id: 'manager', firstName: 'Task', lastName: 'Manager', email: 'manager@example.test', role: { name: 'operations_manager' }, permissions: ['tasks_view', 'tasks_manage', 'tasks_execute', 'tasks_approve', 'dashboard_view'] };
const employee = { ...manager, Id: 'employee', _id: 'employee', role: { name: 'employee' }, permissions: ['tasks_view', 'tasks_execute'] };
const progress = { required: 1, completed: 1, skipped: 0, waiting: 0, percent: 100, readyForSubmission: true };
const task = { id: 'assigned-task', title: 'Assigned template fixture', description: 'A synthetic employee task', status: 'SUBMITTED', revision: 4 };
const detail = { task, executionEnabled: true, portfolioCount: 1, submission: { id: 'receipt-1' }, evidence: [], plan: {
  viewKey: 'STANDARD_V1', definitionVersion: 1, progress, phases: [{ key: 'check', title: 'Check', ready: true, activities: [{ activityId: 'activity-1', title: 'Confirm the check', instructions: 'Inspect the result', visibility: 'VISIBLE', completed: true, requiresReopen: false, evidenceCount: 0, output: { done: true }, fields: [{ key: 'done', type: 'boolean', label: 'Confirmed', required: true }] }] }],
} };

async function setup(page, options = {}) {
  const actor = options.actor || manager;
  const state = { enabled: options.enabled ?? false, reportError: options.reportError ?? false, detail: options.detail || detail };
  const calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(user => {
    localStorage.setItem('authToken', 'synthetic-test-token');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete', 'true');
    sessionStorage.setItem('landing.myday', '1');
  }, actor);
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()), path = url.pathname;
    calls.push({ path, query: Object.fromEntries(url.searchParams), method: route.request().method() });
    const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return send({ success: true, data: actor });
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if (path === '/api/pems/r14/operations/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{enabled:false,legacyMode:'COMPATIBLE'}})});
    if (path === '/api/pems/core/templates/legacy') return send({ success: true, data: {
      id: 'legacy', isCanonical: false, canonicalProfileKey: null, latestCanonicalVersionId: null,
      isReplacement: false, latestVersionId: null, selectedVersionId: null,
    } });
    if (/\/replacement\/(employee|oversight|studio)\/status$/.test(path)) return send({ success: true, data: { enabled: state.enabled, executionEnabled: state.enabled } });
    if (path === '/api/pems/replacement/employee/tasks') return send({ success: true, data: { tasks: [{ ...task, portfolioCount: 1 }], pagination: { page: 1, limit: 25, total: 1 } } });
    if (path === '/api/pems/replacement/employee/tasks/assigned-task') return send({ success: true, data: state.detail });
    if (path === '/api/pems/my-day') return send({ success: true, data: { actionable: [], reviews: [], waiting: [], doneToday: [] } });
    if (path === '/api/pems/dashboard/summary') return send({ success: true, data: { kpi: {}, pipeline: {}, statusDistribution: {}, departments: [], topPerformers: { topSellers: [], topManagers: [] }, workload: [], risk: {} } });
    if (/\/dashboard\/(department|seller|brand-manager|reviewer)-performance$/.test(path)) {
      if (state.reportError) return send({ success: false, error: 'Synthetic report unavailable' }, 503);
      return send({ success: true, data: path.includes('department-performance') ? [{ Department: 'Operations', totalTasks: 4, completedTasks: 2, activeTasks: 2, slaBreached: 0, avgAchievementPct: 75, avgProgress: 50 }] : [] });
    }
    if (path === '/api/pems/templates/legacy/detail') return send({ success: true, data: { Id: 'legacy', Name: 'Existing template fixture', TaskCode: 'TPL-OLD', isReplacement: false, Category: 'GENERAL', Frequency: 'ONE_TIME', Priority: 'MEDIUM', Activities: [], SubTaskDefinitions: [], Tags: [], analytics: {}, assignmentRules: {} } });
    if (path === '/api/pems/instances') return send({ success: true, instances: [], pagination: { page: 1, limit: 25, total: 0 } });
    if (path === '/api/pems/templates') return send({ success: true, templates: [], pagination: { page: 1, limit: 25, total: 0 } });
    return send({ success: true, data: [], total: 0 });
  });
  return { state, calls, errors };
}

test('manager navigation exposes five task destinations without the duplicate workspace or report entries', async ({ page }, testInfo) => {
  const { errors } = await setup(page);
  await page.goto('/tasks/my-day');
  const navigation = page.getByRole('navigation', { name: 'Tasks sections' });
  await expect(navigation.getByRole('link')).toHaveCount(5);
  for (const label of ['My Day', 'Task Templates', 'Operations Center', 'Review Queue', 'Task Reports']) await expect(navigation.getByRole('link', { name: label, exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Tasks Workspace', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Task Performance', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('tasks-navigation-desktop.png'), fullPage: true });
  expect(errors).toEqual([]);
});

test('employee navigation and direct review URL respect reviewer permission', async ({ page }) => {
  await setup(page, { actor: employee });
  await page.goto('/tasks/my-day');
  const navigation = page.getByRole('navigation', { name: 'Tasks sections' });
  await expect(navigation.getByRole('link')).toHaveCount(3);
  await expect(navigation.getByRole('link', { name: 'Review Queue', exact: true })).toHaveCount(0);
  await page.goto('/tasks/reviews');
  await expect(page).toHaveURL(/\/unauthorized$/);
});

test('template management retains its existing independent permission', async ({ page }) => {
  await setup(page, { actor: { ...manager, permissions: ['tasks_manage'] } });
  await page.goto('/tasks');
  await expect(page).toHaveURL(/\/tasks\/templates/);
  const navigation = page.getByRole('navigation', { name: 'Tasks sections' });
  await expect(navigation.getByRole('link')).toHaveCount(1);
  await expect(navigation.getByRole('link', { name: 'Task Templates', exact: true })).toBeVisible();
  await page.goto('/tasks/operations');
  await expect(page).toHaveURL(/\/unauthorized$/);
});

test('switching from a teammate daily plan opens the current employee workflows', async ({ page }) => {
  const { calls } = await setup(page, { enabled: true });
  await page.goto('/tasks/my-day?userId=teammate&taskSystem=existing');
  await expect(page.getByRole('button', { name: 'Browse all tasks', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Template workflows', exact: true }).click();
  await expect(page.getByRole('button', { name: /Assigned template fixture/ })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('userId')).toBe(false);
  expect(calls.some(call => call.path === '/api/pems/my-day' && call.query.userId === 'teammate')).toBe(true);
});

test('old workspace bookmark preserves identity and never sends an unavailable versioned task to legacy execution', async ({ page }) => {
  const { calls } = await setup(page, { actor: employee, enabled: false });
  await page.goto('/tasks/workspace?task=assigned-task&sellerId=seller-1#evidence');
  await expect(page.getByText('Template workflows are not available in this environment', { exact: true })).toBeVisible();
  const url = new URL(page.url());
  expect(url.pathname).toBe('/tasks/my-day'); expect(url.searchParams.get('task')).toBe('assigned-task');
  expect(url.searchParams.get('sellerId')).toBe('seller-1'); expect(url.hash).toBe('#evidence');
  expect(calls.some(call => call.path === '/api/pems/my-day' || call.path.startsWith('/api/pems/instances'))).toBe(false);
});

test('My Day opens the assigned pinned workflow from its canonical deep link', async ({ page }) => {
  const { calls, errors } = await setup(page, { actor: employee, enabled: true });
  await page.goto('/tasks/my-day?taskSystem=versioned&task=assigned-task');
  const drawer = page.getByRole('dialog', { name: 'Assigned task workspace', exact: true });
  await expect(drawer).toContainText('Assigned template fixture');
  await expect(drawer).toContainText('receipt-1');
  await expect(drawer).toContainText('Template v1');
  expect(calls.some(call => call.path === '/api/pems/my-day' || call.path.startsWith('/api/pems/instances'))).toBe(false);
  expect(errors).toEqual([]);
});

test('browser Back keeps local activity edits when discard is declined', async ({ page }) => {
  const editable = structuredClone(detail);
  editable.task.status = 'IN_PROGRESS'; editable.submission = null;
  editable.plan.phases[0].activities[0] = { ...editable.plan.phases[0].activities[0], completed: false, output: { note: 'Saved value' }, fields: [{ key: 'note', type: 'text', label: 'Findings', required: true }] };
  const { calls } = await setup(page, { actor: employee, enabled: true, detail: editable });
  await page.goto('/tasks/my-day?taskSystem=versioned');
  await page.getByRole('button', { name: /Assigned template fixture/ }).click();
  const input = page.getByRole('dialog', { name: 'Assigned task workspace', exact: true }).getByRole('textbox');
  await expect(input).toHaveValue('Saved value');
  await input.fill('Unsaved findings');
  const detailReads = calls.filter(call => call.path.endsWith('/employee/tasks/assigned-task')).length;
  page.once('dialog', dialog => dialog.dismiss());
  await page.goBack();
  await expect(page).toHaveURL(/task=assigned-task/);
  await expect(input).toHaveValue('Unsaved findings');
  expect(calls.filter(call => call.path.endsWith('/employee/tasks/assigned-task')).length).toBe(detailReads);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Assigned task workspace', exact: true })).toBeHidden();
  expect(new URL(page.url()).searchParams.has('task')).toBe(false);
});

test('browser Back across workflow generations retains the workspace when discard is declined', async ({ page }) => {
  const editable = structuredClone(detail);
  editable.task.status = 'IN_PROGRESS'; editable.submission = null;
  editable.plan.phases[0].activities[0] = { ...editable.plan.phases[0].activities[0], completed: false, output: { note: 'Saved value' }, fields: [{ key: 'note', type: 'text', label: 'Findings', required: true }] };
  const { calls } = await setup(page, { actor: employee, enabled: true, detail: editable });
  await page.goto('/tasks/my-day?taskSystem=existing&from=team');
  await expect(page.getByRole('button', { name: 'Browse all tasks', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Template workflows', exact: true }).click();
  await page.getByRole('button', { name: /Assigned template fixture/ }).click();
  const input = page.getByRole('dialog', { name: 'Assigned task workspace', exact: true }).getByRole('textbox');
  await expect(input).toHaveValue('Saved value');
  await input.fill('Unsaved findings');
  const detailReads = calls.filter(call => call.path.endsWith('/employee/tasks/assigned-task')).length;
  const existingReads = calls.filter(call => call.path === '/api/pems/my-day').length;
  let prompts = 0;
  const dismiss = dialog => { prompts += 1; return dialog.dismiss(); };

  // First return to the workflow list, then cross the parent generation boundary.
  page.once('dialog', dismiss);
  await page.goBack();
  await expect(page).toHaveURL(/task=assigned-task/);
  await expect.poll(() => prompts).toBe(1);
  page.once('dialog', dismiss);
  await page.goBack();
  await expect.poll(() => prompts).toBe(2);
  await expect(page).toHaveURL(/taskSystem=versioned/);
  const restored = new URL(page.url());
  expect(restored.searchParams.get('task')).toBe('assigned-task');
  expect(restored.searchParams.get('from')).toBe('team');
  await expect(input).toHaveValue('Unsaved findings');
  expect(calls.filter(call => call.path.endsWith('/employee/tasks/assigned-task')).length).toBe(detailReads);
  expect(calls.filter(call => call.path === '/api/pems/my-day').length).toBe(existingReads);

  page.once('dialog', dialog => { prompts += 1; return dialog.accept(); });
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Assigned task workspace', exact: true })).toBeHidden();
  expect(prompts).toBe(3);
  await page.getByRole('button', { name: 'Existing tasks', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Browse all tasks', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('taskSystem')).toBe('existing');
});

test('browser Back cannot replace a task or workflow generation while its command is in flight', async ({ page }) => {
  const assigned = structuredClone(detail);
  assigned.task.status = 'ASSIGNED'; assigned.submission = null;
  const { state } = await setup(page, { actor: employee, enabled: true, detail: assigned });
  let releaseCommand;
  const commandWaiting = new Promise(resolve => { releaseCommand = resolve; });
  let commandStarted;
  const started = new Promise(resolve => { commandStarted = resolve; });
  await page.route('**/api/pems/replacement/employee/tasks/assigned-task/commands', async route => {
    commandStarted(); await commandWaiting;
    state.detail = { ...assigned, task: { ...assigned.task, status: 'ACCEPTED', revision: 5 } };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: { reopened: [] } }) });
  });
  await page.goto('/tasks/my-day?taskSystem=existing');
  await expect(page.getByRole('button', { name: 'Browse all tasks', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Template workflows', exact: true }).click();
  await page.getByRole('button', { name: /Assigned template fixture/ }).click();
  await page.getByRole('button', { name: 'Accept task', exact: true }).click();
  await started;
  try {
    await page.goBack();
    await expect(page).toHaveURL(/task=assigned-task/);
    await page.goBack();
    await expect(page).toHaveURL(/taskSystem=versioned/);
    await expect(page).toHaveURL(/task=assigned-task/);
    await expect(page.getByRole('dialog', { name: 'Assigned task workspace', exact: true })).toContainText('Assigned template fixture');
  } finally { releaseCommand(); }
  await expect(page.getByRole('button', { name: 'Start work', exact: true })).toBeVisible();
});

test('old analytics route reaches the consolidated report and its four real data methods', async ({ page }) => {
  const { calls, errors } = await setup(page);
  await page.goto('/tasks/analytics?from=seller');
  await expect(page.getByRole('tab', { name: 'Detailed analytics', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('cell', { name: 'Operations', exact: true })).toBeVisible();
  const url = new URL(page.url()); expect(url.pathname).toBe('/tasks/reports'); expect(url.searchParams.get('from')).toBe('seller');
  for (const kind of ['department', 'seller', 'brand-manager', 'reviewer']) expect(calls.some(call => call.path === `/api/pems/dashboard/${kind}-performance`)).toBe(true);
  expect(errors).toEqual([]);
});

test('analytics failure shows an error and retry instead of fabricated empty results', async ({ page }) => {
  const { state } = await setup(page, { reportError: true });
  await page.goto('/tasks/reports?taskSystem=existing&report=analytics');
  await expect(page.getByText('Task analytics could not be loaded', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Operations', exact: true })).toHaveCount(0);
  state.reportError = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Operations', exact: true })).toBeVisible();
});

test('historical template detail redirect retains the original record, query, and anchor', async ({ page }) => {
  const { calls } = await setup(page);
  await page.goto('/pems/templates/legacy?from=seller#history');
  await expect(page.getByText('Existing template fixture', { exact: true }).first()).toBeVisible();
  const url = new URL(page.url()); expect(url.pathname).toBe('/tasks/templates/legacy');
  expect(url.searchParams.get('from')).toBe('seller'); expect(url.hash).toBe('#history');
  expect(calls.some(call => call.path === '/api/pems/core/templates/legacy')).toBe(true);
});

test('My Day navigation and assigned work fit a mobile viewport in the real shell', async ({ page }, testInfo) => {
  const { errors } = await setup(page, { actor: employee, enabled: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tasks/my-day?taskSystem=versioned');
  await expect(page.getByRole('button', { name: /Assigned template fixture/ })).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'Tasks sections' });
  await expect(navigation).toBeVisible();
  await expect(page.locator('.ant-spin-blur')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('tasks-my-day-mobile.png'), fullPage: true });
  expect(errors).toEqual([]);
});
