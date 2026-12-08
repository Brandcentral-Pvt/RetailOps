'use strict';

const assert = require('node:assert/strict');

const legacySchema = `
  CREATE TABLE dbo.Rulesets (
    Id varchar(50) COLLATE Latin1_General_100_BIN2 NOT NULL PRIMARY KEY, Name nvarchar(200) NOT NULL,
    Type varchar(30) NOT NULL, SellerId varchar(50) NULL, Rules nvarchar(max) NOT NULL, Scope nvarchar(max) NULL,
    IsActive bit NOT NULL, IsAutomated bit NOT NULL, RunFrequency varchar(30), RunTime varchar(30),
    UpdatedAt datetime2 DEFAULT dbo.GetEnvDate(), LastRunAt datetime2, TotalRunCount int DEFAULT 0,
    LastRunSummary nvarchar(max)
  );
  CREATE TABLE dbo.RulesetExecutionLogs (Id varchar(50) PRIMARY KEY, RulesetId varchar(50),
    Summary nvarchar(200), ExecutedAt datetime2 NOT NULL DEFAULT dbo.GetEnvDate());`;

async function verifyLegacyMigration({ rules, draft, sql, pool, permissions }) {
  const sqlQuery = statement => pool.request().query(statement);
  const target = { actorId:'admin', legacyId:'legacyA' };
  const oldAction = { actionType:'create_task' };
  const source = [{ isActive:true, conditions:[{ attribute:'stockLevel', operator:'=', value:'0' }], action:oldAction }];
  await pool.request().input('rules',sql.NVarChar(sql.MAX),JSON.stringify(source)).query(`
    INSERT dbo.Rulesets(Id,Name,Type,SellerId,Rules,Scope,IsActive,IsAutomated,RunFrequency,RunTime)
      VALUES('legacyA','Stock check','ASIN','s1',@rules,'{"applyTo":"all"}',1,1,'Daily','08 AM'),
            ('legacyB','Unscoped check','ASIN',NULL,@rules,'{"applyTo":"all"}',1,0,NULL,NULL);
    INSERT dbo.RulesetExecutionLogs(Id,RulesetId,Summary,ExecutedAt)
      VALUES('log1','legacyA','previous execution',DATEADD(day,-2,dbo.GetEnvDate()));
    UPDATE dbo.Rulesets SET TotalRunCount=1, LastRunAt=DATEADD(day,-2,dbo.GetEnvDate()) WHERE Id='legacyA';`);
  const list = await rules.listLegacyRules({ actorId:'admin', page:1, limit:1 });
  assert.equal(list.rules.length,1);
  assert.equal(list.pagination.total,2);
  assert.equal(list.rules[0].status,'NEEDS_TEMPLATE');
  assert.deepEqual(list.rules[0].legacyActions,['create_task']);
  assert.equal((await rules.getLegacyMapping({ ...target, legacyId:'legacyB' })).status,'BLOCKED');
  assert.equal((await rules.getLegacyMapping(target)).sellerName,'One');
  const archived = await rules.listLegacyHistory(target);
  assert.equal(archived.pagination.total,1);
  assert.deepEqual(archived.history.map(item=>[item.id,item.status,item.matched,item.actioned]),
    [['log1','RECORDED',null,null]]);
  await assert.rejects(rules.listLegacyHistory({...target,actorId:'worker'}),{status:403});
  await assert.rejects(rules.listLegacyHistory({...target,legacyId:'missing'}),{status:404});
  const compare = () => rules.compareLegacyMapping({ ...target, input:{ templateVersionId:draft.id } });
  const apply = (reviewId, actorId='admin') => rules.applyLegacyMapping({ ...target, actorId, input:{ reviewId, confirm:true } });

  await assert.rejects(rules.listLegacyRules({ actorId:'worker' }),{ status:403 });
  await assert.rejects(rules.compareLegacyMapping({ ...target, actorId:'reader', input:{templateVersionId:draft.id} }),{ status:403 });
  await assert.rejects(rules.compareLegacyMapping({ ...target, legacyId:'legacyB', input:{templateVersionId:draft.id} }),{ status:400 });
  await assert.rejects(rules.compareLegacyMapping({ ...target, input:{templateVersionId:draft.id,skipComparison:true} }),{ status:400 });
  await assert.rejects(rules.applyLegacyMapping({ ...target, input:{reviewId:'invalid',confirm:true} }),{ status:400 });

  await sqlQuery("UPDATE dbo.Asins SET Status='Error' WHERE Id='positive'");
  const difference = await compare();
  assert.equal(difference.comparison.equal,false);
  assert.equal(difference.comparison.scopeOnlyLegacy,1);
  await assert.rejects(apply(difference.reviewId),{ status:409 });
  await sqlQuery("UPDATE dbo.Asins SET Status='Active' WHERE Id='positive'");
  const first = await compare();
  assert.equal(first.comparison.equal,true);
  assert.equal(first.comparison.legacyMatched,1);
  assert.deepEqual((await compare()).reviewId,first.reviewId);
  await assert.rejects(apply(first.reviewId,'reader'),{ status:404 });
  await sqlQuery("UPDATE dbo.Rulesets SET Name='Reviewed stock check' WHERE Id='legacyA'");
  await assert.rejects(apply(first.reviewId),{ status:409 });

  const changedRule = await compare();
  await sqlQuery("UPDATE dbo.Asins SET StockLevel=8 WHERE Id='positive'");
  await assert.rejects(apply(changedRule.reviewId),{ status:409 });
  const current = await compare();
  assert.notEqual(current.comparison.digest,changedRule.comparison.digest);
  const original = permissions.admin;
  try {
    permissions.admin=['rules_view','rules_manage','asinmanager_view'];
    await assert.rejects(apply(current.reviewId),{ status:403 });
  } finally { permissions.admin=original; }
  await sqlQuery("INSERT dbo.RulesV2LegacyActiveRuns(RunId,LegacyRuleId) VALUES(NEWID(),'legacyA')");
  await assert.rejects(apply(current.reviewId),{ status:409 });
  // Direct SQL must also reject an otherwise valid marker while the old writer is running.
  const direct = new sql.Transaction(pool);
  await direct.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await direct.request().input('review',sql.UniqueIdentifier,current.reviewId).query(`
      UPDATE dbo.Rulesets SET IsActive=0, IsAutomated=0 WHERE Id='legacyA';
      INSERT dbo.RulesV2Rules(Id,CreatedBy,State,Revision,DraftVersion) VALUES('test-direct','admin','DRAFT',1,1);
      INSERT dbo.RulesV2Versions(RuleId,Version,Name,ConfigJson,ConfigHash,CreatedBy)
        SELECT 'test-direct',1,JSON_VALUE(ConfigJson,'$.name'),ConfigJson,ConfigHash,'admin'
        FROM dbo.RulesV2LegacyReviews WHERE Id=@review;`);
    await assert.rejects(direct.request().input('review',sql.UniqueIdentifier,current.reviewId)
      .query("INSERT dbo.RulesV2LegacyCutovers(LegacyRuleId,TargetRuleId,ReviewId,AppliedBy) VALUES('legacyA','test-direct',@review,'admin')"),
    error => [error,...(error.precedingErrors || [])].some(e => e.number === 54080));
  } finally { await direct.rollback().catch(() => {}); }
  // A completed execution writes UpdatedAt even when every reviewed setting is unchanged.
  await sqlQuery(`INSERT dbo.RulesetExecutionLogs(Id,RulesetId,Summary) VALUES('log2','legacyA','completed execution');
    UPDATE dbo.Rulesets SET LastRunAt=dbo.GetEnvDate(), TotalRunCount=TotalRunCount+1,
    LastRunSummary=N'{"totalMatched":1}', UpdatedAt=DATEADD(second,1,UpdatedAt) WHERE Id='legacyA';
    DELETE dbo.RulesV2LegacyActiveRuns WHERE LegacyRuleId='legacyA'`);
  assert.equal((await compare()).reviewId,current.reviewId);
  const taskCount = async () => (await sqlQuery('SELECT COUNT(*) n FROM dbo.PemsTaskInstances')).recordset[0].n;
  const tasksBefore = await taskCount();
  assert.equal((await sqlQuery('SELECT COUNT(*) n FROM dbo.RulesV2Rules')).recordset[0].n,0);

  // Fail the last write and prove the legacy disable, new draft, audit and receipt all roll back.
  await sqlQuery(`CREATE OR ALTER TRIGGER dbo.TR_Test_RejectCutover ON dbo.RulesV2LegacyCutovers AFTER INSERT
    AS BEGIN THROW 54099,'Injected cutover write failure.',1; END;`);
  await assert.rejects(apply(current.reviewId));
  assert.deepEqual((await sqlQuery("SELECT IsActive,IsAutomated FROM dbo.Rulesets WHERE Id='legacyA'")).recordset[0],
    { IsActive:true,IsAutomated:true });
  assert.deepEqual((await sqlQuery(`SELECT (SELECT COUNT(*) FROM dbo.RulesV2Rules) AS rules,
    (SELECT COUNT(*) FROM dbo.RulesV2Versions) AS versions,(SELECT COUNT(*) FROM dbo.RulesV2Receipts) AS receipts`)).recordset[0],
    { rules:0, versions:0, receipts:0 });
  await sqlQuery('DROP TRIGGER dbo.TR_Test_RejectCutover');
  const responses = await Promise.all([apply(current.reviewId),apply(current.reviewId)]);
  assert.equal(responses[0].targetRuleId,responses[1].targetRuleId);
  assert.equal(responses.filter(r => r.replayed).length,1);
  const migrated = await rules.getLegacyMapping(target);
  assert.equal(migrated.status,'MIGRATED');
  assert.equal(migrated.targetRuleId,responses[0].targetRuleId);
  assert.deepEqual([migrated.isActive,migrated.isAutomated],[false,false]);
  assert.equal((await rules.getLegacyMapping({...target,actorId:'reader'})).targetRuleId,null);
  assert.equal((await rules.listLegacyRules({actorId:'admin'})).rules.find(r=>r.id==='legacyA').status,'MIGRATED');
  const { readRulesetStats } = require('../controllers/rulesetController');
  assert.deepEqual(await readRulesetStats(pool), { total:2, active:1, autoRun:0, paused:0, retired:1, runs24h:1 });
  const detail = await rules.detail({ actorId:'admin',ruleId:migrated.targetRuleId });
  assert.equal(detail.state,'DRAFT');
  assert.equal(detail.publishedVersion,null);
  assert.deepEqual(detail.draft.config,current.config);
  assert.equal((await rules.listRuns({ actorId:'admin', ruleId:migrated.targetRuleId })).pagination.total,0);
  assert.deepEqual((await sqlQuery(`SELECT (SELECT COUNT(*) FROM dbo.RulesV2Bindings) AS triggers,
    (SELECT COUNT(*) FROM dbo.RulesV2Occurrences) AS occurrences`)).recordset[0],{triggers:0,occurrences:0});
  assert.equal(await taskCount(),tasksBefore);
  assert.equal((await sqlQuery("SELECT Summary FROM dbo.RulesetExecutionLogs WHERE Id='log1'")).recordset[0].Summary,'previous execution');
  await assert.rejects(sqlQuery("UPDATE dbo.Rulesets SET IsAutomated=1 WHERE Id='legacyA'"));
  await assert.rejects(sqlQuery("DELETE dbo.Rulesets WHERE Id='legacyA'"));
  await assert.rejects(sqlQuery("DELETE dbo.RulesV2LegacyCutovers WHERE LegacyRuleId='legacyA'"));
  await assert.rejects(sqlQuery("DELETE dbo.RulesV2LegacyReviews WHERE LegacyRuleId='legacyA'"));
  await assert.rejects(apply(changedRule.reviewId),{status:409});
  await assert.rejects(compare(),{status:409});
  await sqlQuery("UPDATE dbo.Asins SET StockLevel=7 WHERE Id='positive'");
}

module.exports = { legacySchema, verifyLegacyMigration };
