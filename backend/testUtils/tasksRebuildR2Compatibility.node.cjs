'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const canonical = require('../services/tasks/canonicalContracts');

const filename = path.resolve(__dirname, '../services/pems/replacementFoundation.js');
const entry = new Module(filename);
const realRequire = Module.createRequire(filename);
entry.require = name => name === '../taskRuntimeControl' ? { assertAllowed: async () => {} } : realRequire(name);
entry._compile(fs.readFileSync(filename, 'utf8'), filename);
const foundation = entry.exports;

const legacyDefinition = () => ({ name: 'Historical workflow', viewKey: 'STANDARD_V1', marketplace: 'amazon.in', assigneeIds: ['worker'], reviewerId: 'reviewer', slaHours: 8,
  workflow: { schemaVersion: '2.0', phases: [{ key: 'check', title: 'Check', activities: [{ key: 'verify', title: 'Verify', instructions: 'Inspect evidence', type: 'CHECKLIST', required: true, evidenceRequired: false, validatorKey: 'BOOLEAN_CONFIRMED', fields: [{ key: 'done', label: 'Done', type: 'boolean', required: true }] }] }] } });
const canonicalDefinition = () => canonical.definition({ schemaVersion: 1, profileKey: 'TOP_ASIN_MONITORING', name: 'Canonical draft', priority: 'P1', source: null, policy: {} });

function enable(t) {
  const names = ['NODE_ENV', 'PEMS_REPLACEMENT_FOUNDATION_ENABLED', 'PEMS_PIN_VIEW_SNAPSHOTS', 'PEMS_STRICT_ACTIVITY_GATES', 'PEMS_V2_EXECUTION_ENABLED'];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  names.forEach(name => { process.env[name] = name === 'NODE_ENV' ? 'test' : 'true'; });
  t.after(() => names.forEach(name => { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }));
}

function harness({ bound = false, version } = {}) {
  const queries = [], state = { commits: 0, rollbacks: 0 };
  function request() {
    const inputs = {};
    return { input(name, type, value) { inputs[name] = value; return this; }, async query(statement) {
      queries.push({ statement, inputs });
      if (statement.includes('JOIN dbo.Roles')) return { recordset: [{ Id: 'admin', IsActive: true, RoleActive: true }] };
      if (statement.includes('SELECT Id,Name,IsActive')) return { recordset: [{ Id: 'template-a', IsActive: false, AutoAssign: false, RetiredAt: null }] };
      if (statement.includes("OBJECT_ID(N'dbo.PemsTaskTemplateProfiles'")) return { recordset: bound ? [{ ProfileKey: 'TOP_ASIN_MONITORING' }] : [] };
      if (statement.includes('SELECT TOP(1) Id')) return { recordset: [{ Id: 'historical-version' }] };
      if (statement.includes('SELECT ISNULL(MAX(VersionNumber)')) return { recordset: [{ n: 2 }] };
      if (statement.startsWith('INSERT dbo.PemsTaskTemplateVersions')) return { recordset: [], rowsAffected: [1] };
      if (statement.startsWith('SELECT * FROM dbo.PemsTaskTemplateVersions')) return { recordset: version ? [version] : [] };
      throw new Error('Unexpected SQL boundary in compatibility test: ' + statement.slice(0, 120));
    } };
  }
  class Transaction {
    async begin() {}
    async commit() { state.commits++; }
    async rollback() { state.rollbacks++; }
    request() { return request(); }
  }
  const sql = { Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 4 }, MAX: -1, Int: 'int', VarChar: () => 'varchar', NVarChar: () => 'nvarchar', Char: () => 'char' };
  const service = foundation.makeFoundation({ sql, getPool: async () => ({}), generateId: () => 'new-version',
    resolveAccessProfile: async () => ({ permissions: ['tasks_manage'], role: 'admin' }),
    security: { assertGlobal() {} }, explicitSeller() {} });
  return { service, queries, state };
}

test('all old mutation paths reject a canonically bound template before any version write or task admission', async t => {
  enable(t);
  const { service, queries, state } = harness({ bound: true });
  const base = { templateId: 'template-a', actorId: 'admin', versionId: 'version-a', expectedRevision: 0, definition: legacyDefinition() };
  for (const [method, args] of [
    ['createDraft', base], ['createStudioDraft', base], ['updateDraft', base], ['publishVersion', base],
    ['admitOccurrence', { ...base, assigneeId: 'worker', occurrenceAtUtc: '2026-12-02T10:00:00.000Z' }],
  ]) await assert.rejects(service[method](args), { code: 'TASKS_CANONICAL_API_REQUIRED', status: 409 });
  assert.equal(state.commits, 0);
  assert.equal(state.rollbacks, 5);
  assert.equal(queries.filter(({ statement }) => /\b(?:INSERT|UPDATE|DELETE)\b/.test(statement)).length, 0);
  assert.equal(queries.filter(({ statement }) => statement.includes("OBJECT_ID(N'dbo.PemsTaskTemplateProfiles'")).length, 5);
});

test('an unbound historical template keeps the existing draft lifecycle', async t => {
  enable(t);
  const { service, queries, state } = harness();
  const result = await service.createDraft({ templateId: 'template-a', actorId: 'admin', definition: legacyDefinition() });
  assert.equal(result.id, 'new-version');
  assert.equal(result.status, 'DRAFT');
  assert.equal(result.version, 2);
  assert.equal(state.commits, 1);
  const guard = queries.find(({ statement }) => statement.includes("OBJECT_ID(N'dbo.PemsTaskTemplateProfiles'"));
  assert.match(guard.statement, /EXEC sys\.sp_executesql/);
  assert.equal(guard.inputs.tid, 'template-a');
  assert.equal(queries.filter(({ statement }) => statement.startsWith('INSERT dbo.PemsTaskTemplateVersions')).length, 1);
});

test('old Studio rejects canonical stored definitions with or without additive discriminator columns', async t => {
  enable(t);
  const canonicalVersion = canonicalDefinition();
  for (const discriminator of [{}, { ContractSchemaVersion: 1, ProfileKey: 'TOP_ASIN_MONITORING' }]) {
    const { service } = harness({ version: { Id: 'version-a', TemplateId: 'template-a', Status: 'DRAFT', Revision: 0, VersionNumber: 1, DefinitionJson: canonicalVersion.json, DefinitionHash: canonicalVersion.hash, ...discriminator } });
    await assert.rejects(service.getStudioVersion({ templateId: 'template-a', versionId: 'version-a', actorId: 'admin' }), { code: 'TASKS_CANONICAL_API_REQUIRED', status: 409 });
  }
  assert.throws(() => foundation.definition(canonicalVersion.value), { code: 'TASKS_CANONICAL_API_REQUIRED', status: 409 });
});

test('existing version reads remain available after a template receives a canonical binding', async t => {
  enable(t);
  const historical = foundation.definition(legacyDefinition());
  const { service, queries } = harness({ bound: true, version: { Id: 'version-a', TemplateId: 'template-a', Status: 'PUBLISHED', Revision: 0, VersionNumber: 1, DefinitionJson: historical.json, DefinitionHash: historical.hash, ContractSchemaVersion: null, ProfileKey: null } });
  const result = await service.getStudioVersion({ templateId: 'template-a', versionId: 'version-a', actorId: 'admin' });
  assert.equal(result.status, 'PUBLISHED');
  assert.equal(result.definition.viewKey, 'STANDARD_V1');
  assert.equal(queries.filter(({ statement }) => statement.includes("OBJECT_ID(N'dbo.PemsTaskTemplateProfiles'")).length, 0);
});
