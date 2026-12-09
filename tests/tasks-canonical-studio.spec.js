import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { Buffer } from 'node:buffer';

// Real application routes and shell, with explicitly synthetic HTTP records.
// Actual XLSX decoding and SQL transactions are exercised in the backend suites.
const require = createRequire(import.meta.url);
const contracts = require('../backend/services/tasks/canonicalContracts.js');
const registry = require('../backend/services/tasks/profileRegistry.js');
const actor = { Id: 'manager', _id: 'manager', email: 'manager@example.test', firstName: 'Task', lastName: 'Manager',
  role: { name: 'super_admin' }, permissions: ['tasks_view', 'tasks_manage', 'tasks_execute', 'tasks_approve'] };
const profiles = registry.profiles();
const file = { fileName: 'Synthetic_Daily_Operations.xlsx', sha256: 'c'.repeat(64), sheet: 'Daily Operations Master' };
const users = [
  { id: 'employee', name: 'Assigned Employee', role: 'Operations', canExecute: true, canReview: false, canManage: false },
  { id: 'reviewer', name: 'Independent Reviewer', role: 'Reviewer', canExecute: true, canReview: true, canManage: true },
];
const fresh = (profileKey = 'MANAGEMENT_REQUEST', name = 'Management request template') => contracts.definition({
  schemaVersion: 1, profileKey, name, description: 'Synthetic browser acceptance template', priority: 'P1', source: null, policy: {}, activities: [],
}).value;
const version = (id, templateId, number, definition, revision = 0) => ({ id, templateId, version: number, revision,
  status: 'DRAFT', hash: contracts.hash(definition), profileKey: definition.profileKey, name: definition.name,
  description: definition.description, source: definition.source, priority: definition.priority,
  createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z', retiredAt: null,
  definition, readiness: contracts.readiness(definition) });
const importedProfiles = profiles.map(profile => {
  const definition = contracts.definition({ ...fresh(profile.profileKey, profile.name), priority: profile.sourcePriority,
    source: { ...file, rowStart: profile.sourceRows[0], rowEnd: profile.sourceRows.at(-1) } }).value;
  return { profileKey: profile.profileKey, name: profile.name, sourceTaskId: profile.sourceTaskId, variantKey: profile.variantKey,
    sourceRows: profile.sourceRows, sourceRowsDetail: [], sourceContentHash: 'd'.repeat(64), definition,
    readiness: contracts.readiness(definition), target: null, action: 'CREATE', diff: { status: 'NEW', changes: [], totalChanges: 0 },
    importedFields: [
      { column: 'J', field: 'owner', label: 'Owner', values: [{ row: profile.sourceRows[0], value: 'BM' }] },
      { column: 'N', field: 'frequency', label: 'Frequency', values: [{ row: profile.sourceRows[0], value: '' }] },
      { column: 'G', field: 'instructions', label: 'SOP steps', values: [{ row: profile.sourceRows[0], value: 'Synthetic source instruction; review before authoring.' }] },
    ],
    proseRules: [{ kind: 'OWNER_HINT', text: 'BM is a source label, not a selected person.', row: profile.sourceRows[0], column: 'J' }],
    suggestions: [{ code: 'AUTHOR_TYPED_OUTCOMES', message: 'Review the source and author typed outcomes.', applied: false }],
    unresolved: [{ field: 'schedule.frequency', message: 'Configure schedule.frequency explicitly.', sourceRows: profile.sourceRows }],
  };
});
const initialPreview = () => ({ previewHash: 'e'.repeat(64), file, profiles: structuredClone(importedProfiles),
  summary: { profileCount: 14, sourceTaskIdCount: 13, rowCount: 92 }, groups: [], warnings: [], canCommit: true });

