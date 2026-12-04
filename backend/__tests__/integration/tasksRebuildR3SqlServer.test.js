'use strict';

// The transport points at a disposable SQL Server. Current identity, scope,
// workbook parsing, receipts, persistence and database guards remain real.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
let mockPool;
jest.mock('../../database/db', () => ({
  sql: require(process.env.PEMS_TEST_MSSQL_MODULE || 'mssql'),
  getPool: async () => mockPool,
  generateId: () => require('node:crypto').randomUUID().replace(/-/g, '').slice(0, 24),
  withTransaction: async callback => {
    const sql = require(process.env.PEMS_TEST_MSSQL_MODULE || 'mssql');
    const transaction = new sql.Transaction(mockPool);
    await transaction.begin();
    try { const result = await callback(transaction); await transaction.commit(); return result; }
    catch (error) { await transaction.rollback().catch(() => {}); throw error; }
  },
}));
jest.mock('../../utils/logger', () => ({ info() {}, warn() {}, error() {}, debug() {} }));
jest.mock('../../services/eventBus', () => ({ emit() {}, on() {}, EVENTS: {} }));
jest.mock('../../services/pems/eventStore', () => ({ append: async () => {}, EVENT_TYPES: {} }));

const sql = require(process.env.PEMS_TEST_MSSQL_MODULE || 'mssql');
const core = require('../../services/tasks/coreService');
const foundation = require('../../services/pems/replacementFoundation');
const { workbook } = require('../../testUtils/fixtures/tasksRebuildR3Workbook.cjs');
const { LIMITS } = require('../../services/tasks/workbookReader');
const { makeControl } = require('../../services/taskRuntimeControl');
const migrationNames = [
  '115_tasks_replacement_foundation', '116_tasks_replacement_studio',
  '117_tasks_replacement_execution', '118_tasks_buy_box_workspace',
  '119_tasks_replacement_review', '120_tasks_runtime_control',
  '121_tasks_canonical_contracts',
  '122_tasks_workbook_import',
];
const migrations = migrationNames.map(name => require('../../migrations/' + name));
const suite = process.env.TASKS_STUDIO_SQL_SMOKE === '1' ? describe : describe.skip;

async function connect(database) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const pool = new sql.ConnectionPool({ server: '127.0.0.1', user: 'sa',
      password: process.env.PEMS_TEST_SQLSERVER_PASSWORD, database,
      options: { encrypt: false, trustServerCertificate: true },
      connectionTimeout: 4000, requestTimeout: 30000 });
    try { await pool.connect(); return pool; }
    catch (error) {
      await pool.close().catch(() => {});
      if (attempt === 39) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}
const query = (statement, values = {}) => {
  const request = mockPool.request();
  for (const [key, value] of Object.entries(values)) request.input(key, value);
  return request.query(statement);
};
const rows = async (statement, values) => (await query(statement, values)).recordset;
async function rejectsSql(promise, expected) {
  let failure;
  try { await promise; } catch (error) { failure = error; }
  if (!failure) throw new Error('Expected SQL error [' + expected.join(', ') + '], but the statement succeeded.');
  const numbers = [failure, ...(failure.precedingErrors || []), failure.originalError?.info]
    .map(error => error?.number).filter(number => number !== undefined);
  if (!numbers.some(number => expected.includes(number))) throw new Error('Expected SQL error [' + expected.join(', ')
    + '], received [' + numbers.join(', ') + ']: ' + failure.message, { cause: failure });
}
const legacyDefinition = () => ({ name: 'R3 historical published workflow fixture',
  viewKey: 'STANDARD_V1', marketplace: 'amazon.in', assigneeIds: ['worker'],
  reviewerId: 'reviewer', slaHours: 8,
  workflow: { schemaVersion: '2.0', phases: [{ key: 'check', title: 'Check',
    activities: [{ key: 'verify', title: 'Verify', instructions: 'Inspect evidence',
      type: 'CHECKLIST', required: true, evidenceRequired: false,
      validatorKey: 'BOOLEAN_CONFIRMED',
      fields: [{ key: 'done', label: 'Done', type: 'boolean', required: true }] }] }] } });

