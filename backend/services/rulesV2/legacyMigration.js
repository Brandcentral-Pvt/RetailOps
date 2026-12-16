'use strict';

const { randomUUID } = require('node:crypto');
const { id, invalid } = require('./contract');
const { hash, conflict } = require('./lifecycle');
const { pagination } = require('../tasks/corePersistence');
const { grant } = require('../tasks/currentAccess');
const { canManageRuleTasks } = require('./ruleTasks');
const { byKey } = require('./sources/registry');
const { assess, compare } = require('./legacyMapping');
const { lockLegacyRule, assertLegacyIdle } = require('./legacyWriterGuard');

const missing = message => Object.assign(new Error(message), { status:404 });
const forbidden = () => Object.assign(new Error('Current access does not allow this migration.'), { status:403 });

function body(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) {
    throw invalid('Unsupported migration request.');
  }
}

function sourceHash(rule) {
  // The legacy executor also writes UpdatedAt when saving its run summary.
  // Fingerprint the definition itself so a finished run preserves a valid review.
  const columns = ['Id','Name','CreatedAt','CreatedBy','Description','Rules','Conditions','Actions','Type',
    'SellerId','IsActive','IsAutomated','UsingDataFrom','ExcludeDays','RunFrequency','RunTime','Scope',
    'ConflictResolution','EmailOnRun','EmailOnAction','EmailAddress'];
  return hash(columns.map(key => rule[key] ?? null));
}

const selection = `SELECT r.*, s.Name AS SellerName,
  c.ReviewId AS CutoverReview, c.TargetRuleId AS CutoverTarget, c.AppliedBy AS CutoverActor, c.AppliedAtUtc AS CutoverAtUtc,
  JSON_VALUE(d.ConfigJson,'$.source') AS DraftSource, JSON_VALUE(d.ConfigJson,'$.action') AS DraftAction,
  t.State AS TargetState, t.PublishedVersion AS LiveVersion, JSON_VALUE(p.ConfigJson,'$.source') AS LiveSource, JSON_VALUE(p.ConfigJson,'$.action') AS LiveAction
  FROM dbo.Rulesets r LEFT JOIN dbo.Sellers s ON s.Id=r.SellerId COLLATE DATABASE_DEFAULT
  LEFT JOIN dbo.RulesV2LegacyCutovers c ON c.LegacyRuleId=r.Id COLLATE Latin1_General_100_BIN2
  LEFT JOIN dbo.RulesV2Rules t ON t.Id=c.TargetRuleId
  LEFT JOIN dbo.RulesV2Versions d ON d.RuleId=t.Id AND d.Version=t.DraftVersion
  LEFT JOIN dbo.RulesV2Versions p ON p.RuleId=t.Id AND p.Version=t.PublishedVersion`;

function canReadTarget(row, user) {
  const allowed = (source, action) => byKey.get(source)?.capabilities.every(capability => grant(user, capability))
    && (action === 'REPORT' || (action === 'CREATE_TASK' && canManageRuleTasks(user)));
  return row.CutoverTarget && allowed(row.DraftSource,row.DraftAction)
    && (row.LiveVersion == null || allowed(row.LiveSource,row.LiveAction));
}

function describe(row, user, detail = false) {
  const mapping = assess(row);
  const targetRuleId = canReadTarget(row,user) ? row.CutoverTarget : null;
  const rule = { id:row.Id, name:row.Name, sellerId:row.SellerId, sellerIds:mapping.sellerIds,
    sellerName:row.SellerName, isActive:Boolean(row.IsActive), isAutomated:Boolean(row.IsAutomated),
    runFrequency:row.RunFrequency, runTime:row.RunTime, lastRunAt:row.LastRunAt ?? null,
    totalRunCount:row.TotalRunCount == null ? null : Number(row.TotalRunCount), status:row.CutoverTarget ? 'MIGRATED' : mapping.status,
    reasons:mapping.reasons, warnings:mapping.warnings, legacyActions:mapping.legacyActions, targetRuleId, targetState:targetRuleId ? row.TargetState : null,
    migratedAtUtc:row.CutoverAtUtc ?? null };
  if (detail) {
    rule.definitionFingerprint = sourceHash(row);
    rule.config = mapping.config;
    rule.mappedCondition = mapping.mappedCondition ?? null;
    rule.cutover = row.CutoverTarget ? { legacyId:row.Id, targetRuleId, appliedBy:row.CutoverActor,
      appliedAtUtc:row.CutoverAtUtc, targetState:targetRuleId ? row.TargetState : null, reviewId:row.CutoverActor === user.Id ? row.CutoverReview : null } : null;
  }
  return rule;
}

