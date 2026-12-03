import { test, expect } from '@playwright/test';

// Real application routes with disposable HTTP fixtures. No production users,
// database records, provider calls or marketplace outcomes are involved.
const reviewer = {
  Id: 'reviewer-fixture', firstName: 'Review', lastName: 'Manager', email: 'reviewer@example.test',
  role: { name: 'operational_manager' }, permissions: ['tasks_view', 'tasks_manage', 'tasks_approve', 'tasks_execute', 'dashboard_view'],
};
const progress = { required: 1, completed: 1, skipped: 0, waiting: 0, percent: 100 };
const createdAt = '2026-12-02T09:00:00.000Z';
const taskSeed = {
  id: 'review-task', title: 'Daily Buy Box monitoring', description: 'Review recorded actions for the assigned seller portfolio.',
  status: 'SUBMITTED', revision: 7, versionId: 'version-1', viewKey: 'BUY_BOX_V1', assignedTo: 'employee-fixture',
  assigneeName: 'Assigned Employee', reviewerId: reviewer.Id, reviewerName: 'Review Manager', portfolioCount: 1, itemCount: 2,
  dueDate: '2026-12-05T10:00:00.000Z', createdAt, submittedAt: createdAt, submissionId: 'submission-1', submissionRevision: 7,
};
const itemSeed = [
  { id: 'item-lost', sellerId: 'seller-1', sellerName: 'Fixture Seller', asinCode: 'B000000001', brand: 'Daily Essentials', outcome: 'LOST', reason: 'INVENTORY', disposition: 'WAITING_SELLER', note: 'SEALED ASIN ACTION', winnerMerchantId: 'COMPETITOR', observationId: 'observation-1', observedAt: createdAt, receivedAt: createdAt },
  { id: 'item-won', sellerId: 'seller-1', sellerName: 'Fixture Seller', asinCode: 'B000000002', brand: 'Daily Essentials', outcome: 'WON', reason: null, disposition: null, note: null, winnerMerchantId: 'INTENDED_MERCHANT', observationId: 'observation-2', observedAt: createdAt, receivedAt: createdAt },
];
const pendingStatuses = ['SUBMITTED', 'UNDER_REVIEW'];
const commandKeys = ['requestId', 'expectedRevision', 'submissionId', 'submissionRevision', 'decision'];

