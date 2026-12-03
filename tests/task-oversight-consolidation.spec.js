import { test, expect } from '@playwright/test';

// These requests exercise the real authenticated app/router with disposable
// responses. They never connect to a production database or provider.
const user = {
  Id: 'reviewer-fixture', firstName: 'Review', lastName: 'Manager', email: 'reviewer@example.test',
  role: { name: 'operational_manager' },
  permissions: ['tasks_view', 'tasks_manage', 'tasks_approve', 'tasks_execute', 'dashboard_view'],
};
const task = {
  id: 'versioned-task', title: 'Buy Box fixture work', description: 'Fixture task for scoped inspection',
  status: 'SUBMITTED', revision: 7, versionId: 'version-1', viewKey: 'BUY_BOX_V1',
  assignedTo: 'employee-fixture', assigneeName: 'Assigned Employee', reviewerId: user.Id, reviewerName: 'Review Manager',
  portfolioCount: 1, itemCount: 1, dueDate: '2026-12-05T10:00:00.000Z',
  createdAt: '2026-12-01T09:00:00.000Z', submittedAt: '2026-12-01T11:00:00.000Z',
  submissionId: 'submission-1', submissionRevision: 7, reviewReadiness: 'DECISIONS_DISABLED',
};
const summary = { total: 1, draft: 0, assigned: 0, accepted: 0, inProgress: 0, submitted: 1, underReview: 0, approved: 0, rework: 0, rejected: 0, cancelled: 0, overdue: 0 };
const progress = { required: 1, completed: 1, skipped: 0, waiting: 0, percent: 100 };
const legacyTask = { Id: 'legacy-task', InstanceCode: 'LEG-001', Title: 'Existing report task', Status: 'SUBMITTED', Priority: 'MEDIUM', Source: 'TEMPLATE', AssignedTo: 'employee-fixture', AssigneeName: 'Assigned Employee', ReviewerId: user.Id, DueDate: task.dueDate, SubmittedAt: task.submittedAt, ProgressPct: 100 };
const detail = {
  task,
  plan: { definitionVersion: 1, viewKey: 'BUY_BOX_V1', progress, phases: [{ key: 'action', title: 'Corrective action', activities: [{ activityId: 'activity-1', key: 'record', title: 'Record action', instructions: 'Record the action taken', visibility: 'VISIBLE', completed: true, output: { note: 'UNSEALED CURRENT VALUE' }, fields: [{ key: 'note', label: 'Action note', type: 'string' }] }] }] },
  portfolios: [{ sellerId: 'seller-1', name: 'Fixture Seller', marketplace: 'amazon.in', isActive: true }],
  submission: { id: 'submission-1', versionId: 'version-1', revision: 7, submittedBy: 'employee-fixture', submittedAt: task.submittedAt, snapshotHash: 'a'.repeat(64), snapshot: { versionId: 'version-1', revision: 7, progress, activities: [{ id: 'activity-1', key: 'record', completed: true, visibility: 'VISIBLE', revision: 1, output: { note: 'SEALED ACTION NOTE' }, evidence: [{ id: 'evidence-1', activityId: 'activity-1', hash: 'b'.repeat(64) }] }], buyBox: { asOf: '2026-12-01T10:59:00.000Z', summary: { totalEligible: 1, won: 0, lost: 1, unknown: 0, noFeaturedOffer: 0, actionsRecorded: 1 } } } },
  evidence: [{ id: 'evidence-1', activityId: 'activity-1', name: 'sealed-evidence.pdf', size: 512, mime: 'application/pdf', currentEpoch: true }],
  decisionsEnabled: false, verificationEnabled: false,
};

