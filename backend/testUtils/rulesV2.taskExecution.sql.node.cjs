'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// The existing Tasks fixture starts with the production-shaped legacy tables,
// users, seller ownership and supervisor membership used by the R4 acceptance suite.
const names = [
  '115_tasks_replacement_foundation', '116_tasks_replacement_studio', '117_tasks_replacement_execution',
  '118_tasks_buy_box_workspace', '119_tasks_replacement_review', '120_tasks_runtime_control',
  '121_tasks_canonical_contracts', '122_tasks_workbook_import', '123_tasks_r4_management',
  '124_tasks_business_calendars', '139_tasks_r18_recurring_dispatch', '140_tasks_r18_schedule_collation_repair',
  '141_tasks_activity_updates', '142_tasks_guided_results', '143_tasks_private_evidence',
  '144_tasks_scope_routing', '145_tasks_attention', '149_rules_v2_lifecycle', '150_rules_v2_execution',
  '151_rules_v2_tasks',
];

function definition(calendarId) {
  return {
    schemaVersion: 1, profileKey: 'MANAGEMENT_REQUEST',
    name: 'Check out of stock products', priority: 'P1', source: null,
    description: 'Verify stock for each catalog item assigned to this task.',
    activities: [{ key: 'deliverable', title: 'Check stock', instructions: 'Record the outcome for the assigned items.',
      required: true, outputKind: 'TEXT', dependsOn: [] }],
    policy: {
      assignment: { strategy: 'SELLER_OWNER', assigneeIds: null, ownerId: 'admin' },
      schedule: { frequency: 'MANUAL', timeZone: 'Asia/Kolkata', calendarId },
      deadlines: { workingMinutes: 60 },
      sources: { mode: 'MANUAL', allowedSourceKeys: ['MANUAL'], minimumCoveragePct: 0 },
      evidence: { requiredKinds: ['FILE'], minimumCount: 0 },
      completion: { mode: 'DELIVERABLES', requiredOutputKeys: ['deliverable'], criteria: 'Confirm availability on every assigned catalog item.' },
      review: { mode: 'HUMAN', routing: 'SUPERVISOR' },
      escalation: { ownerId: 'admin', afterMinutes: 120 },
    },
  };
}

