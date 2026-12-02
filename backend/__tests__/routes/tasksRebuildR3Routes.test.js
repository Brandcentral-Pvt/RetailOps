'use strict';

const express = require('express');
const request = require('supertest');
jest.mock('../../services/tasks/coreService', () => ({}));
jest.mock('../../middleware/auth', () => ({ auth: (req, res, next) => next(),
  requirePermission: () => (req, res, next) => next() }));
const { makeRouter } = require('../../routes/pems/coreRoutes');

const methods = ['status', 'getStudioOptions', 'listProfiles', 'validateDefinition', 'listVersions',
  'createDraft', 'updateDraft', 'getVersion', 'getTemplateIdentity', 'bindAlias', 'resolveAlias',
  'recordOccurrence', 'putItem', 'listItems', 'requestHandoff', 'transitionHandoff', 'listHandoffs',
  'previewWorkbook', 'importWorkbook', 'getImport', 'getVersionSource'];
const core = Object.fromEntries(methods.map(method => [method, jest.fn()]));
let actor;
const auth = (req, res, next) => {
  if (!actor) return res.status(401).json({ success: false });
  req.user = actor; next();
};
const requirePermission = name => (req, res, next) => {
  if (!req.user.permissions.includes('*') && !req.user.permissions.includes(name)) return res.status(403).json({ success: false });
  next();
};
const app = express();
app.use(express.json());
app.use('/api/pems/core', makeRouter({ core, auth, requirePermission }));
const base = '/api/pems/core';
const fileName = 'trainer.xlsx';
// The route transports opaque bytes. The parser's format/content checks run in
// the real service and its separate contract/SQL suites.
const buffer = Buffer.from('PK\x03\x04route-transport-fixture');
const upload = call => call.attach('file', buffer, { filename: fileName,
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const previewHash = 'a'.repeat(64);
const commit = () => request(app).post(base + '/imports/commit')
  .field('requestId', 'import_1').field('expectedRevision', '0').field('previewHash', previewHash);

beforeEach(() => {
  jest.resetAllMocks();
  actor = { Id: 'current-admin', permissions: ['tasks_manage'] };
  for (const method of methods) core[method].mockResolvedValue({ id: 'result_1' });
});

test('import preview, commit, source history and Studio options require authentication and manage permission', async () => {
  for (const current of [null, { Id: 'worker', permissions: ['tasks_view', 'tasks_execute'] }]) {
    actor = current;
    const status = current ? 403 : 401;
    expect((await upload(request(app).post(base + '/imports/preview'))).status).toBe(status);
    expect((await upload(commit())).status).toBe(status);
    for (const path of ['/imports/import_1', '/templates/template_1/versions/version_1/source', '/templates/template_1', '/options']) {
      expect((await request(app).get(base + path)).status).toBe(status);
    }
  }
  for (const method of methods) expect(core[method]).not.toHaveBeenCalled();
});

test('preview passes the exact uploaded bytes and authenticated identity without creating an import', async () => {
  const response = await upload(request(app).post(base + '/imports/preview'));
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).toEqual({ success: true, data: { id: 'result_1' } });
  expect(core.previewWorkbook).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'current-admin', fileName, buffer }));
  expect(core.importWorkbook).not.toHaveBeenCalled();
});

test('commit retains the reviewed preview hash and converts the multipart revision explicitly', async () => {
  const response = await upload(commit());
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(core.importWorkbook).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'current-admin', fileName, buffer,
    requestId: 'import_1', expectedRevision: 0, previewHash }));
});

test('explicit report mappings remain data and are parsed without replacing authenticated authority', async () => {
  const profileMappings = [{ groupKey: 'b'.repeat(64), profileKey: 'ADS_WALLET_REPORT' }];
  const response = await upload(request(app).post(base + '/imports/preview').field('profileMappings', JSON.stringify(profileMappings)));
  expect(response.status).toBe(200);
  expect(core.previewWorkbook).toHaveBeenCalledWith({ actorId: 'current-admin', fileName, buffer, profileMappings });
});

