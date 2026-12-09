'use strict';

const { pagination } = require('../tasks/corePersistence');
const { marketplaceSql } = require('../sellerSecurity');
const { guards } = require('../../migrations/150_rules_v2_execution');
const { applyTaskIncidentsSql, taskLinkJoinSql, taskLinkColumnsSql } = require('./taskIncidents');

const MAX_ATTEMPTS = 3;
const LEASE_SECONDS = 120;
const migration = '150_rules_v2_execution.js';
// Serialize database UTC instants before they reach drivers configured for local time.
const runColumns = `r.Id id,r.RuleId ruleId,r.RuleRevision revision,r.RuleVersion version,r.ConfigHash configHash,
  r.ActorId actorId,r.RequestId requestId,r.Status status,r.Attempts attempts,r.LeaseToken token,
  CAST(CASE WHEN r.LeaseUntilUtc<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) leaseExpired,
  CONVERT(varchar(23),r.LeaseUntilUtc,126)+'Z' leaseUntilUtc,
  CONVERT(varchar(23),r.CreatedAtUtc,126)+'Z' createdAtUtc,
  CONVERT(varchar(23),r.CompletedAtUtc,126)+'Z' completedAtUtc,
  r.FailureCode failureCode,r.Retryable retryable,r.MetadataJson metadata,
  r.Evaluated evaluated,r.Matched matched,r.Unmatched unmatched,r.UnknownCount [unknown]`;
const changed = 'DECLARE @changed TABLE(Id varchar(50) PRIMARY KEY);';
const changedRow = `SELECT ${runColumns} FROM dbo.RulesV2Runs r JOIN @changed c ON c.Id=r.Id;`;

function shape(row) {
  if (!row) return null;
  return { ...row, metadata: row.metadata === null ? null : JSON.parse(row.metadata),
    admittedAtMs: Date.parse(row.createdAtUtc) };
}