test('RS05 executes an approved seller task with real routing, exact catalog pins, recurrence and transactional rollback', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 240000,
}, async () => {
  const sql = require('mssql');
  const database = 'RulesTask_' + randomUUID().replaceAll('-', '');
  const config = { server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    requestTimeout: 90000, options: { encrypt: false, trustServerCertificate: true } };
  const flags = ['TASKS_R4_MANAGEMENT_ENABLED', 'TASKS_R4_CALENDAR_ENABLED',
    'TASKS_TEMPLATE_STUDIO_ENABLED', 'TASKS_RUNTIME_CONTROL_ENABLED'];
  const previous = Object.fromEntries(flags.map(f => [f, process.env[f]]));
  const admin = await new sql.ConnectionPool(config).connect();
  let pool, databaseCreated = false;
  try {
    for (const flag of flags) process.env[flag] = 'true';
    await admin.request().query('CREATE DATABASE [' + database + ']');
    databaseCreated = true;
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    const query = statement => pool.request().query(statement);
    await query('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN GETUTCDATE(); END');
    await query(fs.readFileSync(path.join(__dirname, '../__tests__/fixtures/tasksReplacementPhase1.sql'), 'utf8'));
    await query(`ALTER TABLE dbo.Asins ADD Sku nvarchar(100), Marketplace varchar(50), StockLevel int,
      Category nvarchar(100),Title nvarchar(500),CurrentPrice decimal(18,2),UploadedPrice decimal(18,2),
      Rating decimal(5,2),ReviewCount int,LQS int,BSR int,AvailabilityStatus nvarchar(100),
      FeaturedOfferMerchantId varchar(50),SoldBy nvarchar(200);
      INSERT dbo.Users(Id,RoleId,IsActive,ForcePasswordReset,IsFirstLogin) VALUES ('reader','admin-role',1,0,0), ('peer','worker-role',1,0,0);
      INSERT dbo.UserSellers(UserId,SellerId) VALUES('peer','s1');`);
    await query(`UPDATE dbo.Asins SET AsinCode='B000000001',Sku='own-sku',StockLevel=0 WHERE Id='a1';
      UPDATE dbo.Asins SET AsinCode='B000000001',Sku='other-seller-sku',StockLevel=0 WHERE Id='a2';
      INSERT dbo.Asins(Id,SellerId,AsinCode,Sku,Brand,Status,SellerPauseOwned,StockLevel)
        VALUES ('positive','s1','B000000002','stocked','Brand','Active',0,7),
               ('missing','s1','B000000003','unknown','Brand','Active',0,NULL);`);
    await query('CREATE TABLE dbo.SchemaMigrations(Id varchar(50) PRIMARY KEY,Name nvarchar(200) NOT NULL,AppliedAt datetime2 DEFAULT dbo.GetEnvDate())');
    for (const name of names) {
      await require('../migrations/' + name).up(pool, sql);
      await pool.request().input('name', sql.NVarChar(200), name + '.js').input('id', sql.VarChar(50), name.slice(0, 3))
        .query('INSERT dbo.SchemaMigrations(Id,Name) VALUES(@id,@name)');
    }

    const permissions = {
      admin: ['*'], reader: ['rules_view', 'rules_manage','asinmanager_view'],
      worker: ['tasks_view','tasks_execute','asinmanager_view'], peer: ['tasks_view','tasks_execute','asinmanager_view'],
      reviewer: ['tasks_view','tasks_approve','asinmanager_view'],
    };
    const deps = { sql, getPool: async () => pool, security: require('../services/sellerSecurity'),
      explicitSeller: require('../services/adsCanonicalScope').explicitSeller,
      resolveAccessProfile: async row => ({ permissions: permissions[row.Id], role: { Name: row.RoleName },
        assignedSellers: row.Id === 'worker' ? ['s1','s2'] : row.Id === 'peer' ? ['s1'] : [] }) };
    const studio = require('../services/tasks/coreService').makeCore(deps);
    const management = require('../services/tasks/managementR4').makeManagementR4(deps);
    const calendars = require('../services/tasks/r4BusinessCalendars').makeBusinessCalendars(deps);
    const rules = require('../services/rulesV2/service').makeService(deps);
    const calendar = await calendars.create({ actorId: 'admin', requestId: 'calendar', expectedRevision: 0,
      definition: { name: 'Store operations', timeZone: 'Asia/Kolkata', workingDays: [1,2,3,4,5,6,7],
        startLocal: '09:00', endLocal: '18:00', closedDates: [] } });
    const draft = await studio.createDraft({ actorId: 'admin', requestId: 'template', expectedRevision: 0,
      definition: definition(calendar.id) });
    await management.publish({ actorId: 'admin', requestId: 'publish-template', templateId: draft.templateId,
      versionId: draft.id, expectedRevision: 0 });

    async function activeRule(sellerIds, suffix) {
      const newConfig = { name: 'Stock exceptions ' + suffix, source: 'AMAZON_CATALOG', sellerIds,
        condition: { field: 'stock', operator: 'eq', value: 0 }, action: 'CREATE_TASK',
        task: { templateVersionId: draft.id } };
      const rule = await rules.mutate({ actorId: 'admin', kind: 'CREATE',
        input: { requestId: 'create-' + suffix, expectedRevision: 0, config: newConfig } });
      for (const [kind, expectedRevision] of [['PUBLISH', 1], ['ACTIVATE', 2]]) {
        await rules.mutate({ actorId: 'admin', ruleId: rule.id, kind,
          input: { requestId: kind + '-' + suffix, expectedRevision } });
      }
      return rule.id;
    }

    const ruleId = await activeRule(['s1'], 'single');
    const execute = (requestId, id = ruleId) => rules.execute({ actorId: 'admin', ruleId: id,
      input: { requestId, expectedRevision: 3, expectedVersion: 1 } });
    const tasks = async () => (await pool.request().input('version', sql.VarChar(50), draft.id)
      .query('SELECT Id,AssignedTo,ReviewerId,Status,DueDate FROM dbo.PemsTaskInstances WHERE ReplacementVersionId=@version')).recordset;
    const configured = await rules.detail({ actorId: 'admin', ruleId });
    assert.equal((await rules.preview({ actorId: 'admin', input: configured.published.config })).matched, 1);
    assert.deepEqual(await tasks(), [], 'preview and lifecycle approval create no task');
    const first = await execute('first');
    assert.equal(first.status, 'SUCCEEDED');
    assert.deepEqual([first.matched, first.unmatched, first.unknown], [1, 1, 1]);
    const assigned = await tasks();
    assert.equal(assigned.length, 1);
    assert.deepEqual([assigned[0].AssignedTo, assigned[0].ReviewerId, assigned[0].Status], ['worker','reviewer','ASSIGNED']);
    assert.ok(new Date(assigned[0].DueDate).getTime() > Date.now());
    const pins = (await pool.request().input('id', sql.VarChar(50), assigned[0].Id)
      .query('SELECT SellerId,CatalogId,AsinCode FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@id')).recordset;
    assert.deepEqual(pins, [{ SellerId: 's1', CatalogId: 'a1', AsinCode: 'B000000001' }]);
    async function linkedItem(runId) {
      const result = await rules.getRunItems({ actorId: 'admin', ruleId, runId });
      return result.items.find(i => i.catalogId === 'a1');
    }
    const opened = await linkedItem(first.id);
    assert.deepEqual([opened.taskId, opened.taskDisposition], [assigned[0].Id, 'CREATED']);
    const workspace = require('../services/tasks/taskDetailService').makeTaskDetails(deps);
    await query("UPDATE dbo.Asins SET Sku='revised-sku' WHERE Id='a1'");
    const taskView = { actorId: 'worker', taskId: assigned[0].Id, mode: 'employee' };
    const workerDetail = await workspace.detail(taskView);
    assert.equal(workerDetail.task.status, 'ASSIGNED');
    assert.deepEqual(workerDetail.ruleItems, [{ catalogId: 'a1', asin: 'B000000001', sku: 'own-sku' }]);
    await assert.rejects(workspace.detail({ ...taskView, actorId: 'peer' }), { status: 403 });
    await assert.rejects(rules.getRunItems({ actorId: 'reader', ruleId, runId: first.id }), { status: 403 });

    assert.equal((await execute('first')).id, first.id);
    const repeated = await execute('same-incident');
    assert.equal(repeated.status, 'SUCCEEDED');
    const reused = await linkedItem(repeated.id);
    assert.deepEqual([reused.taskId, reused.taskDisposition], [assigned[0].Id, 'REUSED']);
    await query("UPDATE dbo.Asins SET StockLevel=NULL WHERE Id='a1'");
    assert.equal((await execute('inconclusive')).unknown, 2);
    await query("UPDATE dbo.Asins SET StockLevel=0 WHERE Id='a1'");
    assert.equal((await execute('still-affected')).matched, 1);
    assert.equal((await tasks()).length, 1);
    await query("UPDATE dbo.Asins SET StockLevel=9 WHERE Id='a1'");
    assert.equal((await execute('recovered')).matched, 0);
    await query("UPDATE dbo.Asins SET StockLevel=0 WHERE Id='a1'");
    assert.equal((await execute('new-incident')).matched, 1);
    assert.equal((await tasks()).length, 2);

    const multi = await activeRule(['s1','s2'], 'multi');
    await query("DELETE dbo.UserSellers WHERE UserId='worker' AND SellerId='s2'");
    const failed = await execute('cannot-route-second-seller', multi);
    assert.equal(failed.status, 'FAILED');
    assert.equal((await tasks()).length, 2, 'failed second seller rolls back the task for the first seller');
    const failedItems = await rules.getRunItems({ actorId: 'admin', ruleId: multi, runId: failed.id });
    assert.equal(failedItems.pagination.total, 0);
    assert.equal(failed.retryable, true);
    await query("INSERT dbo.UserSellers(UserId,SellerId) VALUES('worker','s2')");
    const retried = await execute('cannot-route-second-seller', multi);
    assert.deepEqual([retried.id, retried.status, retried.attempts], [failed.id, 'SUCCEEDED', 2]);
    assert.equal((await tasks()).length, 4);
  } finally {
    for (const flag of flags) {
      if (previous[flag] === undefined) delete process.env[flag];
      else process.env[flag] = previous[flag];
    }
    if (pool) await pool.close();
    try {
      if (databaseCreated) await admin.request().query('ALTER DATABASE [' + database + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']');
    } finally { await admin.close(); }
  }
});