async function setup(page, options = {}) {
  const state = { enabled: true, revoked: false, statusError: false, ...options };
  const requests = [], pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(current => {
    localStorage.setItem('authToken', 'fixture-token');
    localStorage.setItem('user', JSON.stringify(current));
    localStorage.setItem('retailops_onboarding_complete', 'true');
  }, user);
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    requests.push({ path, query: Object.fromEntries(url.searchParams), method: route.request().method() });
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json({ success: true, data: user });
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if (path === '/api/pems/r14/operations/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{enabled:false,legacyMode:'COMPATIBLE'}})});
    if (path === '/api/pems/replacement/oversight/status') return state.statusError
      ? json({ success: false, error: 'Status temporarily unavailable' }, 503)
      : json({ success: true, data: { enabled: state.enabled, decisionsEnabled: false, verificationEnabled: false } });
    if (path.startsWith('/api/pems/replacement/oversight/tasks')) {
      if (state.revoked) return json({ success: false, error: 'Access revoked', code: 'TASK_OVERSIGHT_FORBIDDEN' }, 403);
      if (path.endsWith('/evidence/evidence-1')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: '%PDF-1.4 fixture evidence' });
      if (path.endsWith('/submission-items')) return json({ success: true, data: { items: [{ id: 'item-1', sellerId: 'seller-1', sellerName: 'Fixture Seller', asinCode: 'B000000001', brand: 'Fixture brand', outcome: 'LOST', reason: 'INVENTORY', disposition: 'WAITING_SELLER', note: 'SEALED ASIN ACTION', winnerMerchantId: 'COMPETITOR', observationId: 'observation-1', observedAt: '2026-12-01T10:55:00.000Z', receivedAt: '2026-12-01T10:56:00.000Z' }], pagination: { page: 1, limit: 25, total: 1 }, submissionId: 'submission-1', asOf: '2026-12-01T10:59:00.000Z' } });
      if (path.endsWith('/tasks/versioned-task')) return json({ success: true, data: detail });
      return json({ success: true, data: { tasks: [task], summary, pagination: { page: 1, limit: 25, total: 1 }, decisionsEnabled: false, verificationEnabled: false } });
    }
    if (path === '/api/pems/instances') return json({ success: true, instances: [], pagination: { page: 1, limit: 25, total: 0, totalPages: 1 } });
    if (path === '/api/pems/dashboard/live-tasks') return json({ success: true, data: [legacyTask] });
    if (path === '/api/pems/my-day') return json({ success: true, data: { actionable: [], reviews: [legacyTask], waiting: [], doneToday: [] } });
    if (path === '/api/pems/replacement/employee/status') return json({ success: true, data: { enabled: state.enabled, executionEnabled: state.enabled } });
    if (path === '/api/pems/instances/legacy-task') return json({ success: true, data: { ...legacyTask, subTasks: [], activities: [], auditLogs: [], comments: [], evidence: [] } });
    if (path === '/api/pems/instances/legacy-task/view') return json({ success: true, data: { ...legacyTask, viewDefinition: null } });
    if (path === '/api/pems/templates') return json({ success: true, templates: [], pagination: { total: 0 } });
    if (path.endsWith('/dashboard/summary')) return json({ success: true, data: { kpi: {}, risk: {}, byStatus: {} } });
    if (path.endsWith('/reviews/stats')) return json({ success: true, data: {} });
    if (path.endsWith('/automation/stats')) return json({ success: true, data: { total: 0, open: 0, overdue: 0, byRuleset: [] } });
    return json({ success: true, data: [], total: 0, count: 0 });
  });
  return { state, requests, pageErrors };
}

test('disabled workflows keep one existing operations page', async ({ page }) => {
  const { requests, pageErrors } = await setup(page, { enabled: false });
  await page.goto('/tasks/operations');
  await expect(page.locator('.tasks-header__title')).toHaveText('Operations Center');
  await expect(page.getByRole('button', { name: /New Task/ }).last()).toBeVisible();
  await expect.poll(() => requests.filter(request => request.path === '/api/pems/instances').length).toBeGreaterThan(0);
  await expect.poll(() => requests.some(request => request.path === '/api/pems/templates' && request.query.generation === 'legacy')).toBe(true);
  expect(requests.some(request => request.path === '/api/pems/replacement/oversight/tasks')).toBe(false);
  expect(pageErrors).toEqual([]);
});

test('disabled versioned deep links never call existing task APIs', async ({ page }) => {
  const { requests, pageErrors } = await setup(page, { enabled: false });
  await page.goto('/tasks/operations?taskSystem=versioned&task=versioned-task');
  await expect(page.getByText('Template workflows are not available in this environment', { exact: true })).toBeVisible();
  expect(requests.some(request => request.path.startsWith('/api/pems/instances'))).toBe(false);
  await expect(page).toHaveURL(/taskSystem=versioned.*task=versioned-task/);
  expect(pageErrors).toEqual([]);
});