async function setup(page, options = {}) {
  const state = {
    task: { ...taskSeed }, items: itemSeed.map(item => ({ ...item })), history: [], events: [], receipts: new Map(), commands: [], requests: [], errors: [],
    revoked: false, denyDecision: false, loseFirstResponse: false, lostResponse: false, ...options,
  };
  if (options.accepted) state.items[0].reviewDecision = 'ACCEPT_ITEM';
  const review = () => {
    const exceptions = state.items.filter(item => !['WON', 'EXCLUDED'].includes(item.outcome));
    const accepted = exceptions.filter(item => item.reviewDecision === 'ACCEPT_ITEM').length;
    const returned = exceptions.filter(item => item.reviewDecision === 'RETURN_ITEM').length;
    const canDecide = pendingStatuses.includes(state.task.status);
    return { enabled: true, canDecide, canApprove: canDecide && accepted === exceptions.length,
      blockingItemCount: exceptions.length - accepted, itemSummary: { total: exceptions.length, accepted, returned, pending: exceptions.length - accepted - returned },
      history: state.history.slice(0, 50), historyPagination: { page: 1, limit: 50, total: state.history.length } };
  };
  const detail = () => ({
    task: { ...state.task },
    plan: { definitionVersion: 1, viewKey: 'BUY_BOX_V1', progress, phases: [{ key: 'action', title: 'Corrective action', activities: [{ activityId: 'activity-1', key: 'record', title: 'Record action', instructions: 'Record the action taken', visibility: 'VISIBLE', completed: true, output: { note: 'UNSEALED CURRENT VALUE' }, fields: [{ key: 'note', label: 'Action note', type: 'string' }] }] }] },
    portfolios: [{ sellerId: 'seller-1', name: 'Fixture Seller', marketplace: 'amazon.in', isActive: true }],
    submission: { id: 'submission-1', versionId: 'version-1', revision: 7, submittedBy: 'employee-fixture', submittedAt: createdAt,
      snapshot: { versionId: 'version-1', revision: 7, progress, activities: [{ id: 'activity-1', key: 'record', completed: true, visibility: 'VISIBLE', revision: 1, output: { note: 'SEALED ACTIVITY NOTE' }, evidence: [{ id: 'evidence-1', activityId: 'activity-1', hash: 'a'.repeat(64) }] }], buyBox: { asOf: createdAt, summary: { totalEligible: 2, won: 1, lost: 1, unknown: 0, noFeaturedOffer: 0, actionsRecorded: 1 } } } },
    evidence: [{ id: 'evidence-1', activityId: 'activity-1', name: 'sealed-evidence.pdf', size: 512, mime: 'application/pdf', currentEpoch: true }],
    decisionsEnabled: true, verificationEnabled: false, review: review(),
  });
  const commit = command => {
    const revision = state.task.revision + 1;
    state.task.revision = revision;
    if (command.decision === 'BEGIN_REVIEW' || command.itemId) state.task.status = 'UNDER_REVIEW';
    else state.task.status = { APPROVE: 'APPROVED', REWORK: 'REWORK', REJECT: 'REJECTED' }[command.decision];
    if (command.itemId) Object.assign(state.items.find(item => item.id === command.itemId), { reviewDecision: command.decision, reviewFeedback: command.feedback || '', reviewId: `review-${revision}` });
    state.history.unshift({ id: `review-${revision}`, submissionId: 'submission-1', submissionRevision: 7, taskRevision: revision,
      itemId: command.itemId || null, decision: command.decision, feedback: command.feedback || '', reviewerId: reviewer.Id, reviewerName: 'Review Manager', createdAt });
    state.events.push({ id: String(revision), taskId: state.task.id, revision, eventType: 'TASK_REVIEW_DECIDED' });
    const receipt = { taskId: state.task.id, status: state.task.status, revision, submissionId: 'submission-1', submissionRevision: 7, decision: command.decision, reviewId: `review-${revision}` };
    state.receipts.set(command.requestId, receipt);
    return receipt;
  };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.addInitScript(user => {
    localStorage.setItem('authToken', 'fixture-token'); localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete', 'true');
  }, reviewer);
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    state.requests.push({ path, query: Object.fromEntries(url.searchParams), method: request.method() });
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json({ success: true, data: reviewer });
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if (path === '/api/pems/r14/operations/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{enabled:false,legacyMode:'COMPATIBLE'}})});
    if (path === '/api/pems/replacement/oversight/status') return json({ success: true, data: { enabled: true, decisionsEnabled: true, verificationEnabled: false } });
    if (path.startsWith('/api/pems/replacement/oversight/')) {
      if (state.revoked) return json({ success: false, error: 'Current review access was revoked', code: 'TASK_REVIEW_FORBIDDEN' }, 403);
      if (path.endsWith('/events')) {
        const cursor = Number(url.searchParams.get('cursor') || 0);
        const events = state.events.filter(event => Number(event.id) > cursor);
        return json({ success: true, data: { events, cursor: String(state.task.revision), hasMore: false, reconcile: false } });
      }
      if (path.endsWith('/decisions')) {
        const command = request.postDataJSON(); state.commands.push(command);
        if (state.denyDecision) return json({ success: false, error: 'Review permission was revoked before commit', code: 'TASK_REVIEW_FORBIDDEN' }, 403);
        const saved = state.receipts.get(command.requestId);
        if (saved) return json({ success: true, data: { ...saved, replayed: true } });
        if (command.expectedRevision !== state.task.revision) return json({ success: false, error: 'The task revision changed. Refresh before deciding.', code: 'TASK_REVISION_CONFLICT' }, 409);
        if (command.decision === 'APPROVE' && !review().canApprove) return json({ success: false, error: 'Review each unresolved item before approval' }, 409);
        const receipt = commit(command);
        if (state.loseFirstResponse && !state.lostResponse) { state.lostResponse = true; return route.abort('failed'); }
        return json({ success: true, data: receipt });
      }
      if (path.endsWith('/submission-items')) return json({ success: true, data: { items: state.items, submissionId: 'submission-1', pagination: { page: 1, limit: 25, total: 2 }, reviewSummary: review().itemSummary } });
      if (path.endsWith('/review-history')) {
        const p = Number(url.searchParams.get('page') || 1);
        return json({ success: true, data: { history: state.history.slice((p - 1) * 50, p * 50), historyPagination: { page: p, limit: 50, total: state.history.length } } });
      }
      if (path.endsWith('/evidence/evidence-1')) return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4 fixture evidence' });
      if (path.endsWith('/tasks/review-task')) return json({ success: true, data: detail() });
      if (path.endsWith('/tasks')) {
        const filter = url.searchParams.get('status');
        const tasks = (filter ? state.task.status === filter : pendingStatuses.includes(state.task.status)) ? [{ ...state.task }] : [];
        const summary = { total: tasks.length, submitted: tasks.filter(task => task.status === 'SUBMITTED').length,
          underReview: tasks.filter(task => task.status === 'UNDER_REVIEW').length, overdue: 0 };
        return json({ success: true, data: { tasks, summary, pagination: { page: 1, limit: 25, total: tasks.length }, decisionsEnabled: true, verificationEnabled: false } });
      }
    }
    if (path === '/api/pems/replacement/employee/status') return json({ success: true, data: { enabled: true, executionEnabled: true } });
    if (path === '/api/pems/my-day') return json({ success: true, data: { actionable: [], reviews: [], waiting: [], doneToday: [] } });
    if (path === '/api/pems/instances') return json({ success: true, instances: [], pagination: { page: 1, limit: 25, total: 0, totalPages: 1 } });
    if (path === '/api/pems/templates') return json({ success: true, templates: [], pagination: { total: 0 } });
    return json({ success: true, data: [], total: 0, count: 0 });
  });
  return state;
}

