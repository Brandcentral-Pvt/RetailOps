import { test, expect } from '@playwright/test';

// Synthetic responses exercise the real App, navigation, employee workspace,
// private-data invalidation and durable review feed. No provider is contacted.
const employee = { Id: 'employee', _id: 'employee', firstName: 'Review', lastName: 'Employee', email: 'employee@example.test', role: { name: 'employee' }, permissions: ['tasks_view', 'tasks_execute'] };
const taskId = 'reviewed-task';
const endpoint = '/api/pems/replacement/employee';
const initial = () => ({
  task: { id: taskId, title: 'Portfolio review fixture', description: 'Review the recorded work', status: 'SUBMITTED', revision: 4 },
  executionEnabled: true, portfolioCount: 2, evidence: [], submission: { id: 'submission-1', revision: 4 },
  review: { enabled: true, latestDecision: null, history: [], historyPagination: { page: 1, limit: 50, total: 0 }, canStartRework: false },
  plan: { viewKey: 'STANDARD_V1', definitionVersion: 1,
    progress: { required: 1, completed: 1, skipped: 0, waiting: 0, percent: 100, readyForSubmission: true },
    phases: [{ key: 'check', title: 'Portfolio check', ready: true, activities: [{ activityId: 'activity-1', key: 'check', revision: 2, title: 'Record findings', instructions: 'Record the actual result', visibility: 'VISIBLE', completed: true, requiresReopen: false, evidenceCount: 0, output: { note: 'Previously saved findings' }, fields: [{ key: 'note', type: 'text', label: 'Findings', required: true }] }] }],
  },
});
function decide(state, decision = 'APPROVE', feedback = 'The recorded work is complete.') {
  state.detail.task.revision += 1;
  state.detail.task.status = { APPROVE: 'APPROVED', REWORK: 'REWORK', REJECT: 'REJECTED' }[decision];
  const entry = { id: `decision-${state.detail.task.revision}`, submissionId: state.detail.submission.id, submissionRevision: state.detail.submission.revision, taskRevision: state.detail.task.revision, itemId: null, decision, feedback, reviewerId: 'reviewer', createdAt: '2026-12-02T05:00:00Z' };
  state.detail.review.latestDecision = entry;
  state.detail.review.history.unshift(entry);
  state.detail.review.historyPagination.total += 1;
  state.detail.review.canStartRework = decision !== 'APPROVE';
}
function event(state, type = 'REVIEW_DECISION') {
  state.events.push({ id: String(state.events.length + 1), taskId, revision: state.detail.task.revision, type });
}
async function setup(page, options = {}) {
  const state = { detail: initial(), events: [], feedReads: 0, detailReads: 0, feedDenied: false, detailDenied: false, uncertainStart: false, startedOnce: false, commands: [], ...options };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(user => {
    localStorage.setItem('authToken', 'synthetic-review-test'); localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete', 'true'); sessionStorage.setItem('landing.myday', '1');
  }, employee);
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const send = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? { success: true, data } : { success: false, error: data }) });
    if (path === '/api/auth/me') return send(employee);
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if (path === '/api/pems/r14/operations/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{enabled:false,legacyMode:'COMPATIBLE'}})});
    if (path === `${endpoint}/status`) return send({ enabled: true, executionEnabled: true, reviewEnabled: true });
    if (path === `${endpoint}/events`) {
      state.feedReads += 1;
      if (state.feedDenied) return send('Current task access has been revoked.', 403);
      const cursor = url.searchParams.get('cursor');
      return send({ events: cursor ? state.events.filter(entry => Number(entry.id) > Number(cursor)) : [], cursor: String(state.events.length), hasMore: false, reconcile: cursor === null });
    }
    if (path === `${endpoint}/tasks`) return send({ tasks: [{ ...state.detail.task, portfolioCount: 2 }], pagination: { page: 1, limit: 25, total: 1 }, reviewEnabled: true });
    if (path === `${endpoint}/tasks/${taskId}`) {
      state.detailReads += 1;
      if (state.detailDenied) return send('This portfolio is no longer available to you.', 403);
      return send(state.detail);
    }
    if (path === `${endpoint}/tasks/${taskId}/review-history`) return send({ history: [{ ...state.detail.review.latestDecision, id: 'old-history', feedback: 'Older retained review decision.' }], historyPagination: { page: Number(url.searchParams.get('page')), limit: 50, total: 51 } });
    if (path === `${endpoint}/tasks/${taskId}/buy-box`) return send({ items: [], sellerGroups: [], summary: { eligible: 0, won: 0, lost: 0, noFeaturedOffer: 0, unknown: 0, excluded: 0, actionsRecorded: 0, pendingActions: 0 }, pagination: { page: 1, limit: 25, total: 0 }, asOf: '2026-12-02T05:00:00Z', maxObservationAgeMinutes: 30 });
    if (path === `${endpoint}/tasks/${taskId}/commands`) {
      const body = request.postDataJSON(); state.commands.push(body);
      const activity = state.detail.plan.phases[0].activities[0];
      if (body.command === 'START_REWORK') {
        if (!state.startedOnce) {
          state.startedOnce = true; state.detail.task.status = 'IN_PROGRESS'; state.detail.task.revision += 1;
          state.detail.review.canStartRework = false; activity.completed = false; activity.revision += 1;
          state.detail.plan.progress = { required: 1, completed: 0, skipped: 0, waiting: 0, percent: 0, readyForSubmission: false };
          if (state.uncertainStart) return send('Synthetic response lost after commit.', 503);
        }
      } else if (body.command === 'SAVE') { activity.output = body.output; activity.revision += 1; state.detail.task.revision += 1; }
      else if (body.command === 'COMPLETE') {
        activity.completed = true; activity.revision += 1; state.detail.task.revision += 1;
        state.detail.plan.progress = { required: 1, completed: 1, skipped: 0, waiting: 0, percent: 100, readyForSubmission: true };
      } else if (body.command === 'SUBMIT') {
        state.detail.task.status = 'SUBMITTED'; state.detail.task.revision += 1;
        state.detail.submission = { id: 'submission-2', revision: state.detail.task.revision };
      }
      return send({ taskId, revision: state.detail.task.revision, status: state.detail.task.status, reopened: [] });
    }
    return send([]);
  });
  return { state, errors };
}
async function open(page) {
  await page.goto(`/tasks/my-day?taskSystem=versioned&task=${taskId}`);
  const drawer = page.getByRole('dialog', { name: 'Assigned task workspace', exact: true });
  await expect(drawer).toContainText('Portfolio review fixture');
  return drawer;
}
async function online(page) { await page.evaluate(() => window.dispatchEvent(new Event('online'))); }