suite('R3 draft Studio and workbook imports on disposable SQL Server', () => {
  jest.setTimeout(240000);
  let master, database, controls, historicalVersion, originalBuffer, initialPreview, initialImport;
  let originalVersions, historicalBytes;
  const fileName = 'trainer.xlsx';
  const originalQuery = sql.Request.prototype.query;
  const flags = ['NODE_ENV', 'TASKS_CANONICAL_CORE_ENABLED', 'TASKS_TEMPLATE_STUDIO_ENABLED', 'TASKS_RUNTIME_CONTROL_ENABLED',
    'PEMS_REPLACEMENT_FOUNDATION_ENABLED', 'PEMS_PIN_VIEW_SNAPSHOTS',
    'PEMS_STRICT_ACTIVITY_GATES', 'PEMS_V2_EXECUTION_ENABLED'];
  const originalFlags = Object.fromEntries(flags.map(name => [name, process.env[name]]));

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    for (const name of flags.filter(name => name !== 'NODE_ENV')) process.env[name] = 'true';
    sql.Request.prototype.query = async function (statement, ...args) {
      const caller = new Error('R3 SQL fixture call site').stack;
      try { return await originalQuery.call(this, statement, ...args); }
      catch (error) { error.stack += '\nSQL fixture statement: ' + String(statement).slice(0, 1800) + '\n' + caller; throw error; }
    };
    database = 'TasksStudio_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    master = await connect('master');
    await master.request().query('CREATE DATABASE [' + database + ']');
    mockPool = await connect(database);
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
    await query(fs.readFileSync(path.join(__dirname, '../fixtures/tasksReplacementPhase1.sql'), 'utf8'));
    for (const migration of migrations) { await migration.up(mockPool, sql); await migration.up(mockPool, sql); }
    await query(`CREATE TABLE dbo.SchemaMigrations (
      Id varchar(50) PRIMARY KEY, Name nvarchar(200) NOT NULL,
      AppliedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());
      CREATE UNIQUE INDEX UX_SchemaMigrations_Name ON dbo.SchemaMigrations(Name);`);
    for (const name of migrationNames) await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)',
      { id: name.slice(0, 3), name: name + '.js' });
    controls = makeControl({ sql, getPool: async () => mockPool, isEnabled: () => true });
    historicalVersion = await foundation.createDraft({ templateId: 'new', actorId: 'admin', definition: legacyDefinition() });
    await foundation.publishVersion({ templateId: 'new', versionId: historicalVersion.id, actorId: 'admin', expectedRevision: 0 });
    historicalBytes = (await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: historicalVersion.id }))[0];
    await query(`INSERT dbo.Permissions(Id,Name) VALUES('manage','tasks_manage'),('market-ajio','marketplace_ajio');
      INSERT dbo.Roles(Id,Name,DisplayName,IsActive) VALUES('operator-role','admin','Scoped operator fixture',1);
      INSERT dbo.RolePermissions(RoleId,PermissionId) VALUES('operator-role','manage'),('operator-role','view');
      INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin)
      VALUES('operator','operator-role',1,0,0);`);
    originalBuffer = await workbook();
    process.env.NODE_ENV = 'production';
    delete process.env.TASKS_TEMPLATE_STUDIO_ENABLED;
    delete process.env.TASKS_CANONICAL_CORE_ENABLED;
  });

  afterAll(async () => {
    sql.Request.prototype.query = originalQuery;
    for (const name of flags) {
      if (originalFlags[name] === undefined) delete process.env[name];
      else process.env[name] = originalFlags[name];
    }
    if (mockPool) await mockPool.close();
    if (master) {
      await master.request().query('ALTER DATABASE [' + database + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']').catch(() => {});
      await master.close();
    }
  });

  const runtimeCounts = async () => ({
    tasks: (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskInstances'))[0].n,
    occurrences: (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskOccurrenceIdentities'))[0].n,
    outbox: (await rows('SELECT COUNT(*) n FROM dbo.PemsReplacementOutbox'))[0].n,
  });
  const upload = (more = {}) => ({ actorId: 'admin', fileName, buffer: originalBuffer, ...more });
  const importCommand = (preview, requestId, more = {}) => ({ ...upload(more), requestId,
    expectedRevision: 0, previewHash: preview.previewHash });
  const profileMap = result => Object.fromEntries(result.profiles.map(profile => [profile.profileKey,
    { templateId: profile.templateId, versionId: profile.versionId }]));

  test('production permits default Studio governance while runtime admission remains disabled', async () => {
    expect(process.env.NODE_ENV).toBe('production');
    const status = await core.status({ actorId: 'admin' });
    expect(status).toMatchObject({ enabled: true, runtimeEnabled: false,
      importReady: true, executionReady: false, publicationReady: false });
    expect((await core.listProfiles({ actorId: 'admin' })).profiles).toHaveLength(14);
    process.env.TASKS_TEMPLATE_STUDIO_ENABLED = 'false';
    try { await expect(core.listProfiles({ actorId: 'admin' })).rejects.toMatchObject({ code: 'TASKS_CORE_DISABLED', status: 409 }); }
    finally { delete process.env.TASKS_TEMPLATE_STUDIO_ENABLED; }
    const draft = { schemaVersion: 1, profileKey: 'TOP_ASIN_MONITORING', name: 'Production review only',
      priority: 'P1', source: null, policy: {} };
    const validated = await core.validateDefinition({ actorId: 'admin', definition: draft });
    expect(validated.readiness).toMatchObject({ executionReady: false, publicationReady: false });
    process.env.TASKS_CANONICAL_CORE_ENABLED = 'true';
    try {
      await expect(core.recordOccurrence({ actorId: 'admin', requestId: 'production-admit', expectedRevision: 0,
        disposition: 'RESERVED', occurrence: { templateId: 'new', profileKey: 'TOP_ASIN_MONITORING',
          occurrenceKey: 'production-disabled', groupKey: 'worker', scheduledAtUtc: '2026-12-10T08:00:00.000Z' } }))
        .rejects.toMatchObject({ code: 'TASKS_CORE_DISABLED' });
      await expect(core.putItem({ actorId: 'worker', taskId: 'old', requestId: 'production-item', expectedRevision: 0,
        item: { kind: 'CATALOG_ITEM', sellerId: 's1', marketplace: 'amazon.in', sourceAccountId: 'fixture',
          identity: { catalogId: 'a1', signalCode: 'TOP_ASIN' }, attributes: { asinCode: 'B000000001' } } }))
        .rejects.toMatchObject({ code: 'TASKS_CORE_DISABLED' });
      await expect(core.requestHandoff({ actorId: 'worker', requestId: 'production-handoff', expectedRevision: 0,
        handoff: { taskId: 'old', itemId: null, requestedAction: 'Review the supplied evidence',
          recipient: { kind: 'INTERNAL', userId: 'worker' }, ownerId: 'worker',
          dueAtUtc: '2026-12-11T10:00:00.000Z', nextAction: 'Record the review outcome', reason: 'Production runtime stays disabled' } }))
        .rejects.toMatchObject({ code: 'TASKS_CORE_DISABLED' });
    } finally { delete process.env.TASKS_CANONICAL_CORE_ENABLED; }
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('workbook preview reconciles all source profiles without writing templates or runtime work', async () => {
    const before = await rows('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions');
    initialPreview = await core.previewWorkbook(upload());
    expect(initialPreview).toMatchObject({ canCommit: true,
      summary: { profileCount: 14, sourceTaskIdCount: 13, rowCount: 92 } });
    expect(initialPreview.file.sha256).toBe(crypto.createHash('sha256').update(originalBuffer).digest('hex'));
    expect(initialPreview.profiles).toHaveLength(14);
    expect(new Set(initialPreview.profiles.map(profile => profile.profileKey)).size).toBe(14);
    expect(initialPreview.profiles.every(profile => profile.readiness.executionReady === false
      && profile.readiness.publicationReady === false)).toBe(true);
    expect(new Set(initialPreview.profiles.map(profile => profile.definition.priority))).toEqual(new Set(['P1', 'P2', 'P3', 'P4']));
    for (const profile of initialPreview.profiles) {
      expect(Object.values(profile.definition.policy).every(value => value === null)).toBe(true);
      expect(profile.definition.source.sha256).toBe(initialPreview.file.sha256);
      expect(profile.sourceRows.length).toBeGreaterThan(0);
    }
    expect(await rows('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions')).toEqual(before);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('concurrent identical imports commit fourteen drafts once and return one durable receipt', async () => {
    const command = importCommand(initialPreview, 'initial-workbook-import');
    const pair = await Promise.all([core.importWorkbook(command), core.importWorkbook(command)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(pair.filter(result => result.replayed)).toHaveLength(1);
    initialImport = pair[0];
    expect(initialImport).toMatchObject({ createdCount: 14, unchangedCount: 0 });
    expect(initialImport.profiles.every(profile => profile.outcome === 'CREATED')).toBe(true);
    expect(new Set(initialImport.profiles.map(profile => profile.templateId)).size).toBe(14);
    originalVersions = await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE ContractSchemaVersion=1 ORDER BY Id');
    expect(originalVersions).toHaveLength(14);
    expect(originalVersions.every(version => version.Status === 'DRAFT' && version.Revision === 0)).toBe(true);
    expect((await rows(`SELECT COUNT(*) n FROM dbo.PemsTaskTemplates t JOIN dbo.PemsTaskTemplateProfiles p ON p.TemplateId=t.Id
      WHERE t.IsActive=1 OR t.AutoAssign=1 OR t.NextScheduledDate IS NOT NULL OR t.AssigneeRole IS NOT NULL
        OR t.SLAHours IS NOT NULL OR t.TATHours IS NOT NULL OR t.DefaultTarget IS NOT NULL`))[0].n).toBe(0);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
    expect((await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: historicalVersion.id }))[0]).toEqual(historicalBytes);
  });

  test('unchanged content and reordered workbook groups retain version and report identities', async () => {
    const samePreview = await core.previewWorkbook(upload());
    const same = await core.importWorkbook(importCommand(samePreview, 'unchanged-workbook-import'));
    expect(same).toMatchObject({ createdCount: 0, unchangedCount: 14 });
    expect(profileMap(same)).toEqual(profileMap(initialImport));
    const reorderedBuffer = await workbook({ reorderGroups: true });
    const reorderedUpload = { buffer: reorderedBuffer, fileName: 'reordered-trainer.xlsx' };
    const reorderedPreview = await core.previewWorkbook(upload(reorderedUpload));
    const reordered = await core.importWorkbook(importCommand(reorderedPreview, 'reordered-workbook-import', reorderedUpload));
    expect(reordered).toMatchObject({ createdCount: 0, unchangedCount: 14 });
    expect(profileMap(reordered)).toEqual(profileMap(initialImport));
    const reports = await rows("SELECT SourceTaskId,VariantKey,TemplateId,ProfileKey FROM dbo.PemsTaskSourceAliases WHERE SourceTaskId='DLY-0012' ORDER BY VariantKey");
    expect(reports).toHaveLength(2);
    expect(reports.map(report => report.VariantKey)).toEqual(['ADS_WALLET_REPORT', 'GMS_DAILY_REPORT']);
    expect(new Set(reports.map(report => report.TemplateId)).size).toBe(2);
    expect(await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE ContractSchemaVersion=1 ORDER BY Id')).toEqual(originalVersions);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('draft edits survive unchanged reimport and changed source creates a new version without rewriting history', async () => {
    const selected = initialImport.profiles.find(profile => profile.profileKey === 'TOP_ASIN_MONITORING');
    const original = await core.getVersion({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId });
    await core.updateDraft({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId,
      requestId: 'operator-draft-edit', expectedRevision: 0,
      definition: { ...original.definition, name: 'Explicitly edited by operations' } });
    const editedBytes = (await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: selected.versionId }))[0];
    const unchangedPreview = await core.previewWorkbook(upload());
    const unchanged = await core.importWorkbook(importCommand(unchangedPreview, 'unchanged-after-edit'));
    expect(unchanged).toMatchObject({ createdCount: 0, unchangedCount: 14 });
    expect(unchanged.profiles.find(profile => profile.profileKey === selected.profileKey))
      .toMatchObject({ versionId: selected.versionId, outcome: 'UNCHANGED', editedSinceImport: true });
    expect((await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: selected.versionId }))[0]).toEqual(editedBytes);
    const changedBuffer = await workbook({ mutateRows: source => { source[1][6] += '\nFixture source change: retain a named observation reference.'; } });
    const changedUpload = { buffer: changedBuffer };
    const changedPreview = await core.previewWorkbook(upload(changedUpload));
    const changed = await core.importWorkbook(importCommand(changedPreview, 'changed-workbook-import', changedUpload));
    expect(changed).toMatchObject({ createdCount: 1, unchangedCount: 13 });
    const replacement = changed.profiles.find(profile => profile.profileKey === selected.profileKey);
    expect(replacement.templateId).toBe(selected.templateId);
    expect(replacement.versionId).not.toBe(selected.versionId);
    expect(replacement.outcome).toBe('CREATED');
    expect((await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: selected.versionId }))[0]).toEqual(editedBytes);
    expect((await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: historicalVersion.id }))[0]).toEqual(historicalBytes);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('a legitimate added source row creates one new profile draft while retaining the original fourteen identities', async () => {
    const addedBuffer = await workbook({ mutateRows: source => {
      const extra = [...source[1]];
      extra[0] = '93'; extra[5] = 'Additional reviewed observation';
      extra[6] = 'Record the named observation and its supporting source reference.';
      const nextGroup = source.findIndex((row, index) => index > 1 && row[1] !== source[1][1]);
      source.splice(nextGroup, 0, extra);
    } });
    const data = { buffer: addedBuffer };
    const preview = await core.previewWorkbook(upload(data));
    expect(preview).toMatchObject({ canCommit: true, summary: { profileCount: 14, sourceTaskIdCount: 13, rowCount: 93 } });
    const result = await core.importWorkbook(importCommand(preview, 'added-source-row', data));
    expect(result).toMatchObject({ createdCount: 1, unchangedCount: 13 });
    expect(result.profiles.map(profile => profile.templateId).sort()).toEqual(initialImport.profiles.map(profile => profile.templateId).sort());
    expect((await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: historicalVersion.id }))[0]).toEqual(historicalBytes);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('a stale preview cannot overwrite a draft edited after source review', async () => {
    const data = { buffer: await workbook({ mutateRows: source => {
      source.find(row => row[1] === 'DLY-002')[6] += '\nStale-preview fixture: capture the observation account.';
    } }) };
    const preview = await core.previewWorkbook(upload(data));
    const target = initialImport.profiles.find(profile => profile.profileKey === 'BUY_BOX_RECOVERY');
    const version = await core.getVersion({ actorId: 'admin', templateId: target.templateId, versionId: target.versionId });
    await core.updateDraft({ actorId: 'admin', templateId: target.templateId, versionId: target.versionId,
      requestId: 'edit-after-source-preview', expectedRevision: version.revision,
      definition: { ...version.definition, description: 'An authorized editor changed this draft after the preview.' } });
    await expect(core.importWorkbook(importCommand(preview, 'stale-source-preview', data)))
      .rejects.toMatchObject({ code: 'TASKS_WORKBOOK_PREVIEW_STALE', status: 409 });
    expect((await rows("SELECT COUNT(*) n FROM dbo.PemsTaskCoreCommandReceipts WHERE RequestId='stale-source-preview'"))[0].n).toBe(0);
    const refreshed = await core.previewWorkbook(upload(data));
    expect(refreshed.previewHash).not.toBe(preview.previewHash);
    await expect(core.importWorkbook(importCommand(refreshed, 'refreshed-source-preview', data)))
      .resolves.toMatchObject({ createdCount: 1, unchangedCount: 13 });
  });

  test('different commands racing the same reviewed source create one new draft and reject the stale loser', async () => {
    const data = { buffer: await workbook({ mutateRows: source => {
      source.find(row => row[1] === 'DLY-003')[6] += '\nConcurrent fixture: record the approved comparison version.';
    } }) };
    const preview = await core.previewWorkbook(upload(data));
    const before = (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions'))[0].n;
    const pair = await Promise.allSettled([
      core.importWorkbook(importCommand(preview, 'competing-import-a', data)),
      core.importWorkbook(importCommand(preview, 'competing-import-b', data)),
    ]);
    expect(pair.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(pair.find(result => result.status === 'fulfilled').value).toMatchObject({ createdCount: 1, unchangedCount: 13 });
    expect(pair.find(result => result.status === 'rejected').reason).toMatchObject({ code: 'TASKS_WORKBOOK_PREVIEW_STALE', status: 409 });
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions'))[0].n).toBe(before + 1);
  });

  test('current capability and unrestricted governance scope are rechecked before import receipt replay or history reads', async () => {
    const command = importCommand(initialPreview, 'initial-workbook-import');
    await expect(core.importWorkbook(command)).resolves.toMatchObject({ id: initialImport.id, replayed: true });
    await expect(core.importWorkbook({ ...command, actorId: 'operator' })).rejects.toMatchObject({ status: 409 });
    await query("DELETE dbo.RolePermissions WHERE RoleId='admin-role' AND PermissionId='all'");
    try {
      await expect(core.importWorkbook(command)).rejects.toMatchObject({ status: 403 });
      await expect(core.getImport({ actorId: 'admin', importId: initialImport.id })).rejects.toMatchObject({ status: 403 });
    } finally { await query("INSERT dbo.RolePermissions(RoleId,PermissionId) VALUES('admin-role','all')"); }
    await expect(core.importWorkbook({ ...command, previewHash: 'b'.repeat(64) })).rejects.toMatchObject({ status: 409 });
    await expect(core.getImport({ actorId: 'worker', importId: initialImport.id })).rejects.toMatchObject({ status: 403 });

    const operatorPreview = await core.previewWorkbook(upload({ actorId: 'operator' }));
    const operatorCommand = importCommand(operatorPreview, 'operator-receipt', { actorId: 'operator' });
    const operatorImport = await core.importWorkbook(operatorCommand);
    await query('UPDATE dbo.Users SET ExtraPermissions=@permissions WHERE Id=\'operator\'', { permissions: '["marketplace_ajio"]' });
    try {
      await expect(core.importWorkbook(operatorCommand)).rejects.toMatchObject({ status: 403 });
      await expect(core.previewWorkbook(upload({ actorId: 'operator' }))).rejects.toMatchObject({ status: 403 });
      await expect(core.getImport({ actorId: 'operator', importId: operatorImport.id })).rejects.toMatchObject({ status: 403 });
    } finally { await query("UPDATE dbo.Users SET ExtraPermissions=NULL WHERE Id='operator'"); }
    await query("UPDATE dbo.Roles SET IsActive=0 WHERE Id='operator-role'");
    try { await expect(core.importWorkbook(operatorCommand)).rejects.toMatchObject({ status: 403 }); }
    finally { await query("UPDATE dbo.Roles SET IsActive=1 WHERE Id='operator-role'"); }
    await expect(core.importWorkbook(operatorCommand)).resolves.toMatchObject({ id: operatorImport.id, replayed: true });
  });

  test('malformed or executable workbook content never reaches draft persistence', async () => {
    const before = await rows('SELECT Id,Revision,DefinitionHash FROM dbo.PemsTaskTemplateVersions ORDER BY Id');
    await expect(core.previewWorkbook(upload({ buffer: Buffer.from('This is not a workbook.') }))).rejects.toMatchObject({ status: 400 });
    await expect(core.previewWorkbook(upload({ fileName: 'trainer.xlsm' }))).rejects.toMatchObject({ status: 400 });
    const formula = await workbook({ mutateSheet: sheet => { sheet.getCell('B2').value = { formula: '1+1', result: 2 }; } });
    await expect(core.previewWorkbook(upload({ buffer: formula }))).rejects.toMatchObject({ status: 400 });
    await expect(core.previewWorkbook(upload({ buffer: Buffer.alloc(LIMITS.fileBytes + 1) }))).rejects.toMatchObject({ status: 400 });
    await expect(core.importWorkbook(importCommand(initialPreview, 'malformed-commit', { buffer: Buffer.from('Not a ZIP workbook.') })))
      .rejects.toMatchObject({ status: 400 });
    await expect(core.importWorkbook(importCommand(initialPreview, 'formula-commit', { buffer: formula })))
      .rejects.toMatchObject({ status: 400 });
    expect(await rows('SELECT Id,Revision,DefinitionHash FROM dbo.PemsTaskTemplateVersions ORDER BY Id')).toEqual(before);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('imports and version source snapshots retain immutable provenance independently of editable draft content', async () => {
    const selected = initialImport.profiles.find(profile => profile.profileKey === 'TOP_ASIN_MONITORING');
    const sourceBefore = (await rows('SELECT * FROM dbo.PemsTaskVersionSourceSnapshots WHERE VersionId=@id', { id: selected.versionId }))[0];
    expect(sourceBefore).toMatchObject({ TemplateId: selected.templateId, ProfileKey: selected.profileKey,
      ImportId: initialImport.id });
    const source = await core.getVersionSource({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId });
    expect(source).toMatchObject({ templateId: selected.templateId, versionId: selected.versionId,
      importId: initialImport.id, editedSinceImport: true, source: { profileKey: selected.profileKey } });
    expect(source.source.definition.source.sha256).toBe(initialPreview.file.sha256);
    const originalImport = await core.getImport({ actorId: 'admin', importId: initialImport.id });
    expect(originalImport).toMatchObject({ id: initialImport.id, createdBy: 'admin',
      source: { file: { sha256: initialPreview.file.sha256 }, summary: { rowCount: 92, profileCount: 14 } } });
    const continuation = originalImport.source.profiles.flatMap(profile => profile.sourceRowsDetail).find(row => row.row === 43);
    expect(continuation).toMatchObject({ mergedFrom: 'F42' });
    expect(continuation.resolvedSubTask.length).toBeGreaterThan(0);
    await rejectsSql(query('UPDATE dbo.PemsTaskWorkbookImports SET ManifestJson=N\'{}\' WHERE Id=@id', { id: initialImport.id }), [52123]);
    await rejectsSql(query("UPDATE dbo.PemsTaskVersionSourceSnapshots SET CreatedBy='operator' WHERE VersionId=@id", { id: selected.versionId }), [52123]);
    await rejectsSql(query('DELETE dbo.PemsTaskVersionSourceSnapshots WHERE VersionId=@id', { id: selected.versionId }), [52123]);
    await rejectsSql(query(`UPDATE dbo.PemsTaskTemplateVersions SET Revision=Revision+1,
      SourceProvenanceJson=JSON_MODIFY(SourceProvenanceJson,'$.sha256',REPLICATE('f',64)),
      DefinitionJson=JSON_MODIFY(DefinitionJson,'$.source.sha256',REPLICATE('f',64)) WHERE Id=@id`,
    { id: selected.versionId }), [52122]);
    expect((await rows('SELECT * FROM dbo.PemsTaskVersionSourceSnapshots WHERE VersionId=@id', { id: selected.versionId }))[0]).toEqual(sourceBefore);
    const wrongTemplate = initialImport.profiles.find(profile => profile.templateId !== selected.templateId).templateId;
    await expect(core.getVersionSource({ actorId: 'admin', templateId: wrongTemplate, versionId: selected.versionId }))
      .rejects.toMatchObject({ status: 404 });
    await expect(core.getVersionSource({ actorId: 'worker', templateId: selected.templateId, versionId: selected.versionId }))
      .rejects.toMatchObject({ status: 403 });
    const template = await core.getTemplateIdentity({ actorId: 'admin', templateId: selected.templateId });
    expect(template).toMatchObject({ id: selected.templateId, isCanonical: true, canonicalProfileKey: selected.profileKey });
    const historical = await core.getTemplateIdentity({ actorId: 'admin', templateId: 'new' });
    expect(historical).toMatchObject({ id: 'new', isCanonical: false, isReplacement: true, latestVersionId: historicalVersion.id });
  });

  test('a new authored draft retains its original source lineage without duplicating the immutable snapshot', async () => {
    const selected = initialImport.profiles.find(profile => profile.profileKey === 'TOP_ASIN_MONITORING');
    const version = await core.getVersion({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId });
    const snapshots = await rows('SELECT VersionId,SourceJsonHash,SourceContentHash FROM dbo.PemsTaskVersionSourceSnapshots ORDER BY VersionId');
    const next = await core.createDraft({ actorId: 'admin', templateId: selected.templateId,
      requestId: 'authored-draft-retains-source', expectedRevision: 0,
      definition: { ...version.definition, description: 'An authored revision keeps its reviewed workbook source.' } });
    expect(next).toMatchObject({ templateId: selected.templateId, profileKey: selected.profileKey, revision: 0, status: 'DRAFT' });
    expect(next.id).not.toBe(selected.versionId);
    await expect(core.getVersionSource({ actorId: 'admin', templateId: selected.templateId, versionId: next.id }))
      .resolves.toMatchObject({ templateId: selected.templateId, versionId: next.id,
        sourceVersionId: selected.versionId, importId: initialImport.id, editedSinceImport: true,
        source: { profileKey: selected.profileKey, definition: { source: version.definition.source } } });
    expect(await rows('SELECT VersionId,SourceJsonHash,SourceContentHash FROM dbo.PemsTaskVersionSourceSnapshots ORDER BY VersionId')).toEqual(snapshots);
    const library = await core.listVersions({ actorId: 'admin', latestOnly: true, page: 1, limit: 100 });
    expect(library.pagination.total).toBe(14);
    expect(library.versions).toHaveLength(14);
    expect(library.versions.find(row => row.templateId === selected.templateId).id).toBe(next.id);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('persisted version identity selects canonical or historical editors without changing legacy format', async () => {
    await core.bindAlias({ actorId: 'admin', templateId: 'new', requestId: 'bind-historical-template', expectedRevision: 0,
      alias: { namespace: 'R3_HISTORY', sourceTaskId: 'HISTORICAL_FIXTURE', variantKey: '',
        profileKey: 'TOP_ASIN_MONITORING', reason: 'Preserve the reviewed historical workflow while authoring a canonical draft.' } });
    const canonical = await core.createDraft({ actorId: 'admin', templateId: 'new',
      requestId: 'canonical-after-historical-version', expectedRevision: 0,
      definition: { schemaVersion: 1, profileKey: 'TOP_ASIN_MONITORING', name: 'Historical template canonical draft',
        priority: 'P1', source: null, policy: {} } });
    await expect(core.getTemplateIdentity({ actorId: 'admin', templateId: 'new' }))
      .resolves.toMatchObject({ isCanonical: true, isReplacement: true, selectedVersionId: canonical.id,
        latestCanonicalVersionId: canonical.id, latestVersionId: canonical.id });
    await expect(core.getTemplateIdentity({ actorId: 'admin', templateId: 'new', versionId: historicalVersion.id }))
      .resolves.toMatchObject({ isCanonical: false, isReplacement: true, selectedVersionId: historicalVersion.id,
        latestCanonicalVersionId: canonical.id, latestVersionId: canonical.id });
    await expect(core.getTemplateIdentity({ actorId: 'admin', templateId: 'new', versionId: canonical.id }))
      .resolves.toMatchObject({ isCanonical: true, selectedVersionId: canonical.id });
    await expect(core.getTemplateIdentity({ actorId: 'admin', templateId: 'new', versionId: initialImport.profiles[0].versionId }))
      .rejects.toMatchObject({ code: 'TASKS_CORE_NOT_FOUND', status: 404 });
    await expect(core.getTemplateIdentity({ actorId: 'admin', templateId: 'missing-template', versionId: canonical.id }))
      .rejects.toMatchObject({ code: 'TASKS_CORE_NOT_FOUND', status: 404 });
    await expect(core.getTemplateIdentity({ actorId: 'admin', templateId: 'legacy', versionId: canonical.id }))
      .resolves.toMatchObject({ isCanonical: false, isReplacement: false, selectedVersionId: null, latestVersionId: null });
    expect((await rows('SELECT * FROM dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: historicalVersion.id }))[0]).toEqual(historicalBytes);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('a receipt failure rolls back the complete import including new drafts, source snapshots, aliases and audit', async () => {
    const state = async () => {
      const snapshot = {};
      for (const table of ['PemsTaskTemplates', 'PemsTaskTemplateVersions', 'PemsTaskTemplateProfiles',
        'PemsTaskSourceAliases', 'PemsTaskWorkbookImports', 'PemsTaskVersionSourceSnapshots',
        'PemsTaskCoreCommandReceipts', 'PemsTaskCoreAudit']) {
        snapshot[table] = (await rows('SELECT COUNT(*) n FROM dbo.' + table))[0].n;
      }
      return snapshot;
    };
    const rollbackBuffer = await workbook({ mutateRows: source => {
      source[1][6] += '\nRollback fixture: retain the missing account reference.';
      const buyBox = source.find(row => row[1] === 'DLY-002');
      buyBox[6] += '\nRollback fixture: retain the missing observation reference.';
    } });
    const data = { buffer: rollbackBuffer };
    const preview = await core.previewWorkbook(upload(data));
    const before = await state();
    await query(`CREATE TRIGGER dbo.TR_Test_WorkbookRollback ON dbo.PemsTaskCoreCommandReceipts
      AFTER INSERT AS BEGIN THROW 52998,'Injected final workbook receipt failure.',1; END`);
    try { await rejectsSql(core.importWorkbook(importCommand(preview, 'rollback-workbook-import', data)), [52998]); }
    finally { await query('DROP TRIGGER dbo.TR_Test_WorkbookRollback'); }
    expect(await state()).toEqual(before);
    expect((await rows("SELECT COUNT(*) n FROM dbo.PemsTaskCoreCommandReceipts WHERE RequestId='rollback-workbook-import'"))[0].n).toBe(0);
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
  });

  test('partial import schema or a disabled source guard fails closed before ordinary draft writes and imports', async () => {
    await query("DELETE dbo.SchemaMigrations WHERE Name='122_tasks_workbook_import.js'");
    try {
      await expect(core.previewWorkbook(upload())).rejects.toMatchObject({ status: 503 });
      await expect(core.status({ actorId: 'admin' })).rejects.toMatchObject({ code: 'TASKS_CORE_SCHEMA_UNAVAILABLE', status: 503 });
      await expect(core.listProfiles({ actorId: 'admin' })).rejects.toMatchObject({ code: 'TASKS_CORE_SCHEMA_UNAVAILABLE', status: 503 });
    } finally { await query("INSERT dbo.SchemaMigrations(Id,Name) VALUES('122','122_tasks_workbook_import.js')"); }
    const selected = initialImport.profiles.find(profile => profile.profileKey === 'TOP_ASIN_MONITORING');
    const version = await core.getVersion({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId });
    for (const [table, trigger] of [
      ['PemsTaskWorkbookImports', 'TR_TasksControl_PemsTaskWorkbookImports'],
      ['PemsTaskTemplateVersions', 'TR_TaskWorkbookSource_Provenance'],
    ]) {
      await query('DISABLE TRIGGER dbo.' + trigger + ' ON dbo.' + table);
      try {
        await expect(core.previewWorkbook(upload())).rejects.toMatchObject({ status: 503 });
        await expect(core.updateDraft({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId,
          requestId: 'disabled-import-guard-' + (trigger.startsWith('TR_TasksControl') ? 'runtime' : 'source'),
          expectedRevision: version.revision, definition: version.definition })).rejects.toMatchObject({ status: 503 });
      } finally { await query('ENABLE TRIGGER dbo.' + trigger + ' ON dbo.' + table); }
    }
  });

  test('master sheet creates 14 populated SQL templates with 91 activities and preserves previously imported versions',async()=>{
    const before=await rows("SELECT Id,TemplateId,DefinitionHash,Status,Revision FROM dbo.PemsTaskTemplateVersions WHERE ContractSchemaVersion=1 ORDER BY Id");
    const preview=await core.previewMaster({actorId:'admin'});
    expect(preview.summary).toMatchObject({profileCount:14,sourceTaskIdCount:13,rowCount:92,activityCount:91});
    expect(preview.profiles.reduce((n,p)=>n+p.definition.activities.length,0)).toBe(91);
    expect(preview.profiles.every(p=>p.target?.templateId&&p.action==='NEW_DRAFT')).toBe(true);
    const cmd={actorId:'admin',requestId:'master-sheet-save',expectedRevision:0,previewHash:preview.previewHash};
    await expect(core.prepareMaster({...cmd,previewHash:'0'.repeat(64)})).rejects.toHaveProperty('status',409);
    const pair=await Promise.all([core.prepareMaster(cmd),core.prepareMaster(cmd)]);
    expect(pair[0].id).toBe(pair[1].id);expect(pair.filter(p=>p.replayed)).toHaveLength(1);
    const saved=pair[0];expect(saved.createdCount).toBe(14);expect(saved.profiles.reduce((n,p)=>n+p.activityCount,0)).toBe(91);
    const originalIds=new Set(initialImport.profiles.map(p=>p.templateId));
    expect(saved.profiles.every(p=>originalIds.has(p.templateId))).toBe(true);
    for(const row of saved.profiles){
      const version=await core.getVersion({actorId:'admin',templateId:row.templateId,versionId:row.versionId});
      const planned=preview.profiles.find(p=>p.profileKey===row.profileKey);
      expect(version.definition.activities).toEqual(planned.definition.activities);
      expect(version.status).toBe('DRAFT');
      const source=await core.getVersionSource({actorId:'admin',templateId:row.templateId,versionId:row.versionId});
      expect(source.source.sourceRowsDetail).toHaveLength(row.sourceRowCount);
    }
    const current=await rows("SELECT Id,TemplateId,DefinitionHash,Status,Revision FROM dbo.PemsTaskTemplateVersions WHERE ContractSchemaVersion=1 ORDER BY Id");
    expect(current.filter(row=>before.some(old=>old.Id===row.Id))).toEqual(before);
    expect(current.length).toBe(before.length+14);
    const again=await core.previewMaster({actorId:'admin'});
    expect(again.profiles.every(p=>p.action==='UNCHANGED')).toBe(true);
    const repeated=await core.prepareMaster({...cmd,requestId:'master-sheet-again',previewHash:again.previewHash});
    expect(repeated.createdCount).toBe(0);expect(repeated.unchangedCount).toBe(14);
    expect(repeated.profiles.map(p=>p.versionId)).toEqual(saved.profiles.map(p=>p.versionId));
    expect(await runtimeCounts()).toEqual({tasks:1,occurrences:0,outbox:0});
  });

  test('draining allows source governance without admitting work and retirement preserves readable immutable history', async () => {
    await controls.transition({ mode: 'DRAINING', expectedEpoch: 0, actor: 'fixture-operator', reason: 'Review workbook source while task admissions are paused' });
    const preview = await core.previewWorkbook(upload());
    const command = importCommand(preview, 'draining-workbook-import');
    const imported = await core.importWorkbook(command);
    expect(imported).toMatchObject({ createdCount: 0, unchangedCount: 14 });
    expect(await runtimeCounts()).toEqual({ tasks: 1, occurrences: 0, outbox: 0 });
    await controls.transition({ mode: 'RETIRED', expectedEpoch: 1, actor: 'fixture-operator', reason: 'Preserve source history while retiring task writes' });
    delete process.env.TASKS_RUNTIME_CONTROL_ENABLED;
    await expect(core.importWorkbook(command)).rejects.toMatchObject({ code: 'TASKS_RETIRED', status: 410 });
    await expect(core.createDraft({ actorId: 'admin', requestId: 'retired-studio-draft', expectedRevision: 0,
      definition: initialPreview.profiles[0].definition })).rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    const read = await core.getImport({ actorId: 'admin', importId: initialImport.id });
    expect(read.id).toBe(initialImport.id);
    const selected = initialImport.profiles[0];
    await expect(core.getVersion({ actorId: 'admin', templateId: selected.templateId, versionId: selected.versionId }))
      .resolves.toMatchObject({ status: 'DRAFT' });
    const before = await rows('SELECT VersionId,SourceJsonHash,SourceContentHash FROM dbo.PemsTaskVersionSourceSnapshots ORDER BY VersionId');
    await migrations[migrations.length - 1].up(mockPool, sql);
    await migrations[migrations.length - 1].up(mockPool, sql);
    expect(await controls.currentState()).toEqual({ mode: 'RETIRED', epoch: 2 });
    expect(await rows('SELECT VersionId,SourceJsonHash,SourceContentHash FROM dbo.PemsTaskVersionSourceSnapshots ORDER BY VersionId')).toEqual(before);
  });
});
