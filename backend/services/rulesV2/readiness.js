'use strict';

const { guards } = require('../../migrations/150_rules_v2_execution');
const { incidentGuard, receiptGuard } = require('../../migrations/151_rules_v2_tasks');
const { dispatchEnabled } = require('./automaticWorker');

const migrations = [
  '149_rules_v2_lifecycle.js', '150_rules_v2_execution.js', '151_rules_v2_tasks.js',
  '152_rules_v2_dispatch.js', '153_rules_v2_legacy_cutover.js', '154_seller_task_owner.js',
  '155_rules_v2_ongoing_dispatch.js', '156_rules_v2_alert_actions.js', '157_rules_v2_run_capacity.js',
];

const tables = ['RulesV2Rules', 'RulesV2Versions', 'RulesV2Audit', 'RulesV2Receipts',
  'RulesV2Runs', 'RulesV2RunItems', 'RulesV2RunActions', 'RulesV2TaskIncidents',
  'RulesV2SyncEvents', 'RulesV2Bindings', 'RulesV2Occurrences', 'RulesV2LegacyReviews',
  'RulesV2LegacyActiveRuns', 'RulesV2LegacyCutovers', 'SellerTaskOwners', 'SchemaMigrations'];

const triggers = [
  ['RulesV2Rules', 'TR_RulesV2Rules_Guard'],
  ...['RulesV2Versions', 'RulesV2Audit', 'RulesV2Receipts'].map(table => [table, 'TR_' + table + '_Immutable']),
  ...Object.entries(guards), ['RulesV2TaskIncidents', incidentGuard], ['RulesV2RunActions', receiptGuard],
  ['RulesV2LegacyReviews', 'TR_RulesV2LegacyReviews_Immutable'],
  ['RulesV2LegacyCutovers', 'TR_RulesV2LegacyCutovers_Guard'],
];

const indexes = [
  ['RulesV2Rules', 'IX_RulesV2Updated'], ['RulesV2Runs', 'IX_RulesV2Runs_RuleCreated'],
  ['RulesV2TaskIncidents', 'UX_RulesV2TaskIncidents_Open', true, true],
  ['RulesV2TaskIncidents', 'IX_RulesV2TaskIncidents_Task'],
  ['RulesV2LegacyReviews', 'UX_RulesV2LegacyReviews_Evidence', true, false],
  ['RulesV2LegacyActiveRuns', 'IX_RulesV2LegacyActiveRuns_Source'],
  ['SellerTaskOwners', 'IX_SellerTaskOwners_Assignee'],
  ['RulesV2SyncEvents', 'IX_RulesV2SyncEvents_Latest'], ['RulesV2Bindings', 'IX_RulesV2Bindings_Sync'],
  ['RulesV2Occurrences', 'IX_RulesV2Occurrences_Due'], ['RulesV2Occurrences', 'IX_RulesV2Occurrences_Binding'],
];

const uniqueKeys = {
  UX_RulesV2TaskIncidents_Open: 'RuleId,SellerId,CatalogId',
  UX_RulesV2LegacyReviews_Evidence: 'LegacyRuleId,ReviewedBy,SourceHash,ConfigHash,ComparisonHash',
};

function dispatchConfiguration(env) {
  // The API normalizes the global setting at startup before the worker reads it.
  const globalAutomation = env.AUTOMATION_ENABLED !== 'false';
  const rulesDispatch = env.RULES_V2_DISPATCH_ENABLED === 'true';
  const primary = env.NODE_APP_INSTANCE === undefined || env.NODE_APP_INSTANCE === '0';
  return { globalAutomation, rulesDispatch, primary,
    eligibleHere: primary && dispatchEnabled({ AUTOMATION_ENABLED: String(globalAutomation),
      RULES_V2_DISPATCH_ENABLED: env.RULES_V2_DISPATCH_ENABLED }) };
}

