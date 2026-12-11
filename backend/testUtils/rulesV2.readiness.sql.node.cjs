'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { checkReadiness } = require('../services/rulesV2/readiness');
const { legacySchema } = require('./rs08MigrationAcceptance.cjs');

test('read-only readiness CLI handles migrated and fresh databases, permissions, missing guards and concurrent retirements', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 120000,
}, async () => {
  const sql = require('mssql');
  const suffix = randomUUID().replaceAll('-', '');
  const database = 'RulesReadiness_' + suffix, reader = 'RulesReader_' + suffix;
  const password = randomUUID() + 'Aa1!';
  const admin = await new sql.ConnectionPool({ server:'127.0.0.1', user:'sa', password:process.env.ADS_TEST_SQL_PASSWORD,
    options:{ encrypt:false, trustServerCertificate:true } }).connect();
  let pool, databaseCreated = false, loginCreated = false;
  try {
    await admin.request().query('CREATE DATABASE [' + database + '] COLLATE SQL_Latin1_General_CP1_CI_AS');
    databaseCreated = true;
    // All names and credentials here are generated for this disposable SQL instance.
    await admin.request().query('CREATE LOGIN [' + reader + "] WITH PASSWORD='" + password + "'");
    loginCreated = true;
    pool = await new sql.ConnectionPool({ server:'127.0.0.1', user:'sa', password:process.env.ADS_TEST_SQL_PASSWORD,
      database, options:{ encrypt:false, trustServerCertificate:true } }).connect();
    const run = statement => pool.request().query(statement);
    const inspect = () => checkReadiness(pool, sql, {});
    const cli = (args=[]) => {
      const proc = spawnSync(process.execPath, [path.join(__dirname, '../scripts/checkRulesetsReadiness.js'), ...args], {
        env: { ...process.env, DB_SERVER:'127.0.0.1', DB_NAME:database, DB_PORT:'1433', DB_USER:reader,
          DB_PASSWORD:password, DB_TRUST_SERVER_CERT:'true', DB_ENCRYPT:'false' }, encoding:'utf8', timeout:20000,
      });
      if (proc.error) throw proc.error;
      assert.ok(!proc.stdout.includes(password) && !proc.stderr.includes(password));
      assert.ok(!proc.stdout.includes(reader) && !proc.stderr.includes(reader));
      return { status:proc.status, report:JSON.parse(proc.status===1 ? proc.stderr : proc.stdout) };
    };
    await run('CREATE USER [' + reader + '] FOR LOGIN [' + reader + ']; ALTER ROLE db_datareader ADD MEMBER [' + reader + ']');
    const unseen = cli();
    assert.equal(unseen.status,1);
    assert.match(unseen.report.error,/VIEW DEFINITION/);
    await run('GRANT VIEW DEFINITION ON SCHEMA::dbo TO [' + reader + ']');
    const empty = cli();
    assert.equal(empty.status,2);
    assert.ok(empty.report.issues.some(i => i.kind === 'MISSING_TABLE' && i.object === 'SchemaMigrations'));
    assert.equal(empty.report.counts,null);
    await run('CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN SYSUTCDATETIME(); END');
    await run(`CREATE TABLE dbo.SchemaMigrations(Name nvarchar(200) PRIMARY KEY);
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY);
      CREATE TABLE dbo.Sellers(Id varchar(50) PRIMARY KEY);
      CREATE TABLE dbo.PemsTaskInstances(Id varchar(50) PRIMARY KEY,ReplacementVersionId varchar(50),ViewDefinitionSnapshot nvarchar(max));
      CREATE TABLE dbo.PemsTaskCatalogItems(TaskInstanceId varchar(50),SellerId varchar(50),Marketplace varchar(50),
        CatalogId varchar(50),AsinCode nvarchar(100));`);
    for (const name of ['149_rules_v2_lifecycle','150_rules_v2_execution','151_rules_v2_tasks','152_rules_v2_dispatch','153_rules_v2_legacy_cutover','154_seller_task_owner','155_rules_v2_ongoing_dispatch','156_rules_v2_alert_actions','157_rules_v2_run_capacity']) {
      await require('../migrations/' + name).up(pool);
      await pool.request().input('name',sql.NVarChar(200),name+'.js').query('INSERT dbo.SchemaMigrations VALUES(@name)');
    }
    const clean = cli();
    assert.equal(clean.status,0);
    assert.equal(clean.report.legacyInstalled,false);
    assert.equal(clean.report.migrations.length,9);
    assert.equal(clean.report.counts.retiredRules,0);
    assert.equal(clean.report.counts.enabledSchedules,0);
    assert.equal(cli(['unknown']).status,1);
    await run("DELETE dbo.SchemaMigrations WHERE Name='152_rules_v2_dispatch.js'");
    assert.deepEqual((await inspect()).issues,[{kind:'MISSING_RECEIPT',object:'152_rules_v2_dispatch.js'}]);
    await run("INSERT dbo.SchemaMigrations VALUES ('152_rules_v2_dispatch.js')");
    await run('DISABLE TRIGGER dbo.TR_RulesV2RunActions_TaskLink ON dbo.RulesV2RunActions');
    assert.ok((await inspect()).issues.some(i=>i.kind==='MISSING_OR_DISABLED_TRIGGER' && i.object.endsWith('TaskLink')));
    await run('ENABLE TRIGGER dbo.TR_RulesV2RunActions_TaskLink ON dbo.RulesV2RunActions');
    await run('ALTER TABLE dbo.RulesV2RunActions NOCHECK CONSTRAINT CK_RulesV2RunActions_KindIncident');
    assert.ok((await inspect()).issues.some(i=>i.kind==='DISABLED_OR_UNTRUSTED_CONSTRAINT'));
    await run('ALTER TABLE dbo.RulesV2RunActions WITH CHECK CHECK CONSTRAINT CK_RulesV2RunActions_KindIncident');
    await run('ALTER INDEX IX_RulesV2Updated ON dbo.RulesV2Rules DISABLE');
    assert.ok((await inspect()).issues.some(i=>i.kind==='MISSING_OR_INVALID_INDEX' && i.object.endsWith('IX_RulesV2Updated')));
    await run('ALTER INDEX IX_RulesV2Updated ON dbo.RulesV2Rules REBUILD');
    await run(`DROP INDEX UX_RulesV2TaskIncidents_Open ON dbo.RulesV2TaskIncidents;
      CREATE UNIQUE INDEX UX_RulesV2TaskIncidents_Open ON dbo.RulesV2TaskIncidents(RuleId,SellerId,CatalogId)
      WHERE ClosedByRunId IS NOT NULL`);
    assert.ok((await inspect()).issues.some(i=>i.kind==='MISSING_OR_INVALID_INDEX' && i.object.endsWith('Incidents_Open')));
    await run('DROP INDEX UX_RulesV2TaskIncidents_Open ON dbo.RulesV2TaskIncidents');
    await require('../migrations/151_rules_v2_tasks').up(pool);
    const review = randomUUID();
    await pool.request().input('review',sql.UniqueIdentifier,review).query(`INSERT dbo.RulesV2LegacyReviews
      (Id,LegacyRuleId,ReviewedBy,SourceHash,ConfigHash,ComparisonHash,ConfigJson,ComparisonJson,EqualResults,WasActive,WasAutomated)
      VALUES(@review,'old','owner',REPLICATE('a',64),REPLICATE('b',64),REPLICATE('c',64),N'{}',N'{}',1,1,1)`);
    assert.deepEqual((await inspect()).issues,[{kind:'LEGACY_REVIEWS_WITHOUT_SOURCE_TABLE',count:1}]);
    await run(legacySchema);
    assert.ok((await inspect()).issues.some(i => i.object === 'Rulesets.TR_Rulesets_RetiredGuard'));
    await require('../migrations/153_rules_v2_legacy_cutover').up(pool);
    await run(`INSERT dbo.Rulesets(Id,Name,Type,SellerId,Rules,IsActive,IsAutomated)
      VALUES('old','Old','ASIN','s',N'[]',1,1);
      INSERT dbo.RulesV2LegacyActiveRuns(RunId,LegacyRuleId) VALUES(NEWID(),'old');`);
    const before = await inspect();
    assert.equal(before.ready,true);
    assert.equal(before.counts.outstandingLegacyWriters,1);
    const tx = new sql.Transaction(pool);
    await tx.begin();
    let observation;
    try {
      await tx.request().input('review',sql.UniqueIdentifier,review).query(`
        DELETE dbo.RulesV2LegacyActiveRuns WHERE LegacyRuleId='old';
        UPDATE dbo.Rulesets SET IsActive=0,IsAutomated=0 WHERE Id='old';
        INSERT dbo.RulesV2Rules(Id,CreatedBy,State,Revision,DraftVersion) VALUES('replacement','owner','DRAFT',1,1);
        INSERT dbo.RulesV2Versions(RuleId,Version,Name,ConfigJson,ConfigHash,CreatedBy)
          VALUES('replacement',1,'Replacement',N'{}',REPLICATE('b',64),'owner');
        INSERT dbo.RulesV2LegacyCutovers(LegacyRuleId,TargetRuleId,ReviewId,AppliedBy)
          VALUES('old','replacement',@review,'owner');`);
      observation = inspect();
      await tx.commit();
    } catch (err) { await tx.rollback().catch(()=>{}); throw err; }
    const after = await observation;
    assert.equal(after.ready,true);
    assert.deepEqual([after.counts.retiredRules, after.counts.automatedLegacyRules, after.counts.outstandingLegacyWriters],[1,0,0]);
    await run(`DISABLE TRIGGER dbo.TR_Rulesets_RetiredGuard ON dbo.Rulesets;
      UPDATE dbo.Rulesets SET IsAutomated=1 WHERE Id='old';
      ENABLE TRIGGER dbo.TR_Rulesets_RetiredGuard ON dbo.Rulesets;
      INSERT dbo.RulesV2LegacyActiveRuns(RunId,LegacyRuleId) VALUES(NEWID(),'old'),(NEWID(),'missing');`);
    const invalid = cli();
    assert.equal(invalid.status,2);
    assert.deepEqual(invalid.report.issues.map(i=>i.kind).sort(), [
      'RETIRED_SOURCE_MISSING_OR_ENABLED','LEGACY_WRITER_WITHOUT_SOURCE','WRITER_ON_RETIRED_RULE',
    ].sort());
    assert.equal(invalid.report.counts.retiredRules,1);
    await run('DROP TABLE dbo.Rulesets');
    assert.ok((await inspect()).issues.some(i => i.kind === 'LEGACY_HISTORY_WITHOUT_SOURCE_TABLE'));
  } finally {
    if (pool) await pool.close();
    try {
      if (databaseCreated) await admin.request().query('ALTER DATABASE ['+database+'] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ['+database+']');
      if (loginCreated) await admin.request().query('DROP LOGIN ['+reader+']');
    } finally { await admin.close(); }
  }
});