const drawer = page => page.getByRole('dialog', { name: 'Submission details', exact: true });
async function open(page) {
  await page.goto('/tasks/reviews?taskSystem=versioned&task=review-task');
  await expect(drawer(page)).toContainText('SEALED ACTIVITY NOTE');
}
const decisionButton = (page, name) => drawer(page).getByRole('button', { name: new RegExp(`(?:check |rollback )?${name}$`) });

test('review queue uses the real shell with a compact neutral overview', async ({ page }, testInfo) => {
  const state = await setup(page);
  await page.goto('/tasks/reviews?taskSystem=versioned');
  await expect(page.getByRole('heading', { name: 'Review Queue', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: taskSeed.title, exact: true })).toBeVisible();
  await expect(page.locator('.tasks-summary-card')).toHaveCount(4);
  await expect(page.locator('.tasks-module__link.is-active')).toHaveText('Review Queue');
  await expect(page.locator('.ant-spin-blur')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('review-queue-desktop.png'), fullPage: true });
  expect(state.commands).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('sealed item acceptance enables approval without manufacturing marketplace recovery', async ({ page }, testInfo) => {
  const state = await setup(page);
  await open(page);
  await expect(drawer(page)).not.toContainText('UNSEALED CURRENT VALUE');
  await expect(decisionButton(page, 'Approve work')).toBeDisabled();
  await drawer(page).getByRole('button', { name: 'Review item B000000001 for Fixture Seller', exact: true }).click();
  await drawer(page).getByRole('button', { name: 'Accept item work', exact: true }).click();
  await expect(drawer(page)).toContainText('Item work accepted. The marketplace outcome is unchanged.');
  await expect(decisionButton(page, 'Approve work')).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('review-submission-desktop.png'), fullPage: true });
  await decisionButton(page, 'Approve work').click();
  await expect(drawer(page)).toContainText('Work approved. Marketplace recovery remains unverified.');
  await expect(drawer(page).locator('.tasks-status-tag')).toHaveText('Approved');
  expect(state.commands.map(command => command.decision)).toEqual(['ACCEPT_ITEM', 'APPROVE']);
  expect(state.commands.map(command => command.expectedRevision)).toEqual([7, 8]);
  expect(state.commands.every(command => command.submissionRevision === 7 && command.submissionId === 'submission-1')).toBe(true);
  expect(state.items[0].outcome).toBe('LOST');
  expect(state.errors).toEqual([]);
});

