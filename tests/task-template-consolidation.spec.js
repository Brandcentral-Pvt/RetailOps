import { test, expect } from '@playwright/test';

// Real application routes with synthetic API fixtures. These tests exercise
// template dispatch and editor behavior without a database or production data.
const actor = { Id: 'manager', _id: 'manager', email: 'manager@example.test', firstName: 'Task', lastName: 'Manager', role: { name: 'super_admin' }, permissions: ['tasks_view', 'tasks_manage', 'tasks_execute', 'tasks_approve'] };
const definition = name => ({ name, description: 'Synthetic template for browser validation', viewKey: 'STANDARD_V1', marketplace: 'amazon.in', assigneeIds: ['employee'], reviewerId: 'reviewer', slaHours: 24, schedule: { frequency: 'MANUAL', timeZone: 'Asia/Kolkata' }, workflow: { schemaVersion: '2.0', phases: [{ key: 'checks', title: 'Checks', activities: [{ key: 'confirmed', title: 'Confirm status', instructions: 'Record the result.', type: 'CHECKLIST', required: true, evidenceRequired: false, validatorKey: 'BOOLEAN_CONFIRMED', fields: [{ key: 'checked', type: 'boolean', label: 'Confirmed', required: true }] }] }] } });
const legacy = { Id: 'legacy', Name: 'Existing daily workflow', TaskCode: 'DLY-TEST', Description: 'Existing workflow fixture', Category: 'GENERAL', Department: 'Operations', Priority: 'MEDIUM', Frequency: 'DAILY', IsActive: true, AutoAssign: false, SLAHours: 24, TATHours: 12, DefaultTarget: 1, TargetType: 'COUNT', ReviewRequired: true, isReplacement: false, Activities: [], Tags: [], SubTaskDefinitions: [], analytics: {}, assignmentRules: null };