test('review inspection displays sealed outputs and privately downloads sealed evidence without decision controls', async ({ page }) => {
  const { requests, pageErrors } = await setup(page);
  await page.goto('/tasks/reviews?taskSystem=versioned');
  await page.getByRole('button', { name: 'Buy Box fixture work', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Submission details', exact: true });
  await expect(drawer).toContainText('SEALED ACTION NOTE');
  await expect(drawer).not.toContainText('UNSEALED CURRENT VALUE');
  await expect(drawer).toContainText('B000000001');
  await expect(drawer).toContainText('SEALED ASIN ACTION');
  await expect(drawer.getByRole('button', { name: /Approve|Reject|Send back/ })).toHaveCount(0);
  await expect(drawer).toContainText('not enabled');
  const downloaded = page.waitForEvent('download');
  await drawer.getByRole('button', { name: /sealed-evidence\.pdf$/ }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('sealed-evidence.pdf');
  expect(requests.find(request => request.path.endsWith('/evidence/evidence-1'))?.query.mode).toBe('reviews');
  expect(requests.some(request => request.method !== 'GET' && request.path.includes('/pems/'))).toBe(false);
  expect(pageErrors).toEqual([]);
});

test('revoked review access clears previously displayed task and summary data', async ({ page }) => {
  const { state, pageErrors } = await setup(page);
  await page.goto('/tasks/reviews?taskSystem=versioned&task=versioned-task');
  const drawer = page.getByRole('dialog', { name: 'Submission details', exact: true });
  await expect(drawer).toContainText('SEALED ACTION NOTE');
  state.revoked = true;
  await drawer.getByRole('button', { name: /\bRefresh$/ }).click();
  await expect(drawer).toContainText('Access revoked');
  await expect(page.getByText('SEALED ACTION NOTE', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Buy Box fixture work', exact: true })).toHaveCount(0);
  await expect(page.getByText('Not loaded', { exact: true })).toHaveCount(4);
  expect(pageErrors).toEqual([]);
});

test('submitted item access loss invalidates an earlier pending list response', async ({ page }) => {
  const { pageErrors } = await setup(page);
  let releaseList;
  const listGate = new Promise(resolve => { releaseList = resolve; });
  await page.route(url => url.pathname === '/api/pems/replacement/oversight/tasks', async route => {
    await listGate;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: { tasks: [task], summary, pagination: { page: 1, limit: 25, total: 1 } } }) });
  });
  await page.route(url => url.pathname.endsWith('/submission-items'), route => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'Submitted item access revoked' }) }));
  await page.goto('/tasks/reviews?taskSystem=versioned&task=versioned-task');
  try {
    await expect(page.getByRole('dialog', { name: 'Submission details', exact: true })).toContainText('Submitted item access revoked');
    const delivered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/pems/replacement/oversight/tasks');
    releaseList();
    await (await delivered).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('button', { name: 'Buy Box fixture work', exact: true })).toHaveCount(0);
    await expect(page.getByText('Not loaded', { exact: true })).toHaveCount(4);
    await expect(page.getByText('SEALED ACTION NOTE', { exact: true })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally { releaseList(); }
});

test('seller source filters survive switching and back navigation closes only the task drawer', async ({ page }) => {
  const { requests, pageErrors } = await setup(page);
  await page.goto('/tasks/operations?sellerId=seller-1');
  await expect(page.locator('.tasks-header__title')).toBeVisible();
  await page.getByRole('button', { name: 'Template workflows', exact: true }).click();
  await expect(page.getByText('Includes seller seller-1', { exact: true })).toBeVisible();
  await expect.poll(() => requests.some(request => request.path === '/api/pems/replacement/oversight/tasks' && request.query.sellerId === 'seller-1')).toBe(true);
  await page.getByRole('button', { name: 'Buy Box fixture work', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/sellerId=seller-1.*taskSystem=versioned/);
  expect(pageErrors).toEqual([]);
});

test('availability failures are explicit and retry reopens the requested workflow', async ({ page }) => {
  const { state, requests, pageErrors } = await setup(page, { statusError: true });
  await page.goto('/tasks/operations?taskSystem=versioned');
  await expect(page.getByText('Template workflow availability could not be verified', { exact: true })).toBeVisible();
  expect(requests.some(request => request.path.startsWith('/api/pems/instances'))).toBe(false);
  state.statusError = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Buy Box fixture work', exact: true })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('existing report task links preserve identity when template workflows are enabled', async ({ page }) => {
  const { requests, pageErrors } = await setup(page);
  await page.goto('/tasks/reports?taskSystem=existing');
  await page.getByRole('button', { name: 'View task LEG-001', exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/operations\?taskSystem=existing&task=legacy-task$/);
  await expect.poll(() => requests.some(request => request.path === '/api/pems/instances/legacy-task')).toBe(true);
  expect(requests.some(request => request.path.startsWith('/api/pems/replacement/oversight/tasks'))).toBe(false);
  expect(pageErrors).toEqual([]);
});

test('My Day review cards keep existing review identity with keyboard navigation', async ({ page }) => {
  const { requests, pageErrors } = await setup(page);
  await page.goto('/tasks/my-day?taskSystem=existing');
  const review = page.getByRole('button', { name: 'Review Existing report task', exact: true });
  await review.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/tasks\/reviews\?taskSystem=existing&task=legacy-task$/);
  await expect.poll(() => requests.some(request => request.path === '/api/pems/instances/legacy-task')).toBe(true);
  expect(requests.some(request => request.path.startsWith('/api/pems/replacement/oversight/tasks'))).toBe(false);
  expect(pageErrors).toEqual([]);
});