test('committed approval reaches an open employee workspace through the scoped feed without reload', async ({ page }) => {
  const { state, errors } = await setup(page);
  const drawer = await open(page);
  await expect.poll(() => state.feedReads).toBeGreaterThan(0);
  decide(state); event(state);
  await expect(drawer.getByText('Your reviewer accepted the submitted work.', { exact: true })).toBeVisible({ timeout: 12000 });
  await expect(drawer.getByText('The recorded work is complete.', { exact: true }).first()).toBeVisible();
  expect(state.commands).toEqual([]); expect(errors).toEqual([]);
});

test('missed review event is reconciled on reconnect from the durable task state', async ({ page }) => {
  const { state } = await setup(page);
  const drawer = await open(page);
  await expect.poll(() => state.feedReads).toBeGreaterThan(0);
  decide(state, 'REWORK', 'Add evidence for the second seller portfolio.');
  await page.evaluate(async () => { const { EVENT_BUS } = await import('/src/store/eventBus.ts'); EVENT_BUS.emit('realtime:connected'); });
  await expect(drawer.getByRole('button', { name: 'Start rework', exact: true })).toBeVisible();
  await expect(drawer.getByText('Add evidence for the second seller portfolio.', { exact: true }).first()).toBeVisible();
});

test('periodic reconciliation finds a missed decision even when the event feed is empty', async ({ page }) => {
  test.setTimeout(55000);
  const { state } = await setup(page);
  const drawer = await open(page);
  await expect.poll(() => state.feedReads).toBeGreaterThan(0);
  decide(state, 'REJECT', 'The attached result belongs to the wrong occurrence.');
  await expect(drawer.getByRole('button', { name: 'Start rework', exact: true })).toBeVisible({ timeout: 40000 });
  await expect(drawer.getByText('The attached result belongs to the wrong occurrence.', { exact: true }).first()).toBeVisible();
});