const metadata = `
  SELECT name FROM sys.tables WHERE schema_id=SCHEMA_ID('dbo') AND
    (name LIKE 'RulesV2%' OR name IN ('SchemaMigrations','Rulesets','RulesetExecutionLogs','SellerTaskOwners','Sellers','Users'));
  SELECT t.name AS parentName, g.name FROM sys.triggers g JOIN sys.tables t ON t.object_id=g.parent_id
    WHERE t.schema_id=SCHEMA_ID('dbo') AND (t.name LIKE 'RulesV2%' OR t.name='Rulesets') AND g.is_disabled=0;
  SELECT t.name AS parentName, i.name, i.is_unique AS isUnique, i.has_filter AS hasFilter,
    i.filter_definition AS filterDefinition, k.keyColumns
    FROM sys.indexes i JOIN sys.tables t ON t.object_id=i.object_id
    OUTER APPLY (SELECT STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) AS keyColumns
      FROM sys.index_columns ic JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0) k
    WHERE t.schema_id=SCHEMA_ID('dbo') AND (t.name LIKE 'RulesV2%' OR t.name='SellerTaskOwners') AND i.is_disabled=0 AND i.is_hypothetical=0;
  SELECT t.name AS parentName, c.name FROM sys.columns c JOIN sys.tables t ON t.object_id=c.object_id
    WHERE t.schema_id=SCHEMA_ID('dbo') AND t.name IN ('Rulesets','RulesetExecutionLogs','SchemaMigrations','RulesV2RunActions','RulesV2Bindings','SellerTaskOwners');
  SELECT t.name AS parentName, c.name, c.is_disabled AS disabled, c.is_not_trusted AS untrusted
    FROM sys.check_constraints c JOIN sys.tables t ON t.object_id=c.parent_object_id
    WHERE t.schema_id=SCHEMA_ID('dbo') AND (t.name LIKE 'RulesV2%' OR t.name='SellerTaskOwners')
    UNION ALL SELECT t.name, f.name, f.is_disabled, f.is_not_trusted
    FROM sys.foreign_keys f JOIN sys.tables t ON t.object_id=f.parent_object_id
    WHERE t.schema_id=SCHEMA_ID('dbo') AND (t.name LIKE 'RulesV2%' OR t.name='SellerTaskOwners');
  SELECT t.name AS parentName, pc.name AS parentColumn, rt.name AS targetName, rc.name AS targetColumn
    FROM sys.foreign_key_columns fc JOIN sys.tables t ON t.object_id=fc.parent_object_id
    JOIN sys.tables rt ON rt.object_id=fc.referenced_object_id
    JOIN sys.columns pc ON pc.object_id=t.object_id AND pc.column_id=fc.parent_column_id
    JOIN sys.columns rc ON rc.object_id=rt.object_id AND rc.column_id=fc.referenced_column_id
    WHERE t.schema_id=SCHEMA_ID('dbo') AND rt.schema_id=SCHEMA_ID('dbo')
      AND t.name IN ('RulesV2RunActions','RulesV2LegacyCutovers','SellerTaskOwners');`;