function makeRunStore(sql) {
  const run = (tx, id) => tx.request().input('id', sql.VarChar(50), id);
  const firstRun = async (request, query) => shape((await request.query(query)).recordset[0]);

  async function ready(tx) {
    const { recordset } = await tx.request().input('migration', sql.NVarChar(255), migration)
      .input('guards', sql.NVarChar(sql.MAX), JSON.stringify(guards)).query(`
        IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready;
        ELSE SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
          AND NOT EXISTS (SELECT 1 FROM OPENJSON(@guards) g
            LEFT JOIN sys.triggers t ON t.parent_id=OBJECT_ID(N'dbo.'+g.[key],'U')
              AND t.name=g.value AND t.is_disabled=0
            WHERE t.object_id IS NULL)
          THEN 1 ELSE 0 END ready;`);
    if (recordset[0]?.ready !== 1) throw Object.assign(new Error('Rules execution migration is unavailable.'), {
      status: 503, code: 'RULES_RUN_SCHEMA_UNAVAILABLE',
    });
  }

  function findRequest(tx, actorId, requestId) {
    return firstRun(tx.request().input('actor', sql.VarChar(50), actorId).input('request', sql.VarChar(50), requestId),
      `SELECT ${runColumns} FROM dbo.RulesV2Runs r WITH(UPDLOCK,HOLDLOCK) WHERE r.ActorId=@actor AND r.RequestId=@request;`);
  }

  function findById(tx, ruleId, runId, lock = false) {
    return firstRun(run(tx, runId).input('rule', sql.VarChar(50), ruleId),
      `SELECT ${runColumns} FROM dbo.RulesV2Runs r ${lock ? 'WITH(UPDLOCK,HOLDLOCK)' : ''} WHERE r.Id=@id AND r.RuleId=@rule;`);
  }

  function findActive(tx,ruleId,excludeId=null) {
    return firstRun(tx.request().input('rule',sql.VarChar(50),ruleId).input('exclude',sql.VarChar(50),excludeId),
      `SELECT TOP(1) ${runColumns} FROM dbo.RulesV2Runs r WITH(UPDLOCK,HOLDLOCK) WHERE r.RuleId=@rule AND r.Status='RUNNING' AND (@exclude IS NULL OR r.Id<>@exclude) ORDER BY r.CreatedAtUtc,r.Id;`);
  }

  function createClaim(tx, { id, ruleId, revision, version, configHash, actorId, requestId, token }) {
    return firstRun(run(tx, id).input('rule', sql.VarChar(50), ruleId).input('revision', sql.Int, revision)
      .input('version', sql.Int, version).input('hash', sql.Char(64), configHash).input('actor', sql.VarChar(50), actorId)
      .input('request', sql.VarChar(50), requestId).input('token', sql.VarChar(50), token), `
        INSERT dbo.RulesV2Runs(Id,RuleId,RuleRevision,RuleVersion,ConfigHash,ActorId,RequestId,Status,Attempts,LeaseToken,LeaseUntilUtc)
          VALUES(@id,@rule,@revision,@version,@hash,@actor,@request,'RUNNING',1,@token,
            DATEADD(second,${LEASE_SECONDS},SYSUTCDATETIME()));
        SELECT ${runColumns} FROM dbo.RulesV2Runs r WHERE r.Id=@id;`);
  }

  function reclaim(tx, runId, token) {
    return firstRun(run(tx, runId).input('token', sql.VarChar(50), token), `${changed}
      UPDATE dbo.RulesV2Runs SET Status='RUNNING',Attempts=Attempts+1,LeaseToken=@token,
        LeaseUntilUtc=DATEADD(second,${LEASE_SECONDS},SYSUTCDATETIME()),FailureCode=NULL,Retryable=0,CompletedAtUtc=NULL
      OUTPUT inserted.Id INTO @changed
      WHERE Id=@id AND Attempts<${MAX_ATTEMPTS} AND ((Status='FAILED' AND Retryable=1)
          OR (Status='RUNNING' AND LeaseUntilUtc<=SYSUTCDATETIME()));
      ${changedRow}`);
  }

  function endFailure(tx, runId, token, { code, retryable }) {
    return firstRun(run(tx, runId).input('token', sql.VarChar(50), token).input('code', sql.VarChar(64), code)
      .input('retryable', sql.Bit, retryable), `${changed}
      UPDATE dbo.RulesV2Runs SET Status='FAILED',LeaseToken=NULL,LeaseUntilUtc=NULL,CompletedAtUtc=SYSUTCDATETIME(),
        FailureCode=@code,Retryable=CASE WHEN Attempts<${MAX_ATTEMPTS} THEN @retryable ELSE 0 END
      OUTPUT inserted.Id INTO @changed WHERE Id=@id AND Status='RUNNING' AND LeaseToken=@token;
      ${changedRow}`);
  }

  function expireExhausted(tx, runId) {
    return firstRun(run(tx, runId), `${changed}
      UPDATE dbo.RulesV2Runs SET Status='FAILED',LeaseToken=NULL,LeaseUntilUtc=NULL,CompletedAtUtc=SYSUTCDATETIME(),
        FailureCode='RULES_ATTEMPTS_EXHAUSTED',Retryable=0
      OUTPUT inserted.Id INTO @changed
      WHERE Id=@id AND Status='RUNNING' AND Attempts=${MAX_ATTEMPTS} AND LeaseUntilUtc<=SYSUTCDATETIME();
      ${changedRow}`);
  }

  // Only manual identities are eligible. Automatic occurrences have their
  // own generation and lease fences. An active writer holds the run lock;
  // the short maintenance lock budget cannot overwrite its transaction.
  async function settleExpiredManual(tx) {
    await ready(tx);
    const result=await tx.request().query(`
      DECLARE @settled TABLE(Id varchar(50) PRIMARY KEY);
      UPDATE TOP(16) dbo.RulesV2Runs
      SET Status='FAILED',LeaseToken=NULL,LeaseUntilUtc=NULL,CompletedAtUtc=SYSUTCDATETIME(),
        FailureCode=CASE WHEN Attempts<${MAX_ATTEMPTS} THEN 'RULES_RUN_INTERRUPTED' ELSE 'RULES_ATTEMPTS_EXHAUSTED' END,
        Retryable=CASE WHEN Attempts<${MAX_ATTEMPTS} THEN 1 ELSE 0 END
      OUTPUT inserted.Id INTO @settled
      WHERE Status='RUNNING' AND LeaseUntilUtc<=DATEADD(second,-15,SYSUTCDATETIME())
        AND CHARINDEX('.',RequestId)=0;
      SELECT COUNT(*) settled FROM @settled;`);
    return Number(result.recordset[0].settled);
  }

  async function complete(tx, runId, token, outcome) {
    const { items, metadata } = outcome;
    const createsTasks = Object.hasOwn(outcome, 'newTaskLinks');
    const actionKind = createsTasks ? 'CREATE_TASK' : outcome.alertOnly === true ? 'SEND_ALERT' : 'REPORT';
    const request = () => run(tx, runId).input('token', sql.VarChar(50), token);
    const links=new Map((outcome.newTaskLinks||[]).map(l=>[l.catalogId,l]));
    if(createsTasks && links.size!==outcome.newTaskLinks.length)throw new Error('Duplicate new task link.');
    // The owning transaction rolls back results, receipts and summary together. A
    // worker overtaken by another lease never inserts, even if it finishes later.
    const owner=await request().query(`SELECT Id FROM dbo.RulesV2Runs WITH(UPDLOCK,HOLDLOCK)
          WHERE Id=@id AND Status='RUNNING' AND LeaseToken=@token;`);
    if(!owner.recordset.length)return null;
    // Fire the existing item, action and incident integrity triggers on bounded
    // sets. Every chunk uses the same fenced transaction, including the summary.
    for(let offset=0;offset<items.length;offset+=200){
      const batch=items.slice(offset,offset+200),q=request().input('offset',sql.Int,offset).input('items',sql.NVarChar(sql.MAX),JSON.stringify(batch));
      if(createsTasks){const batchLinks=[];for(const item of batch){const link=links.get(item.catalogId);if(link){batchLinks.push(link);links.delete(item.catalogId);}}
        q.input('newTaskLinks',sql.NVarChar(sql.MAX),JSON.stringify(batchLinks));}
      await q.query(`
        DECLARE @itemsToSave TABLE(
          Ordinal int PRIMARY KEY,CatalogId varchar(50) NOT NULL UNIQUE,SellerId varchar(50) NOT NULL,
          Asin nvarchar(100),Sku nvarchar(255),Verdict varchar(10) NOT NULL,EvidenceJson nvarchar(max) NOT NULL,
          ActionKind varchar(12),
          CHECK ((Verdict='MATCHED' AND ActionKind IS NOT NULL AND ActionKind='${actionKind}')
            OR (Verdict IN ('UNMATCHED','UNKNOWN') AND ActionKind IS NULL))
        );
        INSERT @itemsToSave(Ordinal,CatalogId,SellerId,Asin,Sku,Verdict,EvidenceJson,ActionKind)
           SELECT @offset+CONVERT(int,j.[key])+1,i.catalogId,i.sellerId,i.asin,i.sku,i.verdict,i.evidence,i.[action]
          FROM OPENJSON(@items) j CROSS APPLY OPENJSON(j.value) WITH (
            catalogId nvarchar(max),sellerId nvarchar(max),asin nvarchar(max),sku nvarchar(max),
            verdict nvarchar(max),evidence nvarchar(max) AS JSON,[action] nvarchar(max)
          ) i;
        INSERT dbo.RulesV2RunItems(RunId,Ordinal,CatalogId,SellerId,Asin,Sku,Verdict,EvidenceJson)
          SELECT @id,Ordinal,CatalogId,SellerId,Asin,Sku,Verdict,EvidenceJson FROM @itemsToSave;
        ${createsTasks ? applyTaskIncidentsSql : `INSERT dbo.RulesV2RunActions(RunId,CatalogId,ActionKind)
          SELECT @id,CatalogId,ActionKind FROM @itemsToSave WHERE ActionKind IS NOT NULL;`}`);
    }
    if(links.size)throw new Error('Unexpected new task link.');
    return firstRun(request().input('metadata',sql.NVarChar(sql.MAX),JSON.stringify(metadata)),`${changed}
        UPDATE dbo.RulesV2Runs SET Status='SUCCEEDED',LeaseToken=NULL,LeaseUntilUtc=NULL,CompletedAtUtc=SYSUTCDATETIME(),
          MetadataJson=@metadata,Evaluated=counts.total,Matched=counts.matched,Unmatched=counts.unmatched,UnknownCount=counts.unknownCount
        OUTPUT inserted.Id INTO @changed
        FROM dbo.RulesV2Runs CROSS JOIN (SELECT COUNT(*) total,COUNT(CASE WHEN Verdict='MATCHED' THEN 1 END) matched,
          COUNT(CASE WHEN Verdict='UNMATCHED' THEN 1 END) unmatched,COUNT(CASE WHEN Verdict='UNKNOWN' THEN 1 END) unknownCount
           FROM dbo.RulesV2RunItems WHERE RunId=@id) counts WHERE Id=@id AND Status='RUNNING' AND LeaseToken=@token;
      ${changedRow}`);
  }

  async function list(tx, ruleId, allowedSourceKeys, page = 1, limit = 25, allowTasks = false) {
    const { skip } = pagination(page, limit);
    const visible = `FROM dbo.RulesV2Runs r JOIN dbo.RulesV2Versions v ON v.RuleId=r.RuleId AND v.Version=r.RuleVersion
      WHERE r.RuleId=@rule AND (@allowTasks=1 OR JSON_VALUE(v.ConfigJson,'$.action') IN ('REPORT','SEND_ALERT'))
      AND JSON_VALUE(v.ConfigJson,'$.source') IN (SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@allowed))
      AND (EXISTS(SELECT 1 FROM OPENJSON(v.ConfigJson,'$.sellerIds')) OR
        (JSON_VALUE(v.ConfigJson,'$.sellerScope')='ALL_ASSIGNED' AND
          (r.Status<>'SUCCEEDED' OR JSON_QUERY(r.MetadataJson,'$.scopeSellerIds') IS NOT NULL)))
      AND NOT EXISTS (SELECT 1 FROM OPENJSON(CASE WHEN JSON_VALUE(v.ConfigJson,'$.sellerScope')='ALL_ASSIGNED'
        THEN JSON_QUERY(r.MetadataJson,'$.scopeSellerIds') ELSE JSON_QUERY(v.ConfigJson,'$.sellerIds') END) j WHERE NOT EXISTS
        (SELECT 1 FROM dbo.Sellers s WHERE s.Id=j.value COLLATE DATABASE_DEFAULT AND ${marketplaceSql('s')}='amazon.in'))`;
    const result = await tx.request().input('rule', sql.VarChar(50), ruleId)
      .input('allowTasks', sql.Bit, allowTasks).input('allowed', sql.NVarChar(sql.MAX), JSON.stringify(allowedSourceKeys))
      .input('skip', sql.Int, skip).input('take', sql.Int, limit).query(`
        SELECT COUNT_BIG(*) total ${visible};
        SELECT ${runColumns} ${visible} ORDER BY r.CreatedAtUtc DESC,r.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
    const runs = result.recordsets[1].map(row => {
      const { token, admittedAtMs, requestId, ...summary } = shape(row);
      return summary;
    });
    return { runs, pagination: { page, limit, total: Number(result.recordsets[0][0].total) } };
  }

  async function items(tx, runId, page = 1, limit = 25, showTaskLinks = false) {
    const { skip } = pagination(page, limit);
    const result = await run(tx, runId).input('skip', sql.Int, skip).input('take', sql.Int, limit).query(`
      SELECT COUNT_BIG(*) total FROM dbo.RulesV2RunItems WHERE RunId=@id;
      SELECT i.Ordinal ordinal,i.CatalogId catalogId,i.SellerId sellerId,i.Asin asin,i.Sku sku,i.Verdict verdict,
        i.EvidenceJson evidence,a.ActionKind [action]${showTaskLinks ? ', ' + taskLinkColumnsSql : ''} FROM dbo.RulesV2RunItems i
        LEFT JOIN dbo.RulesV2RunActions a ON a.RunId=i.RunId AND a.CatalogId=i.CatalogId
        ${showTaskLinks ? taskLinkJoinSql : ''}
        WHERE i.RunId=@id ORDER BY i.Ordinal OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
    return { items: result.recordsets[1].map(row => ({ ...row, evidence: JSON.parse(row.evidence) })),
      pagination: { page, limit, total: Number(result.recordsets[0][0].total) } };
  }

  async function exportItems(tx,runId,selection,showTaskLinks) {
    const result=await run(tx,runId).input('matchedOnly',sql.Bit,selection==='MATCHED').query(`
      SELECT i.Ordinal ordinal,i.CatalogId catalogId,i.SellerId sellerId,s.Name sellerName,
        i.Asin asin,i.Sku sku,i.Verdict verdict,i.EvidenceJson evidence,a.ActionKind [action]${showTaskLinks ? ', ' + taskLinkColumnsSql : ''}
      FROM dbo.RulesV2RunItems i
      LEFT JOIN dbo.Sellers s ON s.Id=i.SellerId
      LEFT JOIN dbo.RulesV2RunActions a ON a.RunId=i.RunId AND a.CatalogId=i.CatalogId
      ${showTaskLinks ? taskLinkJoinSql : ''}
      WHERE i.RunId=@id AND (@matchedOnly=0 OR i.Verdict='MATCHED')
      ORDER BY i.Ordinal;`);
    return result.recordset;
  }

  return { ready, findRequest, findById, findActive, createClaim, reclaim, endFailure, expireExhausted, settleExpiredManual, complete, list, items, exportItems };
}

module.exports = { makeRunStore, MAX_ATTEMPTS, LEASE_SECONDS };