async function setup(page, options = {}) {
  const state = { enabled: options.enabled ?? true, statusError: options.statusError ?? false, writes: [], versionReads: [], legacyReads: [], identityReads: [], ...options };
  const versions = [
    { id: 'v2', templateId: 'versioned', version: 2, revision: 1, status: 'DRAFT', hash: 'saved-hash', retiredAt: null, name: 'Editable version', viewKey: 'STANDARD_V1', definition: definition('Editable version') },
    { id: 'v1', templateId: 'versioned', version: 1, revision: 1, status: 'PUBLISHED', hash: 'saved-hash', retiredAt: null, name: 'Published original', viewKey: 'STANDARD_V1', publishedAt: '2026-12-01T06:00:00Z', definition: definition('Published original') },
  ];
  await page.addInitScript(current => {
    localStorage.setItem('authToken', 'synthetic-browser-test');
    localStorage.setItem('user', JSON.stringify(current));
    localStorage.setItem('retailops_onboarding_complete', 'true');
  }, actor);
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
    const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (method !== 'GET') state.writes.push({ path, method, body: route.request().postDataJSON() });
    if (path === '/api/auth/me') return send({ success: true, data: actor });
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if (path === '/api/pems/r14/operations/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{enabled:false,legacyMode:'COMPATIBLE'}})});
    if (path === '/api/pems/core/status') return send({ success: true, data: { enabled: true, importReady: true, runtimeEnabled: false, publicationReady: false, executionReady: false } });
    if (path === '/api/pems/core/profiles') return send({ success: true, data: { profiles: [] } });
    if (path === '/api/pems/core/versions') return send({ success: true, data: { versions: [], pagination: { page: 1, limit: 25, total: 0 } } });
    const canonicalIdentity = path.match(/^\/api\/pems\/core\/templates\/([^/]+)$/);
    if (canonicalIdentity) {
      const row = versions.find(item => item.templateId === canonicalIdentity[1]);
      state.identityReads.push({ templateId: canonicalIdentity[1], versionId: url.searchParams.get('versionId') });
      return send({ success: true, data: { id: canonicalIdentity[1], isCanonical: false,
        canonicalProfileKey: state.canonicalBoundHistorical && row ? 'MANAGEMENT_REQUEST' : null,
        latestCanonicalVersionId: state.canonicalBoundHistorical && row ? 'canonical-v3' : null,
        isReplacement: Boolean(row), latestVersionId: row?.id || null } });
    }
    if (path === '/api/pems/replacement/studio/status') return state.statusError ? send({ success: false, error: 'Synthetic availability outage' }, 503) : send({ success: true, data: { enabled: state.enabled, executionEnabled: state.enabled } });
    if (path === '/api/pems/replacement/studio/versions') {
      if (state.failVersions) return send({ success: false, error: 'Synthetic version library outage' }, 503);
      const rows = versions.filter(row => !url.searchParams.get('templateId') || row.templateId === url.searchParams.get('templateId'));
      return send({ success: true, data: { versions: rows, pagination: { page: 1, limit: 20, total: rows.length } } });
    }
    const versionMatch = path.match(/^\/api\/pems\/replacement\/studio\/templates\/([^/]+)\/versions\/([^/]+)(\/publish)?$/);
    if (versionMatch) {
      const row = versions.find(item => item.templateId === versionMatch[1] && item.id === versionMatch[2]);
      if (!row) return send({ success: false, error: 'Version not found', code: 'TASK_VERSION_NOT_FOUND' }, 404);
      if (method === 'PUT') {
        if (state.denySave) return send({ success: false, error: 'Current template access was revoked', code: 'TASK_ACCESS_DENIED' }, 403);
        if (state.holdSave) await new Promise(resolve => { state.releaseSave = resolve; });
        row.definition = route.request().postDataJSON().definition; row.name = row.definition.name; row.revision += 1;
      }
      if (versionMatch[3]) row.status = 'PUBLISHED';
      if (method === 'GET') state.versionReads.push({ templateId: versionMatch[1], versionId: versionMatch[2] });
      return send({ success: true, data: row });
    }
    if (path === '/api/pems/replacement/studio/drafts') {
      const body = route.request().postDataJSON();
      const row = { id: 'v3', templateId: body.templateId || 'cloned', version: body.templateId ? 3 : 1, revision: 0, status: 'DRAFT', hash: 'saved-hash', retiredAt: null, name: body.definition.name, viewKey: body.definition.viewKey, definition: body.definition };
      versions.unshift(row);
      if (state.failLibraryAfterDraft) state.failVersions = true;
      return send({ success: true, data: row });
    }
    if (path === '/api/pems/replacement/studio/preview') {
      const value = route.request().postDataJSON().definition;
      return send({ success: true, data: { definition: value, hash: 'saved-hash', publishable: true, scope: { assigneeCount: 1, portfolioCount: 1 }, plan: { phases: value.workflow.phases } } });
    }
    const detailMatch = path.match(/^\/api\/pems\/templates\/([^/]+)\/detail$/);
    if (detailMatch) {
      state.legacyReads.push(detailMatch[1]);
      if (detailMatch[1] === 'legacy') return send({ success: true, data: legacy });
      const row = versions.find(item => item.templateId === detailMatch[1]);
      if (!row) return send({ success: false, error: 'Template not found' }, 404);
      return send({ success: true, data: { ...legacy, Id: row.templateId, Name: row.name, TaskCode: 'RPL-TEST', isReplacement: true, latestVersionId: row.id, latestVersionNumber: row.version, latestVersionStatus: row.status, IsActive: false } });
    }
    if (path === '/api/pems/templates/summary') return send({ success: true, data: { total: 1, active: 1, withSop: 0, scheduled: 0, automatic: 0 } });
    if (path === '/api/pems/templates/filters') return send({ success: true, data: { categories: ['GENERAL'], departments: ['Operations'] } });
    if (path === '/api/pems/templates') {
      const search = url.searchParams.get('search');
      if (state.holdSearch && search === 'slow') await new Promise(resolve => { state.releaseSearch = resolve; });
      const rows = search ? [{ ...legacy, Name: search === 'fast' ? 'Current filter result' : 'Obsolete filter result' }] : [legacy];
      return send({ success: true, templates: rows, pagination: { page: 1, limit: 25, total: 1 } });
    }
    if (path === '/api/pems/instances') return send({ success: true, instances: [], pagination: { page: 1, limit: 10, total: 0 } });
    if (path === '/api/pems/brand-managers') return send({ success: true, data: [{ Id: 'employee', FullName: 'Assigned Employee' }] });
    if (path === '/api/pems/reviewers') return send({ success: true, data: [{ Id: 'reviewer', FullName: 'Independent Reviewer' }] });
    return send({ success: true, data: [] });
  });
  return state;
}

// Ant Design includes its decorative icon names in these buttons' accessible names.
// Optional observed prefixes preserve exact action-label matching.
const studioName = page => page.locator('.ant-form-item').filter({ has: page.getByText('Template name', { exact: true }) }).locator('input');