test('item correction and rework require feedback and preserve the sealed submission', async ({ page }) => {
  const state = await setup(page);
  await open(page);
  await drawer(page).getByRole('button', { name: 'Review item B000000001 for Fixture Seller', exact: true }).click();
  await drawer(page).getByRole('button', { name: 'Request item correction', exact: true }).click();
  await expect(drawer(page)).toContainText('Explain the correction needed for this ASIN.');
  expect(state.commands).toHaveLength(0);
  await drawer(page).getByRole('textbox', { name: 'Feedback for B000000001', exact: true }).fill('Attach the seller stock evidence.');
  await drawer(page).getByRole('button', { name: 'Request item correction', exact: true }).click();
  await expect(drawer(page)).toContainText('Item correction recorded.');
  await drawer(page).getByRole('radio', { name: 'Return for rework', exact: true }).check();
  await decisionButton(page, 'Return for rework').click();
  await expect(drawer(page)).toContainText('Explain what needs to change before returning or rejecting this submission.');
  await drawer(page).getByRole('textbox', { name: 'Review feedback', exact: true }).fill('Correct the recorded stock evidence and resubmit.');
  await decisionButton(page, 'Return for rework').click();
  await expect(drawer(page)).toContainText('Submission returned for rework.');
  await expect(drawer(page).locator('.tasks-status-tag')).toHaveText('Rework');
  await expect(drawer(page)).toContainText('SEALED ACTIVITY NOTE');
  await expect(drawer(page).locator('.tasks-review-history')).toContainText('Correct the recorded stock evidence and resubmit.');
  expect(state.commands.map(command => command.decision)).toEqual(['RETURN_ITEM', 'REWORK']);
  expect(state.errors).toEqual([]);
});

test('rejection records reasoned employee feedback against the selected revision', async ({ page }) => {
  const state = await setup(page);
  await open(page);
  await drawer(page).getByRole('radio', { name: 'Reject submission', exact: true }).check();
  await decisionButton(page, 'Reject submission').click();
  expect(state.commands).toHaveLength(0);
  await drawer(page).getByRole('textbox', { name: 'Review feedback', exact: true }).fill('The submitted evidence does not support the recorded action.');
  await decisionButton(page, 'Reject submission').click();
  await expect(drawer(page)).toContainText('Submission rejected. The employee can correct the work and submit a new revision.');
  expect(Object.keys(state.commands[0]).sort()).toEqual([...commandKeys, 'feedback'].sort());
  expect(state.commands[0].decision).toBe('REJECT');
  expect(state.history[0].feedback).toBe('The submitted evidence does not support the recorded action.');
  expect(state.errors).toEqual([]);
});

test('lost decision response retries the identical command and displays one committed decision', async ({ page }) => {
  const state = await setup(page, { accepted: true, loseFirstResponse: true });
  await open(page);
  await decisionButton(page, 'Approve work').click();
  await expect(drawer(page)).toContainText('The decision outcome is not confirmed.');
  await expect(decisionButton(page, 'Approve work')).toBeDisabled();
  await drawer(page).getByRole('button', { name: 'Retry pending decision', exact: true }).click();
  await expect(drawer(page)).toContainText('Work approved. Marketplace recovery remains unverified.');
  expect(state.commands).toHaveLength(2);
  expect(state.commands[1]).toEqual(state.commands[0]);
  expect(state.history).toHaveLength(1);
  expect(state.task.revision).toBe(8);
  expect(state.errors).toEqual([]);
});

test('revision conflict keeps feedback until the reviewer loads and reviews current state', async ({ page }) => {
  const state = await setup(page, { accepted: true });
  await open(page);
  await drawer(page).getByRole('radio', { name: 'Return for rework', exact: true }).check();
  const feedback = drawer(page).getByRole('textbox', { name: 'Review feedback', exact: true });
  await feedback.fill('Preserve this correction request.');
  state.task.revision = 8; state.task.status = 'UNDER_REVIEW';
  await decisionButton(page, 'Return for rework').click();
  await expect(drawer(page)).toContainText('This submission changed while you were reviewing it');
  await expect(feedback).toHaveValue('Preserve this correction request.');
  await expect(decisionButton(page, 'Return for rework')).toBeDisabled();
  await drawer(page).getByRole('button', { name: 'Load latest submission', exact: true }).click();
  await expect(decisionButton(page, 'Return for rework')).toBeEnabled();
  await expect(feedback).toHaveValue('Preserve this correction request.');
  await decisionButton(page, 'Return for rework').click();
  await expect(drawer(page)).toContainText('Submission returned for rework.');
  expect(state.commands.map(command => command.expectedRevision)).toEqual([7, 8]);
  expect(state.commands[0].requestId).not.toBe(state.commands[1].requestId);
  expect(state.errors).toEqual([]);
});