async function setup(page, options = {}) {
  const state = { writes: [], reads: [], enabled: true, importReady: true, versions: [version('v1', 'canonical', 1, fresh())],
    preview: initialPreview(), ...options };
  await page.addInitScript(current => {
    localStorage.setItem('authToken', 'synthetic-browser-test'); localStorage.setItem('user', JSON.stringify(current));
    localStorage.setItem('retailops_onboarding_complete', 'true');
  }, actor);
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const multipart = (request.headers()['content-type'] || '').startsWith('multipart/form-data');
    const body = method === 'GET' ? null : multipart ? request.postData() : request.postDataJSON();
    if (method !== 'GET') state.writes.push({ path, method, body }); else state.reads.push(path);
    const send = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    const ok = data => send({ success: true, data });
    const fail = (status, code, message) => send({ success: false, code, error: message }, status);
    if (path === '/api/auth/me') return ok(actor);
    if (path === '/api/tasks-workspace/core/status') return ok({ enabled: state.enabled, runtimeEnabled: false, importReady: state.importReady,
      schemaVersion: 1, publicationReady: false, executionReady: false });
    if (path === '/api/tasks-workspace/core/profiles') return ok({ profiles });
    if (path === '/api/tasks-workspace/core/options') return ok({ users, pagination: { page: 1, limit: 100, hasMore: false } });
    if (path === '/api/tasks-workspace/r4/calendars') return ok({calendars:[{id:'cal-1',name:'Approved business calendar',timeZone:'Asia/Kolkata',revision:1}],pagination:{page:1,limit:25,total:1}});
    const buyBoxPublish=path.match(/^\/api\/tasks-workspace\/r5\/buy-box\/templates\/([^/]+)\/publish$/);
    if(buyBoxPublish&&method==='POST'){
      const row=state.versions.find(v=>v.id===buyBoxPublish[1]);
      if(!row||!row.readiness.policyComplete||row.revision!==body.expectedRevision)return fail(409,'TASKS_CORE_CONFLICT','Save the current work settings first.');
      row.status='PUBLISHED';row.revision++;
      return ok({versionId:row.id,templateId:row.templateId,status:row.status,revision:row.revision,trustedProofAvailable:false});
    }
    if (path === '/api/tasks-workspace/core/versions') {
      if (state.failLibrary) return fail(503, 'TASKS_CORE_SCHEMA_UNAVAILABLE', 'Synthetic library outage');
      let rows = state.versions.filter(row => !url.searchParams.get('templateId') || row.templateId === url.searchParams.get('templateId'));
      if (url.searchParams.get('latestOnly') === 'true') rows = rows.filter(row => !rows.some(other => other.templateId === row.templateId && other.version > row.version));
      return ok({ versions: rows.map(row => ({ ...row, definition: undefined })), pagination: { page: 1, limit: 100, total: rows.length } });
    }
    if (path === '/api/tasks-workspace/core/validate') {
      try { const parsed = contracts.definition(body.definition); return ok({ definition: parsed.value, hash: parsed.hash, readiness: contracts.readiness(parsed.value) }); }
      catch (error) { return fail(400, error.code, error.message); }
    }
    if (path === '/api/tasks-workspace/core/drafts') {
      const row = version(`v${state.versions.length + 1}`, body.templateId || 'created', body.templateId ? state.versions.length + 1 : 1,
        contracts.definition(body.definition).value);
      state.versions.unshift(row);
      return ok(row);
    }
    if (path === '/api/tasks-workspace/core/imports/preview') return ok(state.preview);
    if (path === '/api/tasks-workspace/core/imports/commit') {
      if (state.importUnknownOnce) { state.importUnknownOnce = false; return route.abort('failed'); }
      if (state.importConflict) return fail(409, 'TASKS_CORE_CONFLICT', 'The current draft changed. Review the source diff again.');
      if (state.denyImport) return fail(403, 'TASKS_CORE_FORBIDDEN', 'Current import access was revoked.');
      const results = state.preview.profiles.map((profile, index) => ({ profileKey: profile.profileKey,
        templateId: `imported_${index}`, versionId: `imported_v${index}`, revision: 0, outcome: profile.diff.status === 'UNCHANGED' ? 'UNCHANGED' : 'CREATED', editedSinceImport: false }));
      return ok({ id: 'import_1', file, profiles: results, createdCount: results.filter(row => row.outcome === 'CREATED').length,
        unchangedCount: results.filter(row => row.outcome === 'UNCHANGED').length });
    }
    const identity = path.match(/^\/api\/tasks-workspace\/core\/templates\/([^/]+)$/);
    if (identity) {
      const row = state.versions.find(item => item.templateId === identity[1]);
      if (!row) return fail(404, 'TASKS_CORE_NOT_FOUND', 'Template not found.');
      return ok({ id: row.templateId, name: row.name, taskCode: 'CORE-SYNTHETIC', isCanonical: true, canonicalProfileKey: row.profileKey,
        latestCanonicalVersionId: row.id, isReplacement: true, latestVersionId: row.id, latestVersionNumber: row.version,
        latestVersionStatus: row.status, retiredAt: null });
    }
    const detail = path.match(/^\/api\/tasks-workspace\/core\/templates\/([^/]+)\/versions\/([^/]+)(\/source)?$/);
    if (detail) {
      const row = state.versions.find(item => item.templateId === detail[1] && item.id === detail[2]);
      if (!row) return fail(404, 'TASKS_CORE_NOT_FOUND', 'Template version not found.');
      if (detail[3]) return ok({ source: null });
      if (method === 'PUT') {
        if (state.denySave) return fail(403, 'TASKS_CORE_FORBIDDEN', 'Current template access was revoked.');
        if (state.conflict) return fail(409, 'TASKS_CORE_CONFLICT', 'The draft changed in another session.');
        if (state.saveReceipt?.requestId === body.requestId) return ok({ ...state.saveReceipt.result, replayed: true });
        if (state.holdSave) await new Promise(resolve => { state.releaseSave = resolve; });
        row.definition = contracts.definition(body.definition).value; row.name = row.definition.name;
        row.revision++; row.hash = contracts.hash(row.definition); row.readiness = contracts.readiness(row.definition);
        if (state.saveUnknownOnce) {
          state.saveUnknownOnce = false;
          state.saveReceipt = { requestId: body.requestId, result: structuredClone(row) };
          return route.abort('failed');
        }
      }
      return ok(row);
    }
    if (path === '/api/pems/replacement/studio/status') return ok({ enabled: false, executionEnabled: false });
    if (path === '/api/pems/templates/summary') return ok({ total: 0, active: 0, withSop: 0, scheduled: 0, automatic: 0 });
    if (path === '/api/pems/templates/filters') return ok({ categories: [], departments: [] });
    if (path === '/api/pems/templates') return send({ success: true, templates: [], pagination: { page: 1, limit: 25, total: 0 } });
    if (path === '/api/pems/instances') return send({ success: true, instances: [], pagination: { page: 1, limit: 10, total: 0 } });
    return ok([]);
  });
  return state;
}

