'use strict';

// Only the database transport is replaced. Authorization, current role/seller
// resolution, canonical services, transactions and SQL guards are production code.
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
    try {
      const result = await callback(transaction);
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  },
}));
jest.mock('../../utils/logger', () => ({ info() {}, warn() {}, error() {}, debug() {} }));
jest.mock('../../services/eventBus', () => ({ emit() {}, on() {}, EVENTS: {} }));
jest.mock('../../services/pems/eventStore', () => ({ append: async () => {}, EVENT_TYPES: {} }));

const sql = require(process.env.PEMS_TEST_MSSQL_MODULE || 'mssql');
const foundation = require('../../services/pems/replacementFoundation');
const core = require('../../services/tasks/coreService');
const {makeSqlHttp}=require('../../testUtils/tasksSqlHttpFixture');
jest.mock('../../middleware/auth',()=>({auth:(req,res,next)=>next(),requirePermission:()=> (req,res,next)=>next()}));
const {makeRouter:makeCoreRouter}=require('../../routes/pems/coreRoutes');
const { makeControl, normalizeError } = require('../../services/taskRuntimeControl');
const migrationNames = [
  '115_tasks_replacement_foundation',
  '116_tasks_replacement_studio',
  '117_tasks_replacement_execution',
  '118_tasks_buy_box_workspace',
  '119_tasks_replacement_review',
  '120_tasks_runtime_control',
  '121_tasks_canonical_contracts',
];
const migrations = migrationNames.map(name => require('../../migrations/' + name));
const suite = process.env.TASKS_CORE_SQL_SMOKE === '1' ? describe : describe.skip;
const flags = ['TASKS_CANONICAL_CORE_ENABLED', 'TASKS_TEMPLATE_STUDIO_ENABLED', 'TASKS_RUNTIME_CONTROL_ENABLED',
  'PEMS_REPLACEMENT_FOUNDATION_ENABLED', 'PEMS_PIN_VIEW_SNAPSHOTS',
  'PEMS_STRICT_ACTIVITY_GATES', 'PEMS_V2_EXECUTION_ENABLED'];
const oldFlags = Object.fromEntries(flags.map(name => [name, process.env[name]]));
const definition = () => ({ schemaVersion: 1, profileKey: 'TOP_ASIN_MONITORING',
  name: 'Top ASIN review', priority: 'P1', source: null, policy: {} });
const legacyDefinition = () => ({ name: 'Existing replacement task fixture',
  viewKey: 'STANDARD_V1', marketplace: 'amazon.in', assigneeIds: ['worker'],
  reviewerId: 'reviewer', slaHours: 8,
  workflow: { schemaVersion: '2.0', phases: [{ key: 'check', title: 'Check',
    activities: [{ key: 'verify', title: 'Verify', instructions: 'Inspect evidence',
      type: 'CHECKLIST', required: true, evidenceRequired: false,
      validatorKey: 'BOOLEAN_CONFIRMED',
      fields: [{ key: 'done', label: 'Done', type: 'boolean', required: true }] }] }] } });
const item = (catalogId = 'a1', sellerId = 's1') => ({ kind: 'CATALOG_ITEM', sellerId,
  marketplace: 'amazon.in', sourceAccountId: 'fixture-account',
  identity: { catalogId, signalCode: 'TOP_ASIN' }, attributes: { asinCode: 'B000000001' } });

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

function request(connection, values = {}) {
  const result = connection.request();
  for (const [key, value] of Object.entries(values)) result.input(key, value);
  return result;
}
const query = (statement, values) => request(mockPool, values).query(statement);
const rows = async (statement, values) => (await query(statement, values)).recordset;

async function rejectsSql(promise, allowedNumbers) {
  let failure;
  try { await promise; } catch (error) { failure = error; }
  if (!failure) throw new Error('Expected SQL error [' + allowedNumbers.join(', ') + '], but the statement succeeded.');
  const numbers = [failure, ...(failure.precedingErrors || []), failure.originalError?.info]
    .map(error => error?.number).filter(number => number !== undefined);
  if (!numbers.some(number => allowedNumbers.includes(number))) {
    throw new Error('Expected SQL error [' + allowedNumbers.join(', ') + '], received [' + numbers.join(', ') + ']: ' + failure.message,
      { cause: failure });
  }
}

// Grant exactly the existing canonical task in this transaction. Rolling back
// isolates negative SQL integrity checks from the next service command.
async function withTaskGrants(taskIds, statement, values = {}) {
  const transaction = new sql.Transaction(mockPool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    for (const taskId of taskIds) await transaction.request().input('task', sql.VarChar(50), taskId)
      .query('INSERT dbo.PemsReplacementWriteGrants(TransactionId,TaskInstanceId) VALUES(CURRENT_TRANSACTION_ID(),@task)');
    return await request(transaction, values).query(statement);
  } finally {
    await transaction.rollback().catch(() => {});
  }
}