test('employee starts requested rework, retains reviewer history and submits a new snapshot', async ({ page }) => {
  const { state, errors } = await setup(page);
  decide(state, 'REWORK', 'Record the supporting evidence and check again.');
  const drawer = await open(page);
  await drawer.getByRole('button', { name: 'Start rework', exact: true }).click();
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  const input = drawer.getByRole('textbox');
  await expect(input).toBeEnabled(); await expect(input).toHaveValue('Previously saved findings');
  await input.fill('Updated findings after the reviewer request');
  await drawer.getByRole('button', { name: /^(save )?Save output$/i }).click();
  await expect(drawer.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await drawer.getByRole('button', { name: /^(check )?Complete activity$/i }).click();
  await drawer.getByRole('button', { name: 'Submit for review', exact: true }).click();
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(drawer).toContainText('submission-2');
  await expect(drawer.getByText('Record the supporting evidence and check again.', { exact: true }).first()).toBeVisible();
  expect(state.commands.map(body => body.command)).toEqual(['START_REWORK', 'SAVE', 'COMPLETE', 'SUBMIT']);
  expect(new Set(state.commands.map(body => body.requestId)).size).toBe(4); expect(errors).toEqual([]);
});

test('background updates preserve dirty activity inputs until the employee explicitly loads the new revision', async ({ page }) => {
  const { state } = await setup(page);
  state.detail.task.status = 'IN_PROGRESS'; state.detail.submission = null;
  state.detail.plan.phases[0].activities[0].completed = false;
  const drawer = await open(page), input = drawer.getByRole('textbox');
  await input.fill('Unsaved local findings');
  state.detail.task.revision += 1; state.detail.plan.phases[0].activities[0].output.note = 'Latest saved server findings';
  await online(page);
  await expect(drawer.getByText('This task has a newer update', { exact: true })).toBeVisible();
  await expect(input).toHaveValue('Unsaved local findings');
  await expect(drawer.getByRole('button', { name: /^(save )?Save output$/i })).toBeDisabled();
  page.once('dialog', dialog => dialog.dismiss());
  await drawer.getByRole('button', { name: 'Load latest task', exact: true }).click();
  await expect(input).toHaveValue('Unsaved local findings');
  page.once('dialog', dialog => dialog.accept());
  await drawer.getByRole('button', { name: 'Load latest task', exact: true }).click();
  await expect(input).toHaveValue('Latest saved server findings');
  await expect(drawer.getByText('This task has a newer update', { exact: true })).toHaveCount(0);
});

test('uncertain rework command survives an update and retries the identical receipt identity', async ({ page }) => {
  const { state } = await setup(page, { uncertainStart: true });
  decide(state, 'REWORK', 'Repeat the check with the missing evidence.');
  const drawer = await open(page);
  await drawer.getByRole('button', { name: 'Start rework', exact: true }).click();
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(drawer.getByRole('button', { name: 'Retry command', exact: true })).toBeVisible();
  await online(page);
  await expect(drawer.getByText('This task has a newer update', { exact: true })).toBeVisible();
  expect(state.commands).toHaveLength(1);
  await drawer.getByRole('button', { name: 'Retry command', exact: true }).click();
  await expect(drawer.getByRole('textbox')).toBeEnabled();
  expect(state.commands).toHaveLength(2); expect(state.commands[1]).toEqual(state.commands[0]);
});

test('known access loss clears private data and fences an older delayed detail response', async ({ page }) => {
  const { state } = await setup(page);
  decide(state, 'REWORK', 'Sensitive reviewer feedback.');
  const drawer = await open(page);
  await expect(drawer.getByText('Sensitive reviewer feedback.', { exact: true }).first()).toBeVisible();
  let release; const hold = new Promise(resolve => { release = resolve; });
  let started; const requestStarted = new Promise(resolve => { started = resolve; });
  const stale = structuredClone(state.detail);
  await page.route(`**${endpoint}/tasks/${taskId}`, async route => { started(); await hold; await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: stale }) }); });
  await drawer.getByRole('button', { name: /^(reload )?Refresh$/i }).click();
  await requestStarted; state.feedDenied = true;
  try { await expect(drawer).toContainText('Current task access has been revoked.', { timeout: 12000 }); }
  finally { release(); }
  await expect(page.getByText('Sensitive reviewer feedback.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Portfolio review fixture/ })).toHaveCount(0);
  await expect(drawer.getByText('Portfolio review fixture', { exact: true })).toHaveCount(0);
});

test('portfolio revocation is detected by canonical refetch even without an outbox event', async ({ page }) => {
  const { state } = await setup(page);
  state.detail.task.status = 'IN_PROGRESS'; state.detail.plan.phases[0].activities[0].completed = false;
  const drawer = await open(page);
  await drawer.getByRole('textbox').fill('Private local draft');
  state.detailDenied = true; await online(page);
  await expect(drawer).toContainText('This portfolio is no longer available to you.');
  await expect(drawer.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Portfolio review fixture/ })).toHaveCount(0);
});

test('review history remains reachable past the initial fifty decisions', async ({ page }) => {
  const { state } = await setup(page);
  decide(state);
  state.detail.review.historyPagination.total = 51;
  const drawer = await open(page);
  await drawer.locator('.tasks-review-history .ant-pagination-next').click();
  await expect(drawer.getByText('Older retained review decision.', { exact: true })).toBeVisible();
});

test('human approval of Buy Box work keeps marketplace verification distinct', async ({ page }) => {
  const { state } = await setup(page);
  state.detail.plan.viewKey = 'BUY_BOX_V1'; decide(state);
  const drawer = await open(page);
  await expect(drawer.getByText('Your reviewer accepted the submitted work. Buy Box recovery still requires fresh marketplace verification.', { exact: true })).toBeVisible();
  await expect(drawer.getByText('Evidence before outcome', { exact: true })).toBeVisible();
});

test('review feedback and rework actions fit the mobile employee workspace', async ({ page }, testInfo) => {
  const { state, errors } = await setup(page);
  decide(state, 'REWORK', 'Recheck the second seller portfolio and attach the updated result before resubmitting.');
  await page.setViewportSize({ width: 390, height: 844 });
  const drawer = await open(page);
  const action = drawer.getByRole('button', { name: 'Start rework', exact: true });
  await expect(action).toBeVisible();
  await expect(drawer.getByText('Previous submitted activity progress', { exact: true })).toBeVisible();
  await expect(drawer.getByText('STANDARD_V1', { exact: true })).toHaveCount(0);
  await expect(page.locator('.ant-spin-blur')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  const box = await action.boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(391);
  await page.screenshot({ path: testInfo.outputPath('tasks-employee-rework-mobile.png'), fullPage: true });
  expect(errors).toEqual([]);
});