function makeLegacyMigration({ sql, db, authorize, portfolio, mutateInTransaction }) {
  const sourceRequest = (tx, legacyId) => tx.request().input('legacy',sql.VarChar(50),id(legacyId));

  async function authorizeMigration(tx, actorId) {
    const user = await authorize(tx,actorId,true);
    const status = (await tx.request().query(`SELECT
      CASE WHEN OBJECT_ID('dbo.Rulesets','U') IS NULL THEN 0 ELSE 1 END AS present,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.SchemaMigrations WHERE Name='153_rules_v2_legacy_cutover.js')
        AND OBJECT_ID('dbo.RulesV2LegacyReviews','U') IS NOT NULL
        AND OBJECT_ID('dbo.RulesV2LegacyActiveRuns','U') IS NOT NULL
        AND OBJECT_ID('dbo.RulesV2LegacyCutovers','U') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM (VALUES
          ('dbo.Rulesets','TR_Rulesets_RetiredGuard'),('dbo.RulesV2LegacyReviews','TR_RulesV2LegacyReviews_Immutable'),
          ('dbo.RulesV2LegacyCutovers','TR_RulesV2LegacyCutovers_Guard')) g(tbl,trg)
          WHERE NOT EXISTS(SELECT 1 FROM sys.triggers t WHERE t.parent_id=OBJECT_ID(g.tbl)
            AND t.name=g.trg AND t.is_disabled=0)) THEN 1 ELSE 0 END AS ready`)).recordset[0];
    if (status.present && !status.ready) {
      throw Object.assign(new Error('Legacy migration protections are unavailable. Verify migration 153.'), { status:503 });
    }
    return { user, present:status.present };
  }

  async function source(tx, legacyId) {
    const row = (await sourceRequest(tx,legacyId).query(selection + ' WHERE r.Id=@legacy')).recordset[0];
    if (!row) throw missing('Legacy rule not found.');
    return row;
  }

  // Rules with a mandatory seller predicate may not have a Rulesets.SellerId.
  // Resolve the mapped seller name only for the returned authorized records.
  async function resolveMappedSellerNames(tx,rules) {
    const ids = [...new Set(rules.filter(rule=>!rule.sellerName && rule.sellerIds?.length===1).map(rule=>rule.sellerIds[0]))];
    if (!ids.length) return rules;
    const result = await tx.request().input('sellerIds',sql.NVarChar(sql.MAX),JSON.stringify(ids)).query(
      "SELECT Id,Name FROM dbo.Sellers WHERE Id IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@sellerIds))");
    const names = new Map(result.recordset.map(row=>[row.Id,row.Name]));
    return rules.map(rule=>rule.sellerName || !names.has(rule.sellerIds?.[0]) ? rule : {...rule,sellerName:names.get(rule.sellerIds[0])});
  }

  // Global migration managers only. Counts and filtered pages use persisted
  // cutover markers, never infer retirement from an inactive flag.
  function listLegacyRules({ actorId, page=1, limit=25, search='', state='ALL' }) {
    const { skip } = pagination(page,limit);
    if (typeof search !== 'string' || search.length > 100 || /[\u0000-\u001f\u007f]/.test(search))
      throw invalid('Search must contain at most 100 characters.');
    if (!['ALL','PENDING','ACTIVE','PAUSED','MIGRATED'].includes(state))
      throw invalid('Choose a supported migration filter.');
    const emptySummary = { total:0, pending:0, active:0, paused:0, migrated:0 };
    const inventory = `FROM dbo.Rulesets r
      LEFT JOIN dbo.Sellers s ON s.Id=r.SellerId COLLATE DATABASE_DEFAULT
      LEFT JOIN dbo.RulesV2LegacyCutovers c ON c.LegacyRuleId=r.Id COLLATE Latin1_General_100_BIN2`;
    const filter = ` WHERE (@search='' OR CHARINDEX(@search,r.Name)>0
      OR CHARINDEX(@search,r.Id)>0 OR CHARINDEX(@search,s.Name)>0 OR CHARINDEX(@search,r.SellerId)>0)
      AND (@state='ALL' OR (@state='MIGRATED' AND c.LegacyRuleId IS NOT NULL)
        OR (c.LegacyRuleId IS NULL AND (@state='PENDING'
          OR (@state='ACTIVE' AND r.IsActive=1)
          OR (@state='PAUSED' AND ISNULL(r.IsActive,0)=0))))`;
    return db.transaction(async tx => {
      const { user, present } = await authorizeMigration(tx,actorId);
      if (!present) return { rules:[], summary:emptySummary, pagination:{page,limit,total:0} };
      const result = await tx.request().input('skip',sql.Int,skip).input('take',sql.Int,limit)
        .input('search',sql.NVarChar(100),search.trim()).input('state',sql.VarChar(12),state).query(`
        SELECT COUNT_BIG(*) total,
          COUNT_BIG(CASE WHEN c.LegacyRuleId IS NULL THEN 1 END) pending,
          COUNT_BIG(CASE WHEN c.LegacyRuleId IS NULL AND r.IsActive=1 THEN 1 END) active,
          COUNT_BIG(CASE WHEN c.LegacyRuleId IS NULL AND ISNULL(r.IsActive,0)=0 THEN 1 END) paused,
          COUNT_BIG(CASE WHEN c.LegacyRuleId IS NOT NULL THEN 1 END) migrated ${inventory};
        SELECT COUNT_BIG(*) AS total ${inventory} ${filter};
        ${selection} ${filter} ORDER BY r.Name,r.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
      const summary = Object.fromEntries(Object.keys(emptySummary).map(key=>[key,Number(result.recordsets[0][0][key])]));
      return { rules:await resolveMappedSellerNames(tx,result.recordsets[2].map(row => describe(row,user))), summary,
        pagination:{ page, limit, total:Number(result.recordsets[1][0].total) } };
    });
  }

  function getLegacyMapping({ actorId, legacyId }) {
    return db.transaction(async tx => {
      const { user, present } = await authorizeMigration(tx,actorId);
      if (!present) throw missing('Legacy rule not found.');
      const [rule] = await resolveMappedSellerNames(tx,[describe(await source(tx,legacyId),user,true)]);
      return rule;
    });
  }

  // The old execution history remains read-only in the unified workspace.
  // Fetch it through the V2 manager authorization boundary. Never expose raw
  // old actions, SQL error details, or legacy writer endpoints.
  function listLegacyHistory({ actorId, legacyId, page = 1, limit = 25 }) {
    const { skip } = pagination(page, limit);
    return db.transaction(async tx => {
      const { present } = await authorizeMigration(tx, actorId);
      if (!present) throw missing('Legacy rule not found.');
      const rule = await source(tx, legacyId);
      const available = (await tx.request().query(
        "SELECT CASE WHEN OBJECT_ID('dbo.RulesetExecutionLogs','U') IS NULL THEN 0 ELSE 1 END available"))
        .recordset[0]?.available === 1;
      if (!available) return {history:[],pagination:{page,limit,total:0}};
      const result = await sourceRequest(tx, rule.Id)
        .input('skip', sql.Int, skip).input('take', sql.Int, limit).query(`
          SELECT COUNT_BIG(*) total FROM dbo.RulesetExecutionLogs WHERE RulesetId=@legacy;
          SELECT * FROM dbo.RulesetExecutionLogs WHERE RulesetId=@legacy
          ORDER BY ExecutedAt DESC,Id DESC OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
      const history = result.recordsets[1].map(row => ({
        id: row.Id, executedAt: row.ExecutedAt,
        status: row.Status === 'SUCCESS' ? 'SUCCESS' : row.Status ? 'FAILED' : 'RECORDED',
        matched: row.MatchedCount == null ? null : Number.isFinite(Number(row.MatchedCount)) ? Number(row.MatchedCount) : null,
        actioned: row.ActionedCount == null ? null : Number.isFinite(Number(row.ActionedCount)) ? Number(row.ActionedCount) : null,
        trigger: row.TriggeredBy === 'automated' ? 'Automatic' : row.TriggeredBy === 'manual' ? 'Manual' : 'Recorded',
      }));
      return {history,pagination:{page,limit,total:Number(result.recordsets[0][0].total)}};
    });
  }

  async function compareLegacyMapping({ actorId, legacyId, input }) {
    body(input,['templateVersionId']);
    const options = Object.hasOwn(input,'templateVersionId') ? { templateVersionId:id(input.templateVersionId) } : {};
    return db.transaction(async tx => {
      const { user, present } = await authorizeMigration(tx,actorId);
      if (!present) throw missing('Legacy rule not found.');
      const row = await source(tx,legacyId);
      if (row.CutoverTarget) throw conflict('This rule has already moved.');
      const mapping = assess(row,options);
      if (mapping.status !== 'READY') throw invalid(mapping.reasons[0] || 'Select an approved task template to compare.');
      await portfolio(tx,user,mapping.config,true);
      const comparison = await compare(tx,sql,row,mapping.config);
      const receipt = await sourceRequest(tx,row.Id).input('newReview',sql.UniqueIdentifier,randomUUID()).input('actor',sql.VarChar(50),user.Id)
        .input('sourceHash',sql.Char(64),sourceHash(row)).input('configHash',sql.Char(64),hash(mapping.config))
        .input('comparisonHash',sql.Char(64),comparison.digest).input('equal',sql.Bit,comparison.equal)
        .input('wasActive',sql.Bit,Boolean(row.IsActive)).input('wasAutomated',sql.Bit,Boolean(row.IsAutomated))
        .input('config',sql.NVarChar(sql.MAX),JSON.stringify(mapping.config))
        .input('comparison',sql.NVarChar(sql.MAX),JSON.stringify(comparison)).query(`
          DECLARE @review uniqueidentifier=(SELECT Id FROM dbo.RulesV2LegacyReviews WITH(UPDLOCK,HOLDLOCK)
            WHERE LegacyRuleId=@legacy AND ReviewedBy=@actor AND SourceHash=@sourceHash
              AND ConfigHash=@configHash AND ComparisonHash=@comparisonHash);
          IF @review IS NULL BEGIN
            SET @review=@newReview;
            INSERT dbo.RulesV2LegacyReviews(Id,LegacyRuleId,ReviewedBy,SourceHash,ConfigHash,ComparisonHash,ConfigJson,
              ComparisonJson,EqualResults,WasActive,WasAutomated)
            VALUES(@review,@legacy,@actor,@sourceHash,@configHash,@comparisonHash,@config,@comparison,@equal,@wasActive,@wasAutomated);
          END;
          SELECT @review AS id;`);
      return { reviewId:String(receipt.recordset[0].id).toLowerCase(), legacyId:row.Id, config:mapping.config, comparison,
        warnings:mapping.warnings, legacyActions:mapping.legacyActions };
    });
  }

  async function applyLegacyMapping({ actorId, legacyId, input }) {
    body(input,['reviewId','confirm']);
    if (input.confirm !== true || typeof input.reviewId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.reviewId)) {
      throw invalid('Confirm the recorded comparison first.');
    }
    const reviewId = input.reviewId.toLowerCase();
    return db.transaction(async tx => {
      const { user, present } = await authorizeMigration(tx,actorId);
      if (!present) throw missing('Legacy rule not found.');
      const canonicalId = await lockLegacyRule(tx,sql,id(legacyId));
      const row = await source(tx,canonicalId);
      const review = (await sourceRequest(tx,row.Id).input('review',sql.UniqueIdentifier,reviewId)
        .input('actor',sql.VarChar(50),user.Id).query(`SELECT * FROM dbo.RulesV2LegacyReviews
          WHERE Id=@review AND LegacyRuleId=@legacy AND ReviewedBy=@actor`)).recordset[0];
      if (!review) throw missing('Your comparison for this rule was not found.');
      const priorConfig = JSON.parse(review.ConfigJson);
      const result = (targetRuleId,replayed) => ({ legacyId:row.Id, targetRuleId, reviewId, state:'DRAFT', replayed });
      if (row.CutoverTarget) {
        if (String(row.CutoverReview).toLowerCase() !== reviewId) throw conflict('This rule has already moved using another comparison.');
        await portfolio(tx,user,priorConfig,false);
        if (!canReadTarget(row,user)) throw forbidden();
        return result(row.CutoverTarget,true);
      }
      if (!review.EqualResults) throw conflict('Resolve the comparison differences before moving this rule.');
      if (sourceHash(row) !== review.SourceHash) throw conflict('The legacy definition changed. Compare it again.');
      const mapping = assess(row, priorConfig.task ? { templateVersionId:priorConfig.task.templateVersionId } : {});
      if (mapping.status !== 'READY' || hash(mapping.config) !== review.ConfigHash) {
        throw conflict('The rule mapping changed. Compare it again.');
      }
      await assertLegacyIdle(tx,sql,row.Id);
      await portfolio(tx,user,mapping.config,true);
      const current = await compare(tx,sql,row,mapping.config);
      if (!current.equal || current.digest !== review.ComparisonHash) {
        throw conflict('The product evidence changed. Review a new comparison.');
      }
      // Disable every legacy entry point and create a draft in a single transaction.
      // The permanent source marker becomes visible in the same commit as the new draft.
      await sourceRequest(tx,row.Id).query(`UPDATE dbo.Rulesets SET IsActive=0, IsAutomated=0,
        UpdatedAt=dbo.GetEnvDate() WHERE Id=@legacy;
        IF @@ROWCOUNT<>1 THROW 54080,'Legacy source changed.',1;`);
      const draft = await mutateInTransaction(tx,{ actorId:user.Id, kind:'CREATE',
        input:{ config:mapping.config, requestId:'rs08-'+randomUUID(), expectedRevision:0 } });
      await sourceRequest(tx,row.Id).input('target',sql.VarChar(50),draft.id)
        .input('review',sql.UniqueIdentifier,reviewId).input('actor',sql.VarChar(50),user.Id)
        .query('INSERT dbo.RulesV2LegacyCutovers(LegacyRuleId,TargetRuleId,ReviewId,AppliedBy) VALUES(@legacy,@target,@review,@actor)');
      return result(draft.id,false);
    });
  }
  return { listLegacyRules, getLegacyMapping, listLegacyHistory, compareLegacyMapping, applyLegacyMapping };
}

module.exports = { makeLegacyMigration };