suite('R2 canonical primitives on disposable SQL Server', () => {
  jest.setTimeout(240000);
  let master, database, controls, firstVersion, secondVersion, unpublishedLegacyVersion, taskId, otherTaskId;
  let firstItem, firstHandoff, draftVersion, poTaskId;
  const originalQuery = sql.Request.prototype.query;
  const firstOccurrence = '2026-12-02T08:00:00.000Z';
  const secondOccurrence = '2026-12-03T08:00:00.000Z';
  const boundAlias = { namespace: 'FIXTURE', sourceTaskId: 'REVIEWED-EXISTING', variantKey: '',
    profileKey: 'TOP_ASIN_MONITORING', reason: 'Reviewed mapping for an existing replacement fixture' };
  const handoff = (overrides = {}) => ({ taskId, itemId: firstItem?.id || null,
    requestedAction: 'Confirm the catalog observation', recipient: { kind: 'INTERNAL', userId: 'recipient' },
    ownerId: 'worker', dueAtUtc: '2026-12-04T10:00:00.000Z',
    nextAction: 'Record the confirmed observation', reason: 'An independent scoped recipient must confirm',
    ...overrides });

  beforeAll(async () => {
    for (const name of flags) process.env[name] = 'true';
    // Disposable statement text and call sites make CI SQL failures actionable.
    // Bound parameters, connection strings and credentials are never printed.
    sql.Request.prototype.query = async function (statement, ...args) {
      const caller = new Error('R2 SQL fixture call site').stack;
      try { return await originalQuery.call(this, statement, ...args); }
      catch (error) { error.stack += '\nSQL fixture statement: ' + String(statement).slice(0, 1800) + '\n' + caller; throw error; }
    };
    database = 'TasksCore_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    master = await connect('master');
    await master.request().query('CREATE DATABASE [' + database + ']');
    mockPool = await connect(database);
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
    await query(fs.readFileSync(path.join(__dirname, '../fixtures/tasksReplacementPhase1.sql'), 'utf8'));
    for (const migration of migrations) {
      await migration.up(mockPool, sql);
      await migration.up(mockPool, sql);
    }
    await query(`CREATE TABLE dbo.SchemaMigrations (
      Id varchar(50) PRIMARY KEY, Name nvarchar(200) NOT NULL,
      AppliedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());
      CREATE UNIQUE INDEX UX_SchemaMigrations_Name ON dbo.SchemaMigrations(Name);`);
    for (const name of migrationNames) await query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)', { id: name.slice(0, 3), name: name + '.js' });
    controls = makeControl({ sql, getPool: async () => mockPool, isEnabled: () => true });
    await query(`
      INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin)
      VALUES('recipient','worker-role',1,0,0),('outsider','worker-role',1,0,0);
      INSERT dbo.UserSellers(UserId,SellerId)
      VALUES('recipient','s1'),('recipient','s2'),('outsider','s1');
      INSERT dbo.Permissions(Id,Name) VALUES('market-ajio','marketplace_ajio');
      UPDATE dbo.Asins SET AsinCode='B000000001' WHERE Id IN('a1','a2');
    `);

    // R2 cannot publish or activate its profiles. These explicitly labelled
    // fixtures use the existing workflow before an audited profile binding.
    firstVersion = await foundation.createDraft({ templateId: 'new', actorId: 'admin', definition: legacyDefinition() });
    await foundation.publishVersion({ templateId: 'new', versionId: firstVersion.id, actorId: 'admin', expectedRevision: 0 });
    secondVersion = await foundation.createDraft({ templateId: 'new', actorId: 'admin',
      definition: { ...legacyDefinition(), name: 'Second existing replacement version fixture' } });
    await foundation.publishVersion({ templateId: 'new', versionId: secondVersion.id, actorId: 'admin', expectedRevision: 0 });
    unpublishedLegacyVersion = await foundation.createDraft({ templateId: 'new', actorId: 'admin',
      definition: { ...legacyDefinition(), name: 'Unpublished fixture before audited binding' } });
    taskId = (await foundation.admitOccurrence({ templateId: 'new', versionId: firstVersion.id,
      actorId: 'admin', assigneeId: 'worker', occurrenceAtUtc: firstOccurrence })).id;
    otherTaskId = (await foundation.admitOccurrence({ templateId: 'new', versionId: secondVersion.id,
      actorId: 'admin', assigneeId: 'worker', occurrenceAtUtc: secondOccurrence })).id;
    await core.bindAlias({ actorId: 'admin', templateId: 'new', requestId: 'bind-existing', expectedRevision: 0, alias: boundAlias });
    const poVersion = await foundation.createStudioDraft({ actorId: 'admin',
      definition: { ...legacyDefinition(), name: 'Existing PO reference integrity fixture' } });
    await foundation.publishVersion({ actorId: 'admin', templateId: poVersion.templateId,
      versionId: poVersion.id, expectedRevision: 0 });
    poTaskId = (await foundation.admitOccurrence({ actorId: 'admin', templateId: poVersion.templateId,
      versionId: poVersion.id, assigneeId: 'worker', occurrenceAtUtc: firstOccurrence })).id;
    await core.bindAlias({ actorId: 'admin', templateId: poVersion.templateId, requestId: 'bind-existing-po', expectedRevision: 0,
      alias: { namespace: 'FIXTURE', sourceTaskId: 'REVIEWED-PO', variantKey: '', profileKey: 'PO_LIFECYCLE',
        reason: 'Reviewed PO fixture mapping after existing task admission' } });
  });

  afterAll(async () => {
    sql.Request.prototype.query = originalQuery;
    for (const name of flags) {
      if (oldFlags[name] === undefined) delete process.env[name];
      else process.env[name] = oldFlags[name];
    }
    if (mockPool) await mockPool.close();
    if (master) {
      await master.request().query('ALTER DATABASE [' + database + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']').catch(() => {});
      await master.close();
    }
  });

  test('migration replay preserves existing history and keeps every R2 profile inactive', async () => {
    expect(await controls.currentState()).toEqual({ mode: 'OPEN', epoch: 0 });
    await expect(core.status({ actorId: 'admin' })).resolves.toMatchObject({ enabled: true, importReady: false });
    for (const [table, id] of [['PemsTaskInstances', 'old'], ['PemsEvidence', 'old-evidence'],
      ['PemsTaskReviews', 'old-review'], ['PemsTaskAuditLogs', 'old-audit']]) {
      expect((await rows('SELECT COUNT(*) AS n FROM dbo.' + table + ' WHERE Id=@id', { id }))[0].n).toBe(1);
    }
    expect((await rows('SELECT IsActive,AutoAssign FROM dbo.PemsTaskTemplates WHERE Id=\'new\''))[0])
      .toEqual({ IsActive: false, AutoAssign: false });
    const profileResult = await core.listProfiles({ actorId: 'admin' });
    const profiles = Array.isArray(profileResult) ? profileResult : profileResult.profiles;
    expect(profiles).toHaveLength(14);
    expect(profiles.every(profile => profile.executionReady === false)).toBe(true);
    await expect(foundation.admitOccurrence({ templateId: 'new', versionId: secondVersion.id,
      actorId: 'admin', assigneeId: 'worker', occurrenceAtUtc: '2026-12-05T08:00:00.000Z' })).rejects.toThrow();
  });

  test('draft creation is atomic and idempotent, and publication remains blocked', async () => {
    const command = { actorId: 'admin', requestId: 'draft-concurrent', expectedRevision: 0, definition: definition() };
    const results = await Promise.all([core.createDraft(command), core.createDraft(command)]);
    expect(results[0].id).toBe(results[1].id);
    expect(results.filter(result => result.replayed)).toHaveLength(1);
    draftVersion = results[0];
    expect(draftVersion).toMatchObject({ status: 'DRAFT', revision: 0, profileKey: 'TOP_ASIN_MONITORING' });
    await expect(core.createDraft({ ...command, definition: { ...definition(), priority: 'P2' } }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.getVersion({ actorId: 'worker', templateId: draftVersion.templateId, versionId: draftVersion.id }))
      .rejects.toMatchObject({ status: 403 });
    await expect(core.getVersion({ actorId: 'admin', templateId: 'new', versionId: draftVersion.id }))
      .rejects.toMatchObject({ status: 404 });
    await expect(foundation.listStudioVersions({ actorId: 'admin', templateId: draftVersion.templateId }))
      .resolves.toMatchObject({ versions: [], pagination: { total: 0 } });
    await expect(foundation.listStudioVersions({ actorId: 'admin', templateId: 'new' }))
      .resolves.toMatchObject({ pagination: { total: 3 } });
    await expect(foundation.getStudioVersion({ actorId: 'admin', templateId: 'new', versionId: firstVersion.id }))
      .resolves.toMatchObject({ id: firstVersion.id, status: 'PUBLISHED' });
    await expect(foundation.publishVersion({ actorId: 'admin', templateId: draftVersion.templateId,
      versionId: draftVersion.id, expectedRevision: 0 })).rejects.toThrow();
    await rejectsSql(query("UPDATE dbo.PemsTaskTemplateVersions SET Status='PUBLISHED',PublishedBy='admin',PublishedAtUtc=SYSUTCDATETIME() WHERE Id=@id", { id: draftVersion.id }), [52103]);
    expect((await rows('SELECT IsActive,AutoAssign,NextScheduledDate,SLAHours,TATHours,AssigneeRole,DefaultTarget FROM dbo.PemsTaskTemplates WHERE Id=@id',
      { id: draftVersion.templateId }))[0]).toEqual({ IsActive: false, AutoAssign: false, NextScheduledDate: null,
      SLAHours: null, TATHours: null, AssigneeRole: null, DefaultTarget: null });
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskInstances WHERE TemplateId=@id',
      { id: draftVersion.templateId }))[0].n).toBe(0);

    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='admin'");
    try { await expect(core.createDraft(command)).rejects.toMatchObject({ status: 403 }); }
    finally { await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='admin'"); }
    await expect(core.createDraft(command)).resolves.toMatchObject({ id: draftVersion.id, replayed: true });
  });

  test('draft edits serialize one winning revision and retain the original receipt result', async () => {
    const command = { actorId: 'admin', templateId: draftVersion.templateId, versionId: draftVersion.id,
      requestId: 'draft-edit-a', expectedRevision: 0,
      definition: { ...definition(), description: 'Reviewed without inventing missing policy', priority: 'P4' } };
    const pair = await Promise.allSettled([
      core.updateDraft(command),
      core.updateDraft({ ...command, requestId: 'draft-edit-b', definition: { ...definition(), priority: 'P3' } }),
    ]);
    expect(pair.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(pair.find(result => result.status === 'rejected').reason).toMatchObject({ status: 409 });
    const winningIndex = pair.findIndex(result => result.status === 'fulfilled');
    const winningCommand = winningIndex === 0 ? command
      : { ...command, requestId: 'draft-edit-b', definition: { ...definition(), priority: 'P3' } };
    const winner = pair[winningIndex].value;
    expect(winner.revision).toBe(1);
    await expect(core.updateDraft(winningCommand)).resolves.toMatchObject({ id: draftVersion.id, revision: 1, replayed: true });
    const version = await core.getVersion({ actorId: 'admin', templateId: draftVersion.templateId, versionId: draftVersion.id });
    expect(version).toMatchObject({ status: 'DRAFT', revision: 1, hash: winner.hash });
    await expect(core.updateDraft({ ...winningCommand, requestId: 'draft-stale' })).rejects.toMatchObject({ status: 409 });
  });

  test('audited aliases preserve published bytes and cannot rebind template identity', async () => {
    const before = await rows('SELECT Id,DefinitionJson,DefinitionHash FROM dbo.PemsTaskTemplateVersions WHERE TemplateId=\'new\' ORDER BY Id');
    await expect(core.bindAlias({ actorId: 'admin', templateId: 'new', requestId: 'bind-existing',
      expectedRevision: 0, alias: boundAlias })).resolves.toMatchObject({ replayed: true });
    const resolved = await core.resolveAlias({ actorId: 'admin', namespace: boundAlias.namespace,
      sourceTaskId: boundAlias.sourceTaskId, variantKey: '' });
    expect(resolved).toMatchObject({ templateId: 'new', profileKey: 'TOP_ASIN_MONITORING' });
    await expect(core.bindAlias({ actorId: 'admin', templateId: 'new', requestId: 'alias-reparent',
      expectedRevision: 0, alias: { ...boundAlias, profileKey: 'BUY_BOX_RECOVERY' } })).rejects.toMatchObject({ status: 409 });
    await expect(core.bindAlias({ actorId: 'admin', templateId: draftVersion.templateId, requestId: 'alias-steal',
      expectedRevision: 0, alias: boundAlias })).rejects.toMatchObject({ status: 409 });
    expect(await rows('SELECT Id,DefinitionJson,DefinitionHash FROM dbo.PemsTaskTemplateVersions WHERE TemplateId=\'new\' ORDER BY Id')).toEqual(before);
    await rejectsSql(query('UPDATE dbo.PemsTaskTemplateVersions SET DefinitionJson=N\'{}\' WHERE Id=@id', { id: firstVersion.id }), [51506]);
    await rejectsSql(query('DELETE dbo.PemsTaskTemplateVersions WHERE Id=@id', { id: firstVersion.id }), [51506, 547]);
    await expect(foundation.createDraft({ templateId: 'new', actorId: 'admin', definition: legacyDefinition() })).rejects.toThrow();
    await expect(foundation.publishVersion({ templateId: 'new', versionId: unpublishedLegacyVersion.id,
      actorId: 'admin', expectedRevision: 0 })).rejects.toThrow();
    await rejectsSql(query(`UPDATE dbo.PemsTaskTemplateVersions SET ProfileKey='TOP_ASIN_MONITORING',Priority='P1',
      PolicyJson=N'{}',PolicyHash=REPLICATE('a',64),Revision=Revision+1 WHERE Id=@id`,
    { id: unpublishedLegacyVersion.id }), [547]);
  });

  test('typed item creation converges on one receipt and distinct seller identities remain distinct', async () => {
    const command = { actorId: 'worker', taskId, requestId: 'item-create', expectedRevision: 0, item: item() };
    const pair = await Promise.all([core.putItem(command), core.putItem(command)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(pair.filter(result => result.replayed)).toHaveLength(1);
    firstItem = pair[0];
    expect(firstItem).toMatchObject({ taskId, revision: 0 });
    await expect(core.putItem({ ...command, item: { ...item(), attributes: { asinCode: 'B000000002' } } }))
      .rejects.toMatchObject({ status: 409 });
    const second = await core.putItem({ ...command, requestId: 'item-second-seller', item: item('a2', 's2') });
    expect(second.id).not.toBe(firstItem.id);
    const list = await core.listItems({ actorId: 'worker', taskId, page: 1, limit: 1 });
    expect(list.items).toHaveLength(1);
    expect(list.pagination).toMatchObject({ page: 1, limit: 1, total: 2 });
    await expect(core.putItem({ ...command, itemId: firstItem.id, requestId: 'item-wrong-task', taskId: otherTaskId }))
      .rejects.toMatchObject({ status: 404 });
    await expect(core.putItem({ ...command, requestId: 'item-outside-portfolio',
      item: { ...item('a5', 'ajio'), marketplace: 'ajio' } })).rejects.toMatchObject({ status: 403 });
    await expect(core.putItem({ ...command, requestId: 'item-wrong-market', item: { ...item(), marketplace: 'ajio' } }))
      .rejects.toMatchObject({ status: 403 });
    await expect(core.putItem({ ...command, requestId: 'item-cross-seller-catalog', item: item('a2', 's1') }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.putItem({ ...command, requestId: 'item-catalog-case-alias', item: item('A1', 's1') }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.putItem({ ...command, requestId: 'item-other-actor', actorId: 'recipient' }))
      .rejects.toMatchObject({ status: 403 });
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task', { task: taskId }))[0].n).toBe(2);
  });

  test('item reads and receipt replays recheck the full portfolio, current capability and marketplace', async () => {
    const command = { actorId: 'worker', taskId, requestId: 'item-create', expectedRevision: 0, item: item() };
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    try {
      await expect(core.listItems({ actorId: 'worker', taskId })).rejects.toMatchObject({ status: 403 });
      await expect(core.putItem(command)).rejects.toMatchObject({ status: 403 });
    } finally { await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('worker','s2')"); }
    await query("DELETE dbo.RolePermissions WHERE RoleId='worker-role' AND PermissionId='execute'");
    try { await expect(core.putItem(command)).rejects.toMatchObject({ status: 403 }); }
    finally { await query("INSERT dbo.RolePermissions(RoleId,PermissionId) VALUES('worker-role','execute')"); }
    await query('UPDATE dbo.Users SET ExtraPermissions=@permissions WHERE Id=\'worker\'', { permissions: '["marketplace_ajio"]' });
    try {
      await expect(core.listItems({ actorId: 'worker', taskId })).rejects.toMatchObject({ status: 403 });
      await expect(core.putItem(command)).rejects.toMatchObject({ status: 403 });
    } finally { await query("UPDATE dbo.Users SET ExtraPermissions=NULL WHERE Id='worker'"); }
    await query("UPDATE dbo.Users SET ForcePasswordReset=1 WHERE Id='worker'");
    try { await expect(core.putItem(command)).rejects.toMatchObject({ status: 403 }); }
    finally { await query("UPDATE dbo.Users SET ForcePasswordReset=0 WHERE Id='worker'"); }
    await expect(core.putItem(command)).resolves.toMatchObject({ id: firstItem.id, replayed: true, revision: 0 });
  });

  test('item revision races have one winner and business identity cannot be reparented', async () => {
    const command = { actorId: 'worker', taskId, itemId: firstItem.id, requestId: 'item-edit-a',
      expectedRevision: 0, item: { ...item(), attributes: { asinCode: 'B000000001', brand: 'Reviewed brand' } } };
    const pair = await Promise.allSettled([
      core.putItem(command),
      core.putItem({ ...command, requestId: 'item-edit-b', item: { ...item(), attributes: { asinCode: 'B000000001', brand: 'Other review' } } }),
    ]);
    expect(pair.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(pair.find(result => result.status === 'rejected').reason).toMatchObject({ status: 409 });
    firstItem = pair.find(result => result.status === 'fulfilled').value;
    expect(firstItem.revision).toBe(1);
    await expect(core.putItem({ ...command, requestId: 'item-reparent', expectedRevision: 1, item: item('a2', 's2') }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.putItem({ ...command, requestId: 'item-stale' })).rejects.toMatchObject({ status: 409 });
  });

  test('handoff requests bind exact task/item and current sender, owner and recipient scope', async () => {
    const command = { actorId: 'worker', requestId: 'handoff-create', expectedRevision: 0, handoff: handoff() };
    const pair = await Promise.all([core.requestHandoff(command), core.requestHandoff(command)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(pair.filter(result => result.replayed)).toHaveLength(1);
    firstHandoff = pair[0];
    expect(firstHandoff).toMatchObject({ taskId, state: 'REQUESTED', revision: 0 });
    await expect(core.transitionHandoff({ actorId: 'recipient', handoffId: firstHandoff.id,
      requestId: 'handoff-skip-acceptance', expectedRevision: 0, toState: 'COMPLETED', result: 'Attempted without acceptance' }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.requestHandoff({ ...command, handoff: handoff({ requestedAction: 'A different requested action' }) }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.requestHandoff({ ...command, requestId: 'handoff-wrong-task', handoff: handoff({ taskId: otherTaskId }) }))
      .rejects.toMatchObject({ status: 404 });
    await expect(core.requestHandoff({ ...command, requestId: 'handoff-foreign-recipient',
      handoff: handoff({ recipient: { kind: 'INTERNAL', userId: 'outsider' } }) })).rejects.toMatchObject({ status: 403 });
    await expect(core.requestHandoff({ ...command, requestId: 'handoff-foreign-owner', handoff: handoff({ ownerId: 'outsider' }) }))
      .rejects.toMatchObject({ status: 403 });
    await expect(core.requestHandoff({ ...command, requestId: 'handoff-recipient-case-alias',
      handoff: handoff({ recipient: { kind: 'INTERNAL', userId: 'RECIPIENT' } }) })).rejects.toMatchObject({ status: 403 });
    await expect(core.requestHandoff({ ...command, requestId: 'handoff-owner-case-alias', handoff: handoff({ ownerId: 'WORKER' }) }))
      .rejects.toMatchObject({ status: 403 });
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='recipient'");
    try {
      await expect(core.requestHandoff({ ...command, requestId: 'handoff-disabled-recipient' }))
        .rejects.toMatchObject({ status: 403 });
    } finally { await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='recipient'"); }
    const list = await core.listHandoffs({ actorId: 'worker', taskId, page: 1, limit: 1 });
    expect(list.handoffs).toHaveLength(1);
    expect(list.pagination.total).toBe(1);
  });

  test('only the current internal recipient may accept or complete, including receipt retries', async () => {
    const command = { actorId: 'recipient', handoffId: firstHandoff.id,
      requestId: 'handoff-accept', expectedRevision: 0, toState: 'ACCEPTED' };
    for (const actorId of ['worker', 'outsider', 'admin']) {
      await expect(core.transitionHandoff({ ...command, actorId, requestId: 'handoff-accept-' + actorId }))
        .rejects.toMatchObject({ status: 403 });
    }
    const pair = await Promise.all([core.transitionHandoff(command), core.transitionHandoff(command)]);
    expect(pair.filter(result => result.replayed)).toHaveLength(1);
    expect(pair[0]).toMatchObject({ id: firstHandoff.id, state: 'ACCEPTED', revision: 1 });
    await query("DELETE dbo.UserSellers WHERE UserId='recipient' AND SellerId='s2'");
    try { await expect(core.transitionHandoff(command)).rejects.toMatchObject({ status: 403 }); }
    finally { await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('recipient','s2')"); }
    await query("DELETE dbo.RolePermissions WHERE RoleId='worker-role' AND PermissionId='execute'");
    try { await expect(core.transitionHandoff(command)).rejects.toMatchObject({ status: 403 }); }
    finally { await query("INSERT dbo.RolePermissions(RoleId,PermissionId) VALUES('worker-role','execute')"); }
    await expect(core.transitionHandoff(command)).resolves.toMatchObject({ replayed: true, revision: 1 });
    await expect(core.transitionHandoff({ ...command, requestId: 'handoff-no-result',
      expectedRevision: 1, toState: 'COMPLETED' })).rejects.toMatchObject({ status: 400 });
    await expect(core.transitionHandoff({ ...command, requestId: 'handoff-complete',
      expectedRevision: 1, toState: 'COMPLETED', result: 'The scoped recipient confirmed the catalog observation.' }))
      .resolves.toMatchObject({ state: 'COMPLETED', revision: 2 });
    await expect(core.transitionHandoff(command)).resolves.toMatchObject({ state: 'ACCEPTED', revision: 1, replayed: true });
    await expect(core.requestHandoff({ actorId: 'worker', requestId: 'handoff-create', expectedRevision: 0, handoff: handoff() }))
      .resolves.toMatchObject({ id: firstHandoff.id, state: 'REQUESTED', revision: 0, replayed: true });
    await expect(core.transitionHandoff({ ...command, requestId: 'handoff-reopen-completed',
      expectedRevision: 2, toState: 'ACCEPTED' })).rejects.toMatchObject({ status: 409 });
  });

  test('return requires an actionable reason and an external recipient gains no login authority', async () => {
    const returned = await core.requestHandoff({ actorId: 'worker', requestId: 'handoff-returnable',
      expectedRevision: 0, handoff: handoff({ itemId: null }) });
    const transition = { actorId: 'recipient', handoffId: returned.id, requestId: 'handoff-return',
      expectedRevision: 0, toState: 'RETURNED', reason: 'The source evidence does not identify this account.',
      nextAction: 'Attach the account-specific observation', dueAtUtc: '2026-12-05T10:00:00.000Z' };
    await expect(core.transitionHandoff({ ...transition, reason: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(core.transitionHandoff({ ...transition, nextAction: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(core.transitionHandoff(transition)).resolves.toMatchObject({ state: 'RETURNED', revision: 1 });
    await expect(core.transitionHandoff({ actorId: 'worker', handoffId: returned.id, requestId: 'handoff-resubmit',
      expectedRevision: 1, toState: 'REQUESTED', nextAction: 'Confirm the corrected account evidence',
      dueAtUtc: '2026-12-06T10:00:00.000Z' })).resolves.toMatchObject({ state: 'REQUESTED', revision: 2 });

    const external = await core.requestHandoff({ actorId: 'worker', requestId: 'handoff-external', expectedRevision: 0,
      handoff: handoff({ itemId: null, recipient: { kind: 'EXTERNAL', externalName: 'Supplier contact', externalReference: 'SUPPLIER-REFERENCE' } }) });
    await expect(core.transitionHandoff({ actorId: 'SUPPLIER-REFERENCE', handoffId: external.id,
      requestId: 'handoff-external-login', expectedRevision: 0, toState: 'ACCEPTED' })).rejects.toMatchObject({ status: 403 });
    await expect(core.transitionHandoff({ actorId: 'recipient', handoffId: external.id,
      requestId: 'handoff-external-other', expectedRevision: 0, toState: 'ACCEPTED' })).rejects.toMatchObject({ status: 403 });
    await expect(core.transitionHandoff({ actorId: 'worker', handoffId: external.id,
      requestId: 'handoff-external-owner', expectedRevision: 0, toState: 'ACCEPTED' }))
      .resolves.toMatchObject({ state: 'ACCEPTED', revision: 1 });
    await expect(core.transitionHandoff({ actorId: 'worker', handoffId: external.id,
      requestId: 'handoff-external-result', expectedRevision: 1, toState: 'COMPLETED',
      result: 'The accountable internal owner recorded the supplier confirmation.' }))
      .resolves.toMatchObject({ state: 'COMPLETED', revision: 2 });
  });

  test('a current administrator can cancel abandoned work after recipient revocation while outsiders remain denied', async () => {
    const created = await core.requestHandoff({ actorId: 'worker', requestId: 'handoff-abandoned',
      expectedRevision: 0, handoff: handoff({ itemId: null }) });
    await core.transitionHandoff({ actorId: 'recipient', handoffId: created.id,
      requestId: 'handoff-abandoned-accept', expectedRevision: 0, toState: 'ACCEPTED' });
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='recipient'");
    try {
      const command = { handoffId: created.id, expectedRevision: 1, toState: 'CANCELLED',
        reason: 'The recipient has lost access and this handoff is no longer required.' };
      await expect(core.transitionHandoff({ ...command, actorId: 'outsider', requestId: 'handoff-abandoned-outsider' }))
        .rejects.toMatchObject({ status: 403 });
      await expect(core.transitionHandoff({ ...command, actorId: 'admin', requestId: 'handoff-abandoned-cancel' }))
        .resolves.toMatchObject({ state: 'CANCELLED', revision: 2 });
      expect((await rows('SELECT OwnerId,State FROM dbo.PemsTaskHandoffs WHERE Id=@id', { id: created.id }))[0])
        .toEqual({ OwnerId: 'recipient', State: 'CANCELLED' });
      expect((await rows('SELECT ActorId,FromState,ToState FROM dbo.PemsTaskHandoffEvents WHERE HandoffId=@id AND Revision=2',
        { id: created.id }))[0]).toEqual({ ActorId: 'admin', FromState: 'ACCEPTED', ToState: 'CANCELLED' });
    } finally { await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='recipient'"); }
  });

  test('occurrence identity survives competing version choices without admitting another task', async () => {
    const countBefore = (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskInstances'))[0].n;
    const occurrence = { templateId: 'new', profileKey: 'TOP_ASIN_MONITORING',
      occurrenceKey: 'daily-2026-12-08', groupKey: 'worker', scheduledAtUtc: '2026-12-08T08:00:00.000Z' };
    const command = { actorId: 'admin', requestId: 'occurrence-a', expectedRevision: 0,
      occurrence, versionId: firstVersion.id, disposition: 'RESERVED' };
    const pair = await Promise.allSettled([
      core.recordOccurrence(command),
      core.recordOccurrence({ ...command, requestId: 'occurrence-b', versionId: secondVersion.id }),
    ]);
    const success = pair.filter(result => result.status === 'fulfilled').map(result => result.value);
    expect(success.length).toBeGreaterThanOrEqual(1);
    expect(new Set(success.map(result => result.id)).size).toBe(1);
    for (const rejected of pair.filter(result => result.status === 'rejected')) expect(rejected.reason).toMatchObject({ status: 409 });
    expect((await rows("SELECT COUNT(*) n FROM dbo.PemsTaskOccurrenceIdentities WHERE TemplateId='new' AND OccurrenceKey=@key AND GroupKey='worker'",
      { key: occurrence.occurrenceKey }))[0].n).toBe(1);
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskInstances'))[0].n).toBe(countBefore);
    await expect(core.recordOccurrence({ ...command, requestId: 'occurrence-time-change',
      occurrence: { ...occurrence, scheduledAtUtc: '2026-12-09T08:00:00.000Z' } })).rejects.toMatchObject({ status: 409 });
    await expect(core.recordOccurrence({ ...command, requestId: 'occurrence-foreign-version',
      occurrence: { ...occurrence, occurrenceKey: 'foreign-version' }, versionId: draftVersion.id }))
      .rejects.toMatchObject({ status: 404 });
    await expect(core.recordOccurrence({ ...command, requestId: 'occurrence-foreign-profile',
      occurrence: { ...occurrence, profileKey: 'BUY_BOX_RECOVERY', occurrenceKey: 'foreign-profile' } }))
      .rejects.toMatchObject({ status: 409 });
  });

  test('opaque Unicode and case-distinct source identities round trip without SQL collation collapse', async () => {
    const keys = ['Résumé-2026-12-11', 'résumé-2026-12-11', 'दैनिक-2026-12-11'];
    const recorded = [];
    for (const [index, occurrenceKey] of keys.entries()) recorded.push(await core.recordOccurrence({
      actorId: 'admin', requestId: 'unicode-occurrence-' + index, expectedRevision: 0,
      occurrence: { templateId: 'new', profileKey: 'TOP_ASIN_MONITORING', occurrenceKey,
        groupKey: 'गट', scheduledAtUtc: '2026-12-11T08:00:00.000Z' }, disposition: 'RESERVED',
    }));
    expect(new Set(recorded.map(result => result.id)).size).toBe(3);
    const persisted = await rows('SELECT OccurrenceKey,GroupKey FROM dbo.PemsTaskOccurrenceIdentities WHERE GroupKey=@group', { group: 'गट' });
    expect(persisted.map(row => row.OccurrenceKey).sort()).toEqual([...keys].sort());
    expect(persisted.every(row => row.GroupKey === 'गट')).toBe(true);
    const created = await core.putItem({ actorId: 'worker', taskId: otherTaskId, requestId: 'unicode-source-account',
      expectedRevision: 0, item: { ...item('a2', 's2'), sourceAccountId: 'खाता-एक' } });
    expect((await rows('SELECT SourceAccountId FROM dbo.PemsTaskBusinessItems WHERE Id=@id', { id: created.id }))[0].SourceAccountId)
      .toBe('खाता-एक');
  });

  test('case references resolve to items on the same task, seller and marketplace before creation or update', async () => {
    const otherSeller = (await rows("SELECT Id FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task AND SellerId='s2' AND Kind='CATALOG_ITEM'",
      { task: taskId }))[0].Id;
    const otherTask = await core.putItem({ actorId: 'worker', taskId: otherTaskId, requestId: 'case-other-task-fixture',
      // A distinct source account keeps the later reparent check focused on
      // immutable ownership/FKs instead of a duplicate business identity.
      expectedRevision: 0, item: { ...item(), sourceAccountId: 'case-reference-fixture' } });
    const caseItem = linkedItemIds => ({ kind: 'CASE', sellerId: 's1', marketplace: 'amazon.in',
      sourceAccountId: 'fixture-account', identity: { provider: 'AMAZON', caseId: 'CASE-REFERENCE-1' },
      attributes: { category: 'CATALOG', externalStatus: 'OPEN', linkedItemIds } });
    const command = { actorId: 'worker', taskId, requestId: 'case-valid-references', expectedRevision: 0,
      item: caseItem([firstItem.id]) };
    const created = await core.putItem(command);
    expect(created).toMatchObject({ taskId, revision: 0 });
    for (const [label, reference] of [['foreign-seller', otherSeller], ['foreign-task', otherTask.id], ['missing', 'missing-business-item']]) {
      await expect(core.putItem({ ...command, requestId: 'case-' + label,
        item: { ...caseItem([reference]), identity: { provider: 'AMAZON', caseId: 'CASE-' + label } } }))
        .rejects.toMatchObject({ status: 409 });
    }
    await expect(core.putItem({ ...command, requestId: 'case-reference-update', itemId: created.id,
      item: caseItem([otherTask.id]) })).rejects.toMatchObject({ status: 409 });
    await expect(core.putItem({ ...command, requestId: 'case-reference-bound',
      item: caseItem(Array.from({ length: 101 }, (_, index) => 'link_' + index)) })).rejects.toMatchObject({ status: 400 });
    const persisted = (await rows('SELECT Revision,AttributesJson FROM dbo.PemsTaskBusinessItems WHERE Id=@id', { id: created.id }))[0];
    expect(persisted.Revision).toBe(0);
    expect(JSON.parse(persisted.AttributesJson).linkedItemIds).toEqual([firstItem.id]);
    expect((await rows("SELECT COUNT(*) n FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task AND Kind='CASE'", { task: taskId }))[0].n).toBe(1);
  });

  test('PO line catalog attributes must belong to the current seller and remain available', async () => {
    const poLine = catalogId => ({ kind: 'PO_LINE', sellerId: 's1', marketplace: 'amazon.in',
      sourceAccountId: 'fixture-account', identity: { poId: 'PO-REFERENCE-1', lineId: 'LINE-1' },
      attributes: { catalogId, orderedQuantity: '4', acceptedQuantity: '3', currency: 'INR', unitPrice: '125.00' } });
    const command = { actorId: 'worker', taskId: poTaskId, requestId: 'po-valid-catalog', expectedRevision: 0, item: poLine('a1') };
    const created = await core.putItem(command);
    expect(created).toMatchObject({ taskId: poTaskId, revision: 0 });
    for (const [label, catalogId] of [['foreign-seller', 'a2'], ['missing', 'missing-catalog'], ['archived', 'a3']]) {
      await expect(core.putItem({ ...command, requestId: 'po-' + label,
        item: { ...poLine(catalogId), identity: { poId: 'PO-REFERENCE-1', lineId: 'LINE-' + label } } }))
        .rejects.toMatchObject({ status: 409 });
    }
    await expect(core.putItem({ ...command, requestId: 'po-catalog-update', itemId: created.id, item: poLine('a2') }))
      .rejects.toMatchObject({ status: 409 });
    const persisted = (await rows('SELECT Revision,AttributesJson FROM dbo.PemsTaskBusinessItems WHERE Id=@id', { id: created.id }))[0];
    expect(persisted.Revision).toBe(0);
    expect(JSON.parse(persisted.AttributesJson).catalogId).toBe('a1');
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskBusinessItems WHERE TaskInstanceId=@task', { task: poTaskId }))[0].n).toBe(1);
  });

  test('LINKED occurrences require the exact existing task, template, version and scheduled instant', async () => {
    const command = { actorId: 'admin', requestId: 'occurrence-linked', expectedRevision: 0,
      occurrence: { templateId: 'new', profileKey: 'TOP_ASIN_MONITORING',
        occurrenceKey: 'existing-task-first', groupKey: 'worker', scheduledAtUtc: firstOccurrence },
      versionId: firstVersion.id, taskId, disposition: 'LINKED' };
    await expect(core.recordOccurrence({ ...command, requestId: 'occurrence-wrong-task', taskId: otherTaskId }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.recordOccurrence({ ...command, requestId: 'occurrence-wrong-version', versionId: secondVersion.id }))
      .rejects.toMatchObject({ status: 409 });
    await expect(core.recordOccurrence({ ...command, requestId: 'occurrence-wrong-time',
      occurrence: { ...command.occurrence, scheduledAtUtc: secondOccurrence } })).rejects.toMatchObject({ status: 409 });
    const pair = await Promise.all([core.recordOccurrence(command), core.recordOccurrence(command)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(pair[0]).toMatchObject({ taskId, versionId: firstVersion.id, disposition: 'LINKED' });
    expect(pair.filter(result => result.replayed)).toHaveLength(1);
    await rejectsSql(query(`INSERT dbo.PemsTaskOccurrenceIdentities
      (Id,TemplateId,ProfileKey,OccurrenceKey,GroupKey,ScheduledAtUtc,VersionId,TaskInstanceId,Disposition,CreatedBy)
      VALUES('sql-wrong-link','new','TOP_ASIN_MONITORING','sql-wrong-link','worker',@when,@version,@task,'LINKED','admin')`,
    { when: new Date(firstOccurrence), version: firstVersion.id, task: otherTaskId }), [52105]);
    await rejectsSql(query("UPDATE dbo.PemsTaskOccurrenceIdentities SET Disposition='MISSED',TaskInstanceId=NULL,Reason='Rewrite the original outcome' WHERE Id=@id", { id: pair[0].id }), [52110]);
  });

  test('SQL rejects direct child writes, wrong portfolio relations and immutable identity changes even with a grant', async () => {
    await rejectsSql(query('UPDATE dbo.PemsTaskBusinessItems SET AttributesJson=N\'{}\',Revision=Revision+1 WHERE Id=@id',
      { id: firstItem.id }), [52106]);
    await rejectsSql(withTaskGrants([taskId], `INSERT dbo.PemsTaskBusinessItems
      (Id,TaskInstanceId,SellerId,Marketplace,Kind,SourceAccountId,IdentityJson,IdentityHash,AttributesJson,CreatedBy,UpdatedBy)
      VALUES('outside-portfolio',@task,'ajio','ajio','CATALOG_ITEM','fixture-account',N'{"catalogId":"a5","signalCode":"TOP_ASIN"}',REPLICATE('a',64),N'{}','worker','worker')`,
    { task: taskId }), [547]);
    await rejectsSql(withTaskGrants([taskId, otherTaskId],
      'UPDATE dbo.PemsTaskBusinessItems SET TaskInstanceId=@other,Revision=Revision+1 WHERE Id=@id',
      { other: otherTaskId, id: firstItem.id }), [52107, 547]);
    await rejectsSql(withTaskGrants([taskId],
      "UPDATE dbo.PemsTaskBusinessItems SET SellerId='s2',Revision=Revision+1 WHERE Id=@id",
      { id: firstItem.id }), [52107]);
    await rejectsSql(withTaskGrants([taskId],
      'DELETE dbo.PemsTaskBusinessItems WHERE Id=@id', { id: firstItem.id }), [52107, 547]);

    await rejectsSql(withTaskGrants([otherTaskId], `INSERT dbo.PemsTaskHandoffs
      (Id,TaskInstanceId,ItemId,RequestedAction,RecipientKind,RecipientUserId,OwnerId,RequestedBy,DueAtUtc,NextAction,Reason)
      VALUES('wrong-item-owner',@task,@item,N'Inspect item','INTERNAL','recipient','worker','worker',SYSUTCDATETIME(),N'Inspect current evidence',N'Cross task identity test')`,
    { task: otherTaskId, item: firstItem.id }), [547]);
    const mutable = await core.requestHandoff({ actorId: 'worker', requestId: 'handoff-sql-identity',
      expectedRevision: 0, handoff: handoff({ itemId: null }) });
    await rejectsSql(withTaskGrants([taskId],
      "UPDATE dbo.PemsTaskHandoffs SET State='COMPLETED',Revision=Revision+1 WHERE Id=@id", { id: mutable.id }), [52108]);
    for (const assignment of ["RequestedBy='recipient'", "RecipientUserId='worker'", 'ItemId=@item']) {
      await rejectsSql(withTaskGrants([taskId],
        'UPDATE dbo.PemsTaskHandoffs SET ' + assignment + ',Revision=Revision+1 WHERE Id=@id',
        { id: mutable.id, item: firstItem.id }), [52108]);
    }
    await rejectsSql(withTaskGrants([taskId, otherTaskId],
      'UPDATE dbo.PemsTaskHandoffs SET TaskInstanceId=@other,Revision=Revision+1 WHERE Id=@id',
      { id: mutable.id, other: otherTaskId }), [52108, 547]);
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsReplacementWriteGrants'))[0].n).toBe(0);
  });

  test('handoff events, audit entries and command receipts remain immutable', async () => {
    const history = await rows('SELECT Revision,FromState,ToState FROM dbo.PemsTaskHandoffEvents WHERE HandoffId=@id ORDER BY Revision',
      { id: firstHandoff.id });
    expect(history).toEqual([
      { Revision: 0, FromState: null, ToState: 'REQUESTED' },
      { Revision: 1, FromState: 'REQUESTED', ToState: 'ACCEPTED' },
      { Revision: 2, FromState: 'ACCEPTED', ToState: 'COMPLETED' },
    ]);
    await rejectsSql(withTaskGrants([taskId],
      "UPDATE dbo.PemsTaskHandoffEvents SET DetailsJson=N'{}' WHERE HandoffId=@id", { id: firstHandoff.id }), [52110]);
    await rejectsSql(withTaskGrants([taskId],
      'DELETE dbo.PemsTaskHandoffEvents WHERE HandoffId=@id', { id: firstHandoff.id }), [52110]);
    await rejectsSql(query("UPDATE dbo.PemsTaskCoreCommandReceipts SET ResultJson=N'{}' WHERE RequestId='handoff-accept'"), [52110]);
    await rejectsSql(query("DELETE dbo.PemsTaskCoreCommandReceipts WHERE RequestId='handoff-accept'"), [52110]);
    await rejectsSql(query("UPDATE dbo.PemsTaskCoreAudit SET DetailsJson=N'{}' WHERE TaskInstanceId=@id", { id: taskId }), [52110]);
    await rejectsSql(query('DELETE dbo.PemsTaskCoreAudit WHERE TaskInstanceId=@id', { id: taskId }), [52110]);
  });

  test('R17 HTTP draft commands commit once, return a conflict and recheck database identity on replay',async()=>{
    const http=makeSqlHttp({prefix:'core',makeRouter:makeCoreRouter,service:core,permissions:actor=>actor==='admin'?['*']:['tasks_view','tasks_execute']});
    const command={requestId:'r17-http-draft',expectedRevision:0,definition:{...definition(),name:'R17 HTTP acceptance draft'}};
    const pair=await Promise.all([http('admin','post','/drafts',command),http('admin','post','/drafts',command)]);
    expect(pair.map(r=>r.status)).toEqual([200,200]);
    const values=pair.map(r=>r.body.data);expect(values[0].id).toBe(values[1].id);expect(values.filter(v=>v.replayed)).toHaveLength(1);
    const version=values[0],url='/templates/'+version.templateId+'/versions/'+version.id;
    expect((await http('admin','get',url)).body.data.id).toBe(version.id);
    const conflict=await http('admin','post','/drafts',{...command,definition:{...command.definition,priority:'P2'}});
    expect(conflict.status).toBe(409);expect(conflict.body.success).toBe(false);
    expect((await http('worker','get',url)).status).toBe(403);
    await query("UPDATE dbo.Users SET IsActive=0 WHERE Id='admin'");
    try{expect((await http('admin','post','/drafts',command)).status).toBe(403);}
    finally{await query("UPDATE dbo.Users SET IsActive=1 WHERE Id='admin'");}
    expect((await http('admin','post','/drafts',command)).body.data.replayed).toBe(true);
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskTemplateVersions WHERE TemplateId=@id',{id:version.templateId}))[0].n).toBe(1);
    expect(pair[0].headers['cache-control']).toBe('private, no-store');
  });

  test('a downstream persistence failure rolls back the item, parent revision, audit, invalidation and receipt', async () => {
    const counts = async () => ({
      revision: (await rows('SELECT ReplacementRevision n FROM dbo.PemsTaskInstances WHERE Id=@id', { id: taskId }))[0].n,
      items: (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskBusinessItems'))[0].n,
      audit: (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskCoreAudit'))[0].n,
      outbox: (await rows('SELECT COUNT(*) n FROM dbo.PemsReplacementOutbox'))[0].n,
      receipts: (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskCoreCommandReceipts'))[0].n,
    });
    const before = await counts();
    await query(`CREATE TRIGGER dbo.TR_Test_CoreRollback ON dbo.PemsTaskCoreCommandReceipts
      AFTER INSERT AS BEGIN THROW 52999,'Injected receipt failure after task work.',1; END`);
    try {
      await rejectsSql(core.putItem({ actorId: 'worker', taskId, requestId: 'item-rollback', expectedRevision: 0,
        item: { ...item(), identity: { catalogId: 'a1', signalCode: 'ROLLBACK' } } }), [52999]);
    } finally { await query('DROP TRIGGER dbo.TR_Test_CoreRollback'); }
    expect(await counts()).toEqual(before);
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsReplacementWriteGrants'))[0].n).toBe(0);
  });

  test('schema receipt absence fails closed and draft metadata corruption is detected on read', async () => {
    await query("DELETE dbo.SchemaMigrations WHERE Name='121_tasks_canonical_contracts.js'");
    try { await expect(core.listProfiles({ actorId: 'admin' })).rejects.toMatchObject({ code: 'TASKS_CORE_SCHEMA_UNAVAILABLE', status: 503 }); }
    finally {
      await query("INSERT dbo.SchemaMigrations(Id,Name) VALUES('121','121_tasks_canonical_contracts.js')");
    }
    for (const [table, trigger] of [
      ['PemsTaskBusinessItems', 'TR_TasksControl_PemsTaskBusinessItems'],
      ['PemsTaskHandoffs', 'TR_TaskHandoff_Identity'],
    ]) {
      await query('DISABLE TRIGGER dbo.' + trigger + ' ON dbo.' + table);
      try { await expect(core.listProfiles({ actorId: 'admin' })).rejects.toMatchObject({ code: 'TASKS_CORE_SCHEMA_UNAVAILABLE', status: 503 }); }
      finally { await query('ENABLE TRIGGER dbo.' + trigger + ' ON dbo.' + table); }
    }
    process.env.TASKS_TEMPLATE_STUDIO_ENABLED = 'false';
    try { await expect(core.listProfiles({ actorId: 'admin' })).rejects.toMatchObject({ code: 'TASKS_CORE_DISABLED', status: 409 }); }
    finally { process.env.TASKS_TEMPLATE_STUDIO_ENABLED = 'true'; }
    const integrity = await core.createDraft({ actorId: 'admin', requestId: 'draft-integrity', expectedRevision: 0, definition: definition() });
    await query("UPDATE dbo.PemsTaskTemplateVersions SET PolicyJson=N'{}',Revision=Revision+1 WHERE Id=@id", { id: integrity.id });
    await expect(core.getVersion({ actorId: 'admin', templateId: integrity.templateId, versionId: integrity.id })).rejects.toThrow();
  });

  test('R1 draining fences reservations while allowing existing work and explicit missed-run audit outcomes', async () => {
    const taskCount = (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskInstances'))[0].n;
    const cursor = (await rows("SELECT NextScheduledDate FROM dbo.PemsTaskTemplates WHERE Id='new'"))[0].NextScheduledDate;
    await controls.transition({ mode: 'DRAINING', expectedEpoch: 0, actor: 'fixture-operator', reason: 'Pause new R2 occurrence reservations' });
    const command = { actorId: 'admin', requestId: 'draining-reservation', expectedRevision: 0,
      occurrence: { templateId: 'new', profileKey: 'TOP_ASIN_MONITORING', occurrenceKey: 'draining-business-day',
        groupKey: 'worker', scheduledAtUtc: '2026-12-10T08:00:00.000Z' }, disposition: 'RESERVED' };
    await expect(core.recordOccurrence(command)).rejects.toMatchObject({ code: 'TASKS_ADMISSION_PAUSED' });
    await expect(core.recordOccurrence({ ...command, requestId: 'draining-linked', disposition: 'LINKED',
      versionId: secondVersion.id, taskId: otherTaskId,
      occurrence: { ...command.occurrence, scheduledAtUtc: secondOccurrence } })).rejects.toMatchObject({ code: 'TASKS_ADMISSION_PAUSED' });
    await expect(core.recordOccurrence({ ...command, requestId: 'draining-missed-without-reason', disposition: 'MISSED' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(core.recordOccurrence({ ...command, requestId: 'draining-missed', disposition: 'MISSED',
      reason: 'The runtime pause prevented this scheduled occurrence.' })).resolves.toMatchObject({ disposition: 'MISSED', taskId: null });
    await expect(core.recordOccurrence({ ...command, requestId: 'draining-deferred', disposition: 'DEFERRED',
      occurrence: { ...command.occurrence, occurrenceKey: 'draining-deferred-day' },
      reason: 'An operator must explicitly choose a later eligible run.' })).resolves.toMatchObject({ disposition: 'DEFERRED', taskId: null });
    await expect(core.putItem({ actorId: 'worker', taskId, itemId: firstItem.id,
      requestId: 'draining-existing-item', expectedRevision: 1,
      item: { ...item(), attributes: { asinCode: 'B000000001', brand: 'Reviewed during draining' } } }))
      .resolves.toMatchObject({ id: firstItem.id, revision: 2 });
    await expect(core.requestHandoff({ actorId: 'worker', requestId: 'draining-existing-handoff',
      expectedRevision: 0, handoff: handoff({ itemId: null }) })).resolves.toMatchObject({ state: 'REQUESTED' });
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskInstances'))[0].n).toBe(taskCount);
    expect((await rows("SELECT NextScheduledDate FROM dbo.PemsTaskTemplates WHERE Id='new'"))[0].NextScheduledDate).toEqual(cursor);
  });

  test('R1 retirement blocks core mutations and replay even with preflight disabled, while history stays readable', async () => {
    await controls.transition({ mode: 'RETIRED', expectedEpoch: 1, actor: 'fixture-operator', reason: 'Verify the full R2 retirement boundary' });
    delete process.env.TASKS_RUNTIME_CONTROL_ENABLED;
    await expect(core.putItem({ actorId: 'worker', taskId, requestId: 'item-create', expectedRevision: 0, item: item() }))
      .rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    await expect(core.createDraft({ actorId: 'admin', requestId: 'retired-draft', expectedRevision: 0, definition: definition() }))
      .rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    await expect(core.transitionHandoff({ actorId: 'recipient', handoffId: firstHandoff.id,
      requestId: 'handoff-accept', expectedRevision: 0, toState: 'ACCEPTED' })).rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    const directWrite = query(`INSERT dbo.PemsTaskCoreAudit
      (Id,ResourceKind,ResourceId,ActorId,Action,DetailsJson)
      VALUES('retired-direct','TEST','fixture','admin','TEST',N'{}')`);
    await expect(directWrite.catch(error => { throw normalizeError(error); })).rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    const directOccurrence = query(`INSERT dbo.PemsTaskOccurrenceIdentities
      (Id,TemplateId,ProfileKey,OccurrenceKey,GroupKey,ScheduledAtUtc,Disposition,Reason,CreatedBy)
      VALUES('retired-occurrence','new','TOP_ASIN_MONITORING','retired-day','worker',SYSUTCDATETIME(),
        'MISSED',N'No write may append after retirement','admin')`);
    await expect(directOccurrence.catch(error => { throw normalizeError(error); })).rejects.toMatchObject({ code: 'TASKS_RETIRED' });
    expect((await core.listItems({ actorId: 'worker', taskId })).items).toHaveLength(3);
    expect((await core.listHandoffs({ actorId: 'worker', taskId })).handoffs.length).toBeGreaterThan(0);
    await expect(core.getVersion({ actorId: 'admin', templateId: draftVersion.templateId, versionId: draftVersion.id }))
      .resolves.toMatchObject({ status: 'DRAFT' });
    const historyCount = (await rows('SELECT COUNT(*) n FROM dbo.PemsTaskHandoffEvents'))[0].n;
    await migrations[migrations.length - 1].up(mockPool, sql);
    await migrations[migrations.length - 1].up(mockPool, sql);
    expect(await controls.currentState()).toEqual({ mode: 'RETIRED', epoch: 2 });
    expect((await rows('SELECT COUNT(*) n FROM dbo.PemsTaskHandoffEvents'))[0].n).toBe(historyCount);
    const names = migrations[migrations.length - 1].TABLES;
    const guards = await rows(`SELECT t.name Name FROM sys.triggers t
      WHERE t.name LIKE 'TR_TasksControl_%' AND t.is_disabled=0`);
    for (const name of names) expect(guards.map(guard => guard.Name)).toContain('TR_TasksControl_' + name);
  });
});