test('reconnect reconciliation preserves local feedback and authorization loss clears private content', async ({ page }) => {
  const state = await setup(page, { accepted: true });
  await open(page);
  const feedback = drawer(page).getByRole('textbox', { name: 'Review feedback', exact: true });
  await feedback.fill('Local review notes must survive an update.');
  state.task.revision = 8; state.task.status = 'UNDER_REVIEW';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(drawer(page)).toContainText('This submission changed while you were reviewing it');
  await expect(feedback).toHaveValue('Local review notes must survive an update.');
  state.revoked = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(drawer(page)).toContainText('Current review access was revoked');
  await expect(page.getByText('SEALED ACTIVITY NOTE', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Review feedback', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: taskSeed.title, exact: true })).toHaveCount(0);
  await expect(page.getByText('Not loaded', { exact: true })).toHaveCount(4);
  expect(state.errors).toEqual([]);
});

test('transactional review denial removes displayed submission and disables further writes', async ({ page }) => {
  const state = await setup(page, { accepted: true, denyDecision: true });
  await open(page);
  await decisionButton(page, 'Approve work').click();
  await expect(drawer(page)).toContainText('Review permission was revoked before commit');
  await expect(drawer(page)).not.toContainText('SEALED ACTIVITY NOTE');
  await expect(decisionButton(page, 'Approve work')).toHaveCount(0);
  expect(state.history).toHaveLength(0);
  expect(state.commands).toHaveLength(1);
  expect(state.errors).toEqual([]);
});

test('submitted item authentication loss clears the task, queue and unsaved feedback', async ({ page }) => {
  const state = await setup(page, { accepted: true });
  await open(page);
  await expect(page.getByRole('button', { name: taskSeed.title, exact: true })).toBeVisible();
  await expect(drawer(page)).toContainText('SEALED ASIN ACTION');
  await drawer(page).getByRole('textbox', { name: 'Review feedback', exact: true }).fill('Private feedback that must clear when authentication is lost.');
  await page.route(url => url.pathname.endsWith('/submission-items'), route => route.fulfill({
    status: 401, contentType: 'application/json',
    body: JSON.stringify({ success: false, error: 'Authentication expired while loading submitted items' }),
  }));
  // A fresh task revision reloads its sealed item projection. The event feed
  // remains successful so this verifies the child request's own auth handling.
  state.task.revision = 8;
  await drawer(page).getByRole('button', { name: /\bRefresh$/ }).click();
  await expect(drawer(page)).toContainText('Authentication expired while loading submitted items');
  await expect(page.getByText('SEALED ACTIVITY NOTE', { exact: true })).toHaveCount(0);
  await expect(page.getByText('SEALED ASIN ACTION', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Review feedback', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: taskSeed.title, exact: true })).toHaveCount(0);
  await expect(page.getByText('Not loaded', { exact: true })).toHaveCount(4);
  expect(state.commands).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('local feedback survives rejected Back and workflow-switch navigation', async ({ page }) => {
  const state = await setup(page, { accepted: true });
  await page.goto('/tasks/reviews?taskSystem=versioned');
  await page.getByRole('button', { name: taskSeed.title, exact: true }).click();
  const feedback = drawer(page).getByRole('textbox', { name: 'Review feedback', exact: true });
  await feedback.fill('Keep this review note.');
  page.on('dialog', dialog => dialog.dismiss());
  await page.goBack();
  await expect(page).toHaveURL(/task=review-task/);
  await expect(feedback).toHaveValue('Keep this review note.');
  // Browser URL changes exercise the same parent leave guard as the switch.
  await page.evaluate(() => {
    window.history.pushState(null, '', '/tasks/reviews?taskSystem=existing');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page).toHaveURL(/taskSystem=versioned.*task=review-task/);
  await expect(feedback).toHaveValue('Keep this review note.');
  expect(state.errors).toEqual([]);
});

test('mobile queue and review actions remain within the real application viewport', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await setup(page, { accepted: true });
  await page.goto('/tasks/reviews?taskSystem=versioned');
  await expect(page.getByRole('button', { name: taskSeed.title, exact: true })).toBeVisible();
  await expect(page.locator('.ant-spin-blur')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('review-queue-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: taskSeed.title, exact: true }).click();
  await expect(drawer(page)).toContainText('Your decision');
  await decisionButton(page, 'Approve work').scrollIntoViewIfNeeded();
  const bounds = await decisionButton(page, 'Approve work').boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(391);
  await page.screenshot({ path: testInfo.outputPath('review-submission-mobile.png'), fullPage: true });
  await decisionButton(page, 'Approve work').click();
  await expect(drawer(page)).toContainText('Work approved. Marketplace recovery remains unverified.');
  expect(state.errors).toEqual([]);
});