test('explicit historical versioned destination retains one Studio creation entry and existing compatibility', async ({ page }) => {
  await setup(page);
  await page.goto('/tasks/templates?taskSystem=versioned');
  await expect(page.getByRole('tab', { name: 'Versioned templates', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: /^(?:plus )?New template$/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^(?:plus )?New existing template$/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^(?:plus )?New template$/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Task Template Studio');
  await expect(studioName(page)).toBeEditable();
  await expect(page.getByTestId('publish')).toHaveCount(0);
});

test('disabled Studio preserves existing templates and does not open a versioned editor', async ({ page }) => {
  await setup(page, { enabled: false });
  await page.goto('/tasks/templates?taskSystem=existing');
  await expect(page.getByRole('tab', { name: 'Existing templates', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: /^(?:plus )?New existing template$/ }).click();
  await expect(page.getByRole('dialog')).toContainText('New task template');
  await expect(page.getByTestId('publish')).toBeVisible();
  await expect(studioName(page)).toHaveCount(0);
});

test('Studio availability errors are visible and retry restores its primary destination', async ({ page }) => {
  const state = await setup(page, { statusError: true });
  await page.goto('/tasks/templates?taskSystem=versioned&new=1');
  await expect(page.getByText('Could not check Template Studio availability', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  state.statusError = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Task Template Studio');
});

test('published detail stays pinned and creates a new version from that definition', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates/versioned?version=v1');
  await expect(studioName(page)).toHaveValue('Published original');
  await expect(studioName(page)).toBeDisabled();
  await page.getByRole('button', { name: 'New version', exact: true }).click();
  await expect(studioName(page)).toBeEditable();
  await page.getByRole('button', { name: /^(?:save )?Save draft$/ }).click();
  await expect(page).toHaveURL(/\/tasks\/templates\/versioned\?version=v3$/);
  const create = state.writes.find(write => write.path.endsWith('/studio/drafts'));
  expect(create.body.templateId).toBe('versioned');
  expect(create.body.definition.name).toBe('Published original');
  expect(state.writes.some(write => /\/pems\/templates(?:\/|$)/.test(write.path))).toBe(false);
});

test('a pinned historical version inside a canonically bound template retains its historical reader', async ({ page }) => {
  const state = await setup(page, { canonicalBoundHistorical: true });
  await page.goto('/tasks/templates/versioned?version=v1');
  await expect(studioName(page)).toHaveValue('Published original');
  await expect(studioName(page)).toBeDisabled();
  await expect(page.getByTestId('canonical-editor')).toHaveCount(0);
  expect(state.identityReads).toContainEqual({ templateId: 'versioned', versionId: 'v1' });
  expect(state.versionReads).toContainEqual({ templateId: 'versioned', versionId: 'v1' });
  expect(state.writes).toEqual([]);
});

test('a replacement edit bookmark dispatches by server identity and saves only through Studio', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates?edit=versioned');
  await expect(page).toHaveURL(/\/tasks\/templates\/versioned\?version=v2&action=edit$/);
  await expect(studioName(page)).toHaveValue('Editable version');
  await studioName(page).fill('Revised version');
  await page.getByRole('button', { name: /^(?:save )?Save draft$/ }).click();
  await expect(page).toHaveURL(/\/tasks\/templates\/versioned\?version=v2$/);
  expect(state.writes.find(write => write.method === 'PUT')?.path).toBe('/api/pems/replacement/studio/templates/versioned/versions/v2');
  expect(state.writes.some(write => /\/pems\/templates(?:\/|$)/.test(write.path))).toBe(false);
  await expect(page.getByRole('button', { name: /^(?:check-circle )?Publish immutable version$/ })).toBeDisabled();
  await page.getByRole('button', { name: /^(?:eye )?Validate & preview$/ }).click();
  await page.getByRole('button', { name: /^(?:check-circle )?Publish immutable version$/ }).click();
  await expect(studioName(page)).toBeDisabled();
  const publish = state.writes.find(write => write.path.endsWith('/versions/v2/publish'));
  expect(publish.body.expectedRevision).toBe(2);
});

test('replacement clone creates a new identity and legacy clone keeps its compatible editor', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates?clone=versioned');
  await expect(studioName(page)).toHaveValue('Editable version (Copy)');
  await page.getByRole('button', { name: /^(?:save )?Save draft$/ }).click();
  await expect(page).toHaveURL(/\/tasks\/templates\/cloned\?version=v3$/);
  const create = state.writes.find(write => write.path.endsWith('/studio/drafts'));
  expect(create.body).not.toHaveProperty('templateId');
  await page.goto('/tasks/templates?clone=legacy');
  await expect(page.getByRole('dialog')).toContainText('New task template');
  await expect(page.getByLabel('Task name', { exact: true })).toHaveValue('Existing daily workflow (Copy)');
  await expect(studioName(page)).toHaveCount(0);
});

test('a forged version query never routes an existing template into Studio', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/tasks/templates/legacy?version=v1');
  await expect(page.getByRole('heading', { name: 'Existing daily workflow', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^(?:edit )?Edit$/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Edit template');
  await expect(page.getByLabel('Task name', { exact: true })).toHaveValue('Existing daily workflow');
  expect(state.versionReads).toEqual([]);
});

test('unavailable version detail fails visibly without opening a blank replacement or legacy editor', async ({ page }) => {
  await setup(page);
  await page.goto('/tasks/templates/versioned?version=missing');
  await expect(page.getByText('Version not found', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry loading this version', exact: true })).toBeVisible();
  await expect(studioName(page)).toHaveCount(0);
  await expect(page.getByTestId('publish')).toHaveCount(0);
});

test('template library and version detail remain within a mobile viewport', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.goto('/tasks/templates?taskSystem=versioned');
  await expect(page.getByRole('button', { name: /^(?:plus )?New template$/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.screenshot({ path: testInfo.outputPath('template-library-mobile.png'), fullPage: true });
  await page.goto('/tasks/templates/versioned?version=v1');
  await expect(studioName(page)).toHaveValue('Published original');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.screenshot({ path: testInfo.outputPath('template-version-mobile.png'), fullPage: true });
});

test('a delayed save cannot navigate back after leaving the template editor', async ({ page }) => {
  const state = await setup(page, { holdSave: true });
  await page.goto('/tasks/templates/versioned?version=v2');
  await studioName(page).fill('Delayed saved version');
  await page.getByRole('button', { name: /^(?:save )?Save draft$/ }).click();
  await expect.poll(() => typeof state.releaseSave).toBe('function');
  await page.getByRole('navigation', { name: 'Tasks sections' }).getByRole('link', { name: 'Task Templates', exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/templates$/);
  const completed = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith('/versions/v2'));
  state.releaseSave();
  await completed;
  await expect(page.getByTestId('canonical-library')).toBeVisible();
  await expect(page).toHaveURL(/\/tasks\/templates$/);
});

test('confirmed access revocation removes the selected template definition', async ({ page }) => {
  await setup(page, { denySave: true });
  await page.goto('/tasks/templates/versioned?version=v2');
  await studioName(page).fill('Private draft change');
  await page.getByRole('button', { name: /^(?:save )?Save draft$/ }).click();
  await expect(page.getByText('Your access to this template is no longer available.', { exact: true })).toBeVisible();
  await expect(studioName(page)).toHaveCount(0);
  await expect(page.getByText('Editable version', { exact: true })).toHaveCount(0);
});

test('a committed new version keeps its canonical URL when the following library read fails', async ({ page }) => {
  await setup(page, { failLibraryAfterDraft: true });
  await page.goto('/tasks/templates/versioned?version=v1');
  await page.getByRole('button', { name: 'New version', exact: true }).click();
  await page.getByRole('button', { name: /^(?:save )?Save draft$/ }).click();
  await expect(page).toHaveURL(/\/tasks\/templates\/versioned\?version=v3$/);
  await expect(page.getByText('Synthetic version library outage', { exact: true })).toBeVisible();
});

test('an older existing-template search cannot replace a newer filter result', async ({ page }) => {
  const state = await setup(page, { enabled: false, holdSearch: true });
  await page.goto('/tasks/templates?taskSystem=existing');
  const search = page.getByPlaceholder('Search by task name, code or description');
  await search.fill('slow');
  await expect.poll(() => typeof state.releaseSearch).toBe('function');
  await search.fill('fast');
  await expect(page.getByRole('heading', { name: 'Current filter result', exact: true })).toBeVisible();
  const completed = page.waitForResponse(response => new URL(response.url()).searchParams.get('search') === 'slow');
  state.releaseSearch();
  await completed;
  await expect(page.getByRole('heading', { name: 'Current filter result', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Obsolete filter result', exact: true })).toHaveCount(0);
});