function inspectSchema(recordsets) {
  const [tableRows, triggerRows, indexRows, columnRows, constraintRows, keyRows] = recordsets;
  const present = new Set(tableRows.map(r => r.name));
  const legacyInstalled = present.has('Rulesets');
  const issues = [];
  function check(ok, kind, object) {
    if (!ok) issues.push({ kind, object });
  }
  const named = (rows, table, name) => rows.find(r => r.parentName === table && r.name === name);
  for (const table of [...tables, ...(legacyInstalled ? ['RulesetExecutionLogs'] : [])]) {
    check(present.has(table), 'MISSING_TABLE', table);
  }
  if (!legacyInstalled && present.has('RulesetExecutionLogs')) check(false, 'LEGACY_HISTORY_WITHOUT_SOURCE_TABLE', 'RulesetExecutionLogs');
  for (const [table, name] of [...triggers, ...(legacyInstalled ? [['Rulesets', 'TR_Rulesets_RetiredGuard']] : [])]) {
    if (present.has(table)) check(named(triggerRows, table, name), 'MISSING_OR_DISABLED_TRIGGER', table + '.' + name);
  }
  for (const [table, name, unique, filtered] of indexes) {
    if (!present.has(table)) continue;
    const index = named(indexRows, table, name);
    check(index && (unique === undefined || Boolean(index.isUnique) === unique) &&
      (filtered === undefined || Boolean(index.hasFilter) === filtered) &&
      (!unique || index.keyColumns === uniqueKeys[name]) && (!filtered ||
        (index.filterDefinition || '').replace(/[\s\[\]()]/g, '').toLowerCase() === 'closedbyrunidisnull'),
    'MISSING_OR_INVALID_INDEX', table + '.' + name);
  }
  const columns = { SchemaMigrations: ['Name'], RulesV2RunActions: ['IncidentId'],
    RulesV2Bindings: ['LastPlanAttemptUtc','PlanFailureCode'],
    SellerTaskOwners: ['SellerId','AssigneeId','ReviewerId','UpdatedBy','UpdatedAtUtc'] };
  if (legacyInstalled) {
    columns.Rulesets = ['Id', 'Name', 'SellerId', 'IsActive', 'IsAutomated'];
    columns.RulesetExecutionLogs = ['RulesetId', 'ExecutedAt'];
  }
  for (const [table, names] of Object.entries(columns)) {
    if (present.has(table)) for (const name of names) check(named(columnRows, table, name), 'MISSING_COLUMN', table + '.' + name);
  }
  for (const [table,name] of [['RulesV2Runs','CK_RulesV2Runs_Capacity'],['RulesV2RunItems','CK_RulesV2RunItems_OrdinalCapacity']]) {
    if (present.has(table)) check(named(constraintRows,table,name),'MISSING_CONSTRAINT',table+'.'+name);
  }
  if (present.has('RulesV2RunActions')) check(named(constraintRows, 'RulesV2RunActions', 'CK_RulesV2RunActions_KindIncident'),
    'MISSING_CONSTRAINT', 'RulesV2RunActions.CK_RulesV2RunActions_KindIncident');
  if (present.has('RulesV2TaskIncidents')) check(named(constraintRows, 'RulesV2TaskIncidents', 'CK_RulesV2TaskIncidents_SeparateRuns'),
    'MISSING_CONSTRAINT', 'RulesV2TaskIncidents.CK_RulesV2TaskIncidents_SeparateRuns');
  const unhealthy = new Set(constraintRows.filter(r => tables.includes(r.parentName) && (r.disabled || r.untrusted)).map(r => r.parentName));
  for (const table of unhealthy) check(false, 'DISABLED_OR_UNTRUSTED_CONSTRAINT', table);
  for (const [parent, column, target] of [
    ['RulesV2RunActions', 'IncidentId', 'RulesV2TaskIncidents'],
    ['RulesV2LegacyCutovers', 'TargetRuleId', 'RulesV2Rules'],
    ['RulesV2LegacyCutovers', 'ReviewId', 'RulesV2LegacyReviews'],
    ['SellerTaskOwners','SellerId','Sellers'],
    ['SellerTaskOwners','AssigneeId','Users'],
    ['SellerTaskOwners','ReviewerId','Users'],
    ['SellerTaskOwners','UpdatedBy','Users'],
  ]) {
    if (present.has(parent) && present.has(target)) check(keyRows.some(r => r.parentName === parent &&
      r.parentColumn === column && r.targetName === target && r.targetColumn === 'Id'), 'MISSING_FOREIGN_KEY', parent + '.' + column);
  }
  return { issues, legacyInstalled };
}