test('an oversized upload is rejected before workbook service execution', async () => {
  const response = await request(app).post(base + '/imports/preview')
    .attach('file', Buffer.alloc(2 * 1024 * 1024 + 1), { filename: fileName,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  expect(response.status).toBe(400);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(core.previewWorkbook).not.toHaveBeenCalled();
});

test('multipart identity overrides and unknown fields never reach the import service', async () => {
  for (const field of ['actorId', 'createdBy', 'templateId', 'executionEnabled', 'fileName']) {
    expect((await upload(request(app).post(base + '/imports/preview').field(field, 'untrusted'))).status).toBe(400);
    expect((await upload(commit().field(field, 'untrusted'))).status).toBe(400);
  }
  expect(core.previewWorkbook).not.toHaveBeenCalled();
  expect(core.importWorkbook).not.toHaveBeenCalled();
});

test('missing files, multiple files and invalid mapping JSON are rejected before parsing', async () => {
  expect((await request(app).post(base + '/imports/preview')).status).toBe(400);
  expect((await commit()).status).toBe(400);
  expect((await upload(request(app).post(base + '/imports/preview').field('profileMappings', '{invalid-json'))).status).toBe(400);
  expect((await upload(upload(request(app).post(base + '/imports/preview')))).status).toBe(400);
  expect(core.previewWorkbook).not.toHaveBeenCalled();
  expect(core.importWorkbook).not.toHaveBeenCalled();
});

test('multipart duplicate command fields and noncanonical revisions cannot become a different command', async () => {
  expect((await upload(commit().field('requestId', 'other-request'))).status).toBe(400);
  for (const value of ['-1', '0.0', '1e0', 'zero', '']) {
    expect((await upload(request(app).post(base + '/imports/commit')
      .field('requestId', 'import_1').field('expectedRevision', value).field('previewHash', previewHash))).status).toBe(400);
  }
  expect(core.importWorkbook).not.toHaveBeenCalled();
});

test('import and source history identities come from the path and reject injected query identity', async () => {
  expect((await request(app).get(base + '/imports/import_1')).status).toBe(200);
  expect(core.getImport).toHaveBeenCalledWith({ actorId: 'current-admin', importId: 'import_1' });
  expect((await request(app).get(base + '/templates/template_1/versions/version_1/source')).status).toBe(200);
  expect(core.getVersionSource).toHaveBeenCalledWith({ actorId: 'current-admin', templateId: 'template_1', versionId: 'version_1' });
  expect((await request(app).get(base + '/templates/template_1')).status).toBe(200);
  expect(core.getTemplateIdentity).toHaveBeenCalledWith({ actorId: 'current-admin', templateId: 'template_1' });
  expect((await request(app).get(base + '/templates/template_1?versionId=version_1')).status).toBe(200);
  expect(core.getTemplateIdentity).toHaveBeenCalledWith({ actorId: 'current-admin', templateId: 'template_1', versionId: 'version_1' });
  expect((await request(app).get(base + '/options')).status).toBe(200);
  expect(core.getStudioOptions).toHaveBeenCalledWith({ actorId: 'current-admin', page: 1, limit: 100 });
  for (const path of ['/imports/import_1?actorId=another-user',
    '/templates/template_1/versions/version_1/source?versionId=other-version',
    '/templates/template_1?versionId=version_1&actorId=another-user', '/options?role=admin']) {
    expect((await request(app).get(base + path)).status).toBe(400);
  }
});

test.each([[400, 'TASKS_WORKBOOK_INVALID'], [403, 'TASK_FOUNDATION_FORBIDDEN'],
  [404, 'TASKS_CORE_NOT_FOUND'], [409, 'TASKS_CORE_CONFLICT'], [409, 'TASKS_CORE_DISABLED'],
  [410, 'TASKS_RETIRED'], [503, 'TASKS_CORE_SCHEMA_UNAVAILABLE']])(
  'private import errors preserve safe status %i and code %s', async (status, code) => {
    core.importWorkbook.mockRejectedValue(Object.assign(new Error('Workbook import is unavailable.'), { status, code }));
    const response = await upload(commit());
    expect(response.status).toBe(status);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body).toEqual({ success: false, error: 'Workbook import is unavailable.', code });
  });

test('unclassified parser or SQL errors are sanitized and cannot claim a committed import', async () => {
  core.importWorkbook.mockRejectedValue(new Error('Private SQL connection, uploaded cells and credentials'));
  const response = await upload(commit());
  expect(response.status).toBe(500);
  expect(response.body.success).toBe(false);
  expect(response.body.error).not.toMatch(/connection|uploaded|credentials|SQL/);
  expect(response.body.data).toBeUndefined();
});