const editor = page => page.getByTestId('canonical-editor');
const chooseSection = async (page, name) => {
  const primary = editor(page).getByRole('navigation', {name:'Template sections'});
  const main={'Activities and branches':'Activities','Validation and version history':'Review & history'}[name];
  if(main){await primary.getByRole('button',{name:new RegExp(main)}).click();return;}
  const work={'Cadence and deadlines':'Time limit','Assignments and handoffs':'People','Review and escalation':'Approval'}[name];
  if(!work)throw Error('Unknown test section: '+name);
  await primary.getByRole('button',{name:/Work settings/}).click();
  await editor(page).getByRole('button',{name:'Extra settings',exact:true}).click();
  await editor(page).locator('.cts-simple-tabs').getByRole('button',{name:new RegExp('^'+work)}).click();
};
const choosePerson=async(page,label,name)=>{
  const combo=page.getByRole('combobox',{name:label,exact:true});
  await combo.click();
  await expect(combo).toHaveAttribute('aria-expanded','true');
  await expect(combo).toHaveAttribute('aria-controls',/\S+/);
  const listId=await combo.getAttribute('aria-controls');
  // Ant Design portals can retain a closing popup during animation.
  // Find the popup owned by this combobox, not every visible option.
  const popup=page.locator('.ant-select-dropdown:visible').filter({
    has:page.locator('[id='+JSON.stringify(listId)+']')
  });
  await expect(popup).toHaveCount(1);
  const option=popup.locator('.ant-select-item-option').and(popup.getByTitle(name,{exact:true}));
  await expect(option).toBeEnabled();
  await option.click();
  if(await combo.getAttribute('aria-expanded')==='true')await combo.press('Escape');
  await expect(combo).toHaveAttribute('aria-expanded','false');
};
const uploadFixture = async page => {
  await page.getByRole('button', { name: 'Import workbook', exact: true }).click();
  await page.getByLabel('Daily operations workbook').setInputFiles({ name: file.fileName,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('Synthetic browser upload. Actual XLSX decoding is verified by backend tests.') });
  await page.getByRole('button', { name: 'Review workbook', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Import all 14 drafts', exact: true })).toBeEnabled();
};
function multipartField(body, name) { return body.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`))?.[1]; }

test('all14 profile drafts share the existing Templates destination and truthful readiness', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates');
  await expect(page.getByTestId('canonical-library')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Task Templates', exact: true })).toBeVisible();
  await page.getByRole('tab',{name:'Workflow catalogue',exact:true}).click();
  for (const name of ['Top ASIN monitoring', 'Buy Box recovery', 'Management requests', 'Ads and wallet report', 'Daily GMS report', 'Bulk listing changes']) {
    await expect(page.getByRole('tabpanel',{name:'Workflow catalogue'}).getByText(name,{exact:true}).first()).toBeVisible();
  }
  await expect(page.getByRole('navigation', { name: 'Tasks sections' }).getByRole('link')).toHaveCount(7);
  expect(state.writes).toEqual([]);
  expect(state.reads.some(path => path.includes('/replacement/studio/versions'))).toBe(false);
});

test('pinned canonical detail uses guided forms, preserves null policy, saves only a draft', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates/canonical?version=v1');
  await expect(editor(page)).toBeVisible();
  await expect(page.getByLabel('Template name', { exact: true })).toHaveValue('Management request template');
  await page.getByLabel('Template name', { exact: true }).fill('Reviewed management request');
  await chooseSection(page, 'Cadence and deadlines');
  await expect(page.getByLabel('When work starts', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect.poll(() => state.writes.filter(write => write.method === 'PUT').length).toBe(1);
  const command = state.writes.find(write => write.method === 'PUT');
  expect(command.path).toBe('/api/tasks-workspace/core/templates/canonical/versions/v1');
  expect(command.body.expectedRevision).toBe(0);
  expect(command.body.definition.policy.schedule).toBeNull();
  expect(command.body.definition.policy.assignment).toBeNull();
  expect(command.body.definition.name).toBe('Reviewed management request');
  expect(state.writes.some(write => /publish|occurrences|\/instances|\/pems\/templates\//.test(write.path))).toBe(false);
});

test('typed activity and named people choices reach the canonical contract', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates/canonical?version=v1');
  await chooseSection(page, 'Activities and branches');
  await page.getByRole('button', { name: 'Add activity', exact: true }).click();
  await page.getByLabel('Activity 1 title', { exact: true }).fill('Record the requested deliverable');
  await page.getByLabel('Activity 1 instructions', { exact: true }).fill('Attach the reviewed source evidence.');
  await page.getByRole('button',{name:'Extra activity settings',exact:true}).click();
  await page.getByLabel('Activity 1 output type', { exact: true }).selectOption('EVIDENCE');
  await chooseSection(page, 'Assignments and handoffs');
  await page.getByLabel('How work is assigned', { exact: true }).selectOption('EXPLICIT');
  await choosePerson(page,'Person in charge','Assigned Employee');
  await choosePerson(page,'Employees','Assigned Employee');
  await chooseSection(page, 'Review and escalation');
  await page.getByLabel('How work is checked', { exact: true }).selectOption('HUMAN');
  await choosePerson(page,'Reviewer','Independent Reviewer');
  await page.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect.poll(() => state.writes.filter(write => write.method === 'PUT').length).toBe(1);
  const policy = state.writes.find(write => write.method === 'PUT').body.definition.policy;
  expect(policy.assignment).toMatchObject({ strategy: 'EXPLICIT', ownerId: 'employee', assigneeIds: ['employee'] });
  expect(policy.review).toMatchObject({ mode: 'HUMAN', reviewerId: 'reviewer' });
  expect(state.writes.find(write => write.method === 'PUT').body.definition.activities).toEqual([
    expect.objectContaining({ title: 'Record the requested deliverable', outputKind: 'EVIDENCE', required: true, dependsOn: [], alternativeGroup: null }),
  ]);
});

test('guided sections and typed fields remain operable by keyboard with visible focus', async ({ page }) => {
  await setup(page); await page.goto('/tasks/templates/canonical?version=v1');
  const activities = page.getByRole('navigation', { name: 'Template sections' }).getByRole('button', { name: /Activities/ });
  await activities.focus(); await page.keyboard.press('Enter');
  await expect(activities).toBeFocused();
  await expect(activities).toHaveAttribute('aria-current', 'step');
  await page.getByRole('button', { name: 'Add activity', exact: true }).focus(); await page.keyboard.press('Enter');
  await page.getByLabel('Activity 1 title', { exact: true }).focus(); await page.keyboard.type('Keyboard-authored deliverable');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Activity 1 instructions', { exact: true })).toBeFocused();
  await page.keyboard.type('Review the source evidence.');
  await expect(page.getByLabel('Activity 1 title', { exact: true })).toHaveValue('Keyboard-authored deliverable');
});

test('validation shows policy gaps and does not offer a fake executable preview or publication', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates/canonical?version=v1');
  await page.getByRole('button', { name: 'Check template', exact: true }).click();
  await expect.poll(() => state.writes.filter(write => write.path.endsWith('/validate')).length).toBe(1);
  await chooseSection(page, 'Validation and version history');
  await expect(editor(page).getByText('Publish your template', { exact: true })).toBeVisible();
  await expect(editor(page).getByRole('button', { name: 'People and review' })).toBeVisible();
  await editor(page).getByText('See remaining settings',{exact:true}).click();
  await expect(editor(page).getByRole('button', { name: /Choose an assignment strategy/ })).toBeVisible();
  const publish = page.getByRole('button', { name: /^Publish/i });
  if (await publish.count()) await expect(publish).toBeDisabled();
  expect(state.writes.some(write => /publish|occurrences|\/instances/.test(write.path))).toBe(false);
});

test('a stale revision preserves local edits and requires explicit conflict recovery', async ({ page }) => {
  const state = await setup(page, { conflict: true });
  await page.goto('/tasks/templates/canonical?version=v1');
  await page.getByLabel('Template name', { exact: true }).fill('Local conflict draft');
  await page.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'This saved version changed' })).toContainText('The draft changed in another session.');
  await expect(page.getByLabel('Template name', { exact: true })).toHaveValue('Local conflict draft');
  expect(state.writes.filter(write => write.method === 'PUT')).toHaveLength(1);
});

test('an uncertain draft save retries the exact request and does not duplicate the command', async ({ page }) => {
  const state = await setup(page, { saveUnknownOnce: true });
  await page.goto('/tasks/templates/canonical?version=v1');
  await page.getByLabel('Template name', { exact: true }).fill('Recoverable draft');
  await page.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect(page.getByRole('button', { name: /Retry the same (save|command)/i })).toBeVisible();
  await expect(page.getByLabel('Template name', { exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /Retry the same (save|command)/i }).click();
  await expect(page.getByText('The original save was confirmed. No duplicate version was created.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Template name', { exact: true })).toBeEditable();
  const writes = state.writes.filter(write => write.method === 'PUT');
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toEqual(writes[0].body);
  expect(state.versions.find(row => row.id === 'v1').revision).toBe(1);
});

test('current access loss clears the private draft and stops further editing', async ({ page }) => {
  await setup(page, { denySave: true });
  await page.goto('/tasks/templates/canonical?version=v1');
  await page.getByLabel('Template name', { exact: true }).fill('Private unsaved work');
  await page.getByRole('button', { name: 'Save template', exact: true }).click();
  await expect(page.getByText(/access.*no longer available/i).first()).toBeVisible();
  await expect(page.getByLabel('Template name', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Private unsaved work', { exact: true })).toHaveCount(0);
});

test('unsaved changes protect shell navigation and browser back', async ({ page }) => {
  await setup(page);
  await page.goto('/tasks/templates');
  await page.getByRole('button', { name: 'Open draft', exact: true }).click();
  await page.getByLabel('Template name', { exact: true }).fill('Unsaved protected draft');
  const navigationPrompt = page.waitForEvent('dialog');
  const attempt = page.getByRole('navigation', { name: 'Tasks sections' }).getByRole('link', { name: 'Task Templates', exact: true }).click();
  const navigationDialog = await navigationPrompt;
  expect(navigationDialog.type()).toBe('confirm'); await navigationDialog.dismiss(); await attempt;
  await expect(page).toHaveURL(/\/tasks\/templates\/canonical\?version=v1$/);
  await expect(page.getByLabel('Template name', { exact: true })).toHaveValue('Unsaved protected draft');
  const backPrompt = page.waitForEvent('dialog');
  await page.evaluate(() => window.history.back());
  const backDialog = await backPrompt;
  expect(backDialog.type()).toBe('confirm'); await backDialog.dismiss();
  await expect(page).toHaveURL(/\/tasks\/templates\/canonical\?version=v1$/);
  await expect(page.getByLabel('Template name', { exact: true })).toHaveValue('Unsaved protected draft');
  const leavePrompt = page.waitForEvent('dialog');
  await page.evaluate(() => window.history.back());
  const leaveDialog = await leavePrompt;
  expect(leaveDialog.type()).toBe('confirm'); await leaveDialog.accept();
  await expect(page).toHaveURL(/\/tasks\/templates$/);
  await expect(page.getByTestId('canonical-library')).toBeVisible();
});

test('workbook review separates source values, instructions, suggestions and unresolved policy', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates'); await uploadFixture(page);
  await expect(page.getByTestId('canonical-import')).toContainText('92');
  await expect(page.getByRole('navigation', { name: 'Imported profiles' }).getByRole('button')).toHaveCount(14);
  for (const section of ['Workbook values', 'Source instructions', 'Suggestions', 'Unresolved fields', 'Import changes']) {
    await page.getByRole('button', { name: new RegExp(`^${section}`) }).click();
  }
  expect(state.writes.filter(write => write.path.endsWith('/imports/commit'))).toHaveLength(0);
  await page.getByRole('button', { name: 'Import all 14 drafts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Import completed', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review draft', exact: true })).toHaveCount(14);
  const write = state.writes.find(item => item.path.endsWith('/imports/commit'));
  expect(multipartField(write.body, 'previewHash')).toBe('e'.repeat(64));
  expect(multipartField(write.body, 'expectedRevision')).toBe('0');
  expect(state.writes.some(item => /publish|occurrences|\/instances/.test(item.path))).toBe(false);
});

test('uncertain import retains the reviewed file, preview hash and request identity for retry', async ({ page }) => {
  const state = await setup(page, { importUnknownOnce: true });
  await page.goto('/tasks/templates'); await uploadFixture(page);
  await page.getByRole('button', { name: 'Import all 14 drafts', exact: true }).click();
  await page.getByRole('button', { name: 'Retry the same import', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Import completed', exact: true })).toBeVisible();
  const writes = state.writes.filter(write => write.path.endsWith('/imports/commit'));
  expect(writes).toHaveLength(2);
  for (const key of ['requestId', 'previewHash', 'expectedRevision']) expect(multipartField(writes[1].body, key)).toBe(multipartField(writes[0].body, key));
  expect(writes.every(write => write.body.includes('Synthetic browser upload.'))).toBe(true);
});

test('missing import migration keeps draft editing available and clearly disables workbook intake', async ({ page }) => {
  const state = await setup(page, { importReady: false });
  await page.goto('/tasks/templates');
  await expect(page.getByTestId('canonical-library')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import workbook', exact: true })).toBeDisabled();
  await page.goto('/tasks/templates/canonical?version=v1');
  await expect(page.getByLabel('Template name', { exact: true })).toBeEditable();
  expect(state.reads.some(path => path.endsWith('/source'))).toBe(false);
  await page.goto('/tasks/templates?import=1');
  await expect(page.getByText('Workbook import is not available yet', { exact: true })).toBeVisible();
  await expect(page.getByTestId('canonical-import')).toHaveCount(0);
  await expect(page.getByLabel('Daily operations workbook')).toHaveCount(0);
});

for (const width of [390, 768, 1024, 1366, 1920]) {
  test(`Studio library and guided editor fit the real shell at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await setup(page); await page.goto('/tasks/templates');
    await expect(page.getByTestId('canonical-library')).toBeVisible();
    await page.getByRole('tab',{name:'Workflow catalogue',exact:true}).click();
    await expect(page.locator('[data-testid^="profile-"]')).toHaveCount(14);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    await page.screenshot({ path: testInfo.outputPath(`studio-library-${width}.png`), fullPage: true });
    await page.goto('/tasks/templates/canonical?version=v1');
    await expect(page.getByLabel('Template name', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    await page.screenshot({ path: testInfo.outputPath(`studio-editor-${width}.png`), fullPage: true });
  });
}


test('R32 Buy Box draft applies real work choices and publishes from the template editor',async({page})=>{
 const {processGuide}=require('../backend/services/tasks/amazonProcessGuide.js');
 const d=contracts.definition({...fresh('BUY_BOX_RECOVERY','Buy Box recovery'),activities:processGuide('BUY_BOX_RECOVERY').activities}).value;
 const state=await setup(page,{versions:[version('v1','canonical',1,d)]});
 await page.goto('/tasks/templates/canonical?version=v1');
 await editor(page).getByRole('button',{name:/Work settings/}).click();
 const settings=page.getByTestId('simple-work-settings');
 await expect(settings).toBeVisible();
 await expect(editor(page).locator('.cts-simple-tabs')).toHaveCount(0);
 await expect(settings.getByRole('button',{name:'Apply standard settings'})).toBeDisabled();
 await settings.getByRole('combobox',{name:'Working calendar',exact:true}).click();
 await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Approved business calendar'}).click();
 await settings.getByLabel('Time to finish (minutes)',{exact:true}).fill('45');
 await settings.getByRole('button',{name:'Apply standard settings'}).click();
 expect(state.writes).toEqual([]);
 await editor(page).getByRole('button',{name:'Save template',exact:true}).click();
 await expect.poll(()=>state.versions[0].readiness.policyComplete).toBe(true);
 await editor(page).getByRole('button',{name:/Review & history/}).click();
 await expect(editor(page).getByText('Work settings ready',{exact:true})).toBeVisible();
 await expect(editor(page).getByText('Live Buy Box recovery is not connected',{exact:true})).toBeVisible();
 await editor(page).getByRole('button',{name:'Publish template',exact:true}).click();
 await expect(editor(page).getByRole('button',{name:'Assign this template',exact:true})).toBeEnabled();
 const command=state.writes.find(w=>w.path.endsWith('/publish'));
 expect(command.body).toMatchObject({requestId:expect.any(String),expectedRevision:1});
 expect(command.body.verification).toBeUndefined();
 expect(state.writes.filter(w=>w.path.endsWith('/publish'))).toHaveLength(1);
 expect(state.writes.some(w=>/\/instances|\/occurrences|\/schedules/.test(w.path))).toBe(false);
});