function countsSql(legacyInstalled) {
  const legacy = legacyInstalled ? `
    (SELECT COUNT(*) FROM dbo.Rulesets) AS legacyRules,
    (SELECT COUNT(*) FROM dbo.Rulesets WHERE IsActive=1 AND IsAutomated=1) AS automatedLegacyRules,
    (SELECT COUNT(*) FROM dbo.RulesV2LegacyCutovers c LEFT JOIN dbo.Rulesets s
      ON c.LegacyRuleId=s.Id COLLATE Latin1_General_100_BIN2
      WHERE s.Id IS NULL OR ISNULL(s.IsActive,1)<>0 OR ISNULL(s.IsAutomated,1)<>0) AS invalidRetirements,
    (SELECT COUNT(*) FROM dbo.RulesV2LegacyActiveRuns a LEFT JOIN dbo.Rulesets s
      ON a.LegacyRuleId=s.Id COLLATE Latin1_General_100_BIN2 WHERE s.Id IS NULL) AS writersWithoutSource`
    : `0 AS legacyRules, 0 AS automatedLegacyRules,
      (SELECT COUNT(*) FROM dbo.RulesV2LegacyCutovers) AS invalidRetirements,
      (SELECT COUNT(*) FROM dbo.RulesV2LegacyActiveRuns) AS writersWithoutSource`;
  return `SELECT ${legacy},
    (SELECT COUNT(*) FROM dbo.RulesV2LegacyReviews) AS savedLegacyReviews,
    (SELECT COUNT(*) FROM dbo.RulesV2LegacyCutovers) AS retiredRules,
    (SELECT COUNT(*) FROM dbo.RulesV2LegacyActiveRuns) AS outstandingLegacyWriters,
    (SELECT COUNT(*) FROM dbo.RulesV2LegacyActiveRuns a JOIN dbo.RulesV2LegacyCutovers c
      ON c.LegacyRuleId=a.LegacyRuleId) AS writersOnRetiredRules,
    (SELECT COUNT(*) FROM dbo.RulesV2Bindings WHERE Enabled=1 AND Kind='SCHEDULE') AS enabledSchedules,
    (SELECT COUNT(*) FROM dbo.RulesV2Bindings WHERE Enabled=1 AND Kind='SCHEDULE'
       AND JSON_VALUE(ConfigJson,'$.endDate') IS NULL) AS ongoingSchedules,
    (SELECT COUNT(*) FROM dbo.RulesV2Bindings WHERE Enabled=1 AND Kind='SCHEDULE'
       AND JSON_VALUE(ConfigJson,'$.endDate') IS NOT NULL) AS finiteSchedules,
    (SELECT COUNT(*) FROM dbo.RulesV2Bindings WHERE Enabled=1 AND PlanFailureCode IS NOT NULL) AS planningErrors,
    (SELECT COUNT(*) FROM dbo.RulesV2Bindings WHERE Enabled=1 AND Kind='POST_SYNC') AS enabledPostSync;`;
}

async function checkReadiness(pool, sql, env = process.env) {
  const tx = new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const access = await tx.request().query(`SET LOCK_TIMEOUT 3000; SET DEADLOCK_PRIORITY LOW;
      SELECT HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','VIEW DEFINITION') AS dbVisible,
        HAS_PERMS_BY_NAME('dbo','SCHEMA','VIEW DEFINITION') AS dboVisible;`);
    if (!access.recordset[0].dbVisible && !access.recordset[0].dboVisible) {
      throw Object.assign(new Error('Metadata visibility is required.'), { code: 'READINESS_METADATA_PERMISSION' });
    }
    const schema = inspectSchema((await tx.request().query(metadata)).recordsets);
    const report = { ready: false, legacyInstalled: schema.legacyInstalled, migrations: null,
      dispatch: dispatchConfiguration(env), counts: null, issues: schema.issues };
    if (!schema.issues.some(i => i.object === 'SchemaMigrations' || i.object === 'SchemaMigrations.Name')) {
      const receipts = await tx.request().input('names', sql.NVarChar(sql.MAX), JSON.stringify(migrations))
        .query('SELECT Name FROM dbo.SchemaMigrations WHERE Name IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@names))');
      const applied = new Set(receipts.recordset.map(r => r.Name));
      report.migrations = migrations.map(name => ({ name, applied: applied.has(name) }));
      for (const item of report.migrations) if (!item.applied) report.issues.push({ kind: 'MISSING_RECEIPT', object: item.name });
    }
    if (!schema.issues.length) {
      report.counts = (await tx.request().query(countsSql(schema.legacyInstalled))).recordset[0];
      if (!schema.legacyInstalled && report.counts.savedLegacyReviews > 0) {
        report.issues.push({ kind: 'LEGACY_REVIEWS_WITHOUT_SOURCE_TABLE', count: report.counts.savedLegacyReviews });
      }
      for (const [field, kind] of [['invalidRetirements', 'RETIRED_SOURCE_MISSING_OR_ENABLED'],
        ['writersWithoutSource', 'LEGACY_WRITER_WITHOUT_SOURCE'], ['writersOnRetiredRules', 'WRITER_ON_RETIRED_RULE']]) {
        if (report.counts[field] > 0) report.issues.push({ kind, count: report.counts[field] });
      }
    }
    report.ready = report.issues.length === 0;
    await tx.commit();
    return report;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}
module.exports = { checkReadiness, dispatchConfiguration };
