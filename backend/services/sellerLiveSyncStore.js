'use strict';

const { randomUUID } = require('node:crypto');
const { market } = require('./sellerSecurity');
const { assertSyncExecutionAccess, syncError } = require('./sellerSyncExecutionAccess');
const { dispatchEnabled } = require('./rulesV2/automaticWorker');

const ACTIVE = new Set(['QUEUED', 'RUNNING']);
const TERMINAL = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'DEFERRED', 'SKIPPED']);
const ACCESS_ERRORS = new Set(['seller_sync_access_changed', 'seller_sync_paused']);
const ELIGIBLE = "a.SellerPauseOwned=0 AND (a.Status IS NULL OR a.Status NOT IN ('Archived','Inactive','Paused')) AND a.AsinCode IS NOT NULL AND (a.Marketplace IS NULL OR LOWER(a.Marketplace) LIKE 'amazon%')";

function runId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.:-]{1,50}$/.test(value)) {
    throw syncError('invalid_run_id', 'A valid synchronization run identifier is required.', 400);
  }
  return value;
}

function terminalStatus(counts, reason = null) {
  if (reason === 'seller_sync_interrupted' || reason === 'seller_sync_lease_lost') return 'INTERRUPTED';
  if (ACCESS_ERRORS.has(reason) || reason === 'seller_sync_cancelled') return 'CANCELLED';
  if (counts.success > 0) return counts.failed || counts.pending || counts.skipped ? 'PARTIAL' : 'COMPLETED';
  if (counts.failed) return 'FAILED';
  if (counts.pending) return ['NO_CREDENTIAL', 'CREATORS_TPD', 'CREATORS_THROTTLED', 'seller_sync_provider_busy'].includes(reason) ? 'DEFERRED' : 'FAILED';
  return 'SKIPPED';
}

function safeMessage(code) {
  return ({
    NO_CREDENTIAL: 'No live sync credential is available. The remaining items are deferred.',
    CREATORS_TPD: 'The provider daily quota is exhausted. The remaining items are deferred.',
    CREATORS_THROTTLED: 'The provider is throttling requests. The remaining items are deferred.',
    seller_sync_provider_busy: 'Another provider operation owns the seller lock. Retry this run later.',
    seller_sync_paused: 'The seller was paused. Synchronization stopped.',
    seller_sync_access_changed: 'Account or seller access changed. Synchronization stopped.',
    seller_sync_cancelled: 'Synchronization was cancelled.',
    seller_sync_interrupted: 'The worker stopped reporting progress. Retry the unfinished items.',
    seller_sync_lease_lost: 'Synchronization ownership expired. Retry the unfinished items.',
    seller_sync_timeout: 'The synchronization time limit was reached. Retry the unfinished items.',
    seller_sync_failed: 'Some items could not be synchronized. Review the counts and retry unfinished items.',
  })[code] || (code ? 'Synchronization could not finish. Retry unfinished items.' : null);
}

class SellerLiveSyncStore {
  constructor({ getPool, sql, assertAccess = assertSyncExecutionAccess, leaseSeconds = 120,
    enqueueRuleSync = (tx, event) => require('./rulesV2/dispatchStore').makeDispatchStore(sql).enqueueSync(tx, event) }) {
    this.getPool = getPool;
    this.sql = sql;
    this.assertAccess = assertAccess;
    this.enqueueRuleSync = enqueueRuleSync;
    this.leaseSeconds = Math.max(30, Math.min(300, leaseSeconds));
  }

  adapter(parent) { return { request: () => new this.sql.Request(parent) }; }

  async schema(pool) {
    const row = (await pool.request().query(`
      SELECT CASE WHEN OBJECT_ID('dbo.SellerLiveSyncItems','U') IS NOT NULL
        AND COL_LENGTH('dbo.LiveSyncRuns','SellerScopeId') IS NOT NULL
        AND COL_LENGTH('dbo.LiveSyncRuns','LeaseExpiresAt') IS NOT NULL
        AND COL_LENGTH('dbo.LiveSyncRuns','ActorUserId') IS NOT NULL
        AND COL_LENGTH('dbo.LiveSyncRuns','FailureCode') IS NOT NULL
        AND COL_LENGTH('dbo.LiveSyncRuns','DeferredAsins') IS NOT NULL
        THEN 1 ELSE 0 END AS Ready;
    `)).recordset[0];
    if (!row?.Ready) throw syncError('seller_sync_schema_unavailable', 'Seller synchronization is unavailable until its database migration is applied.', 503);
  }

  async transaction(work) {
    const pool = await this.getPool();
    // Retry only the SQL transaction callback. Provider/browser calls never
    // run inside it, so a deadlock retry cannot repeat an external request.
    for (let attempt = 0; ; attempt++) {
      const tx = new this.sql.Transaction(pool);
      try {
        await tx.begin(this.sql.ISOLATION_LEVEL.SERIALIZABLE);
        const result = await work(tx, this.adapter(tx));
        await tx.commit();
        return result;
      } catch (error) {
        await tx.rollback().catch(() => {});
        const deadlock = error.number === 1205 || error.originalError?.info?.number === 1205 ||
          error.precedingErrors?.some(item => item.number === 1205);
        if (!deadlock || attempt >= 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 20 * (2 ** attempt) + Math.floor(Math.random() * 20)));
      }
    }
  }

  async expire(pool, sellerId, id = null) {
    await pool.request().input('sellerId', this.sql.VarChar(50), sellerId)
      .input('runId', this.sql.VarChar(50), id).query(`
      UPDATE dbo.LiveSyncRuns SET Status='INTERRUPTED', EndTime=dbo.GetEnvDate(),
        FailureCode='seller_sync_interrupted', ErrorMessage=N'The worker stopped reporting progress. Retry the unfinished items.',
        LeaseToken=NULL, LeaseExpiresAt=NULL, UpdatedAt=dbo.GetEnvDate()
      WHERE SellerScopeId=@sellerId AND (@runId IS NULL OR Id=@runId)
        AND Status IN('QUEUED','RUNNING') AND (LeaseExpiresAt IS NULL OR LeaseExpiresAt<=SYSUTCDATETIME());
    `);
  }

  async admit({ sellerId, userId = null, asinCodes = null, retryRunId = null }) {
    if (retryRunId != null) runId(retryRunId);
    if (asinCodes != null && (!Array.isArray(asinCodes) || asinCodes.some(c => typeof c !== 'string' || !c || c.length > 100))) {
      throw syncError('invalid_asin_scope', 'A valid ASIN selection is required.', 400);
    }
    const pool = await this.getPool();
    await this.schema(pool);
    return this.transaction(async (tx, db) => {
      const lock = await db.request().input('resource', this.sql.NVarChar(255), `seller-live:${sellerId}`).query(`
        DECLARE @result int;
        EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
        SELECT @result AS result;
      `);
      if (lock.recordset[0]?.result < 0) throw syncError('seller_sync_busy', 'Seller synchronization admission is busy. Try again.', 409);
      const { seller } = await this.assertAccess({ pool: db, sql: this.sql, sellerId, userId, lock: true });
      if (!String(seller.Marketplace || '').toLowerCase().startsWith('amazon')) {
        throw syncError('seller_sync_marketplace', 'Live sync is available for Amazon sellers.', 400);
      }
      await this.expire(db, sellerId);
      if (retryRunId) {
        const prior = (await db.request().input('id', this.sql.VarChar(50), retryRunId)
          .input('sellerId', this.sql.VarChar(50), sellerId).query(
            'SELECT Status FROM dbo.LiveSyncRuns WHERE Id=@id AND SellerScopeId=@sellerId;')).recordset[0];
        if (!prior) throw syncError('seller_sync_run_not_found', 'Synchronization run not found for this seller.', 404);
        if (!TERMINAL.has(prior.Status)) throw syncError('seller_sync_run_active', 'This synchronization run is still active.', 409);
      }
      const selected = (await db.request().input('sellerId', this.sql.VarChar(50), sellerId)
        .input('asinCodes', this.sql.NVarChar(this.sql.MAX), asinCodes ? JSON.stringify([...new Set(asinCodes)]) : null)
        .input('retryRunId', this.sql.VarChar(50), retryRunId).query(`
          SELECT a.Id,a.AsinCode,a.UploadedPrice FROM dbo.Asins a WITH(HOLDLOCK)
          WHERE a.SellerId=@sellerId AND ${ELIGIBLE}
            AND (@asinCodes IS NULL OR a.AsinCode IN(SELECT value FROM OPENJSON(@asinCodes)))
            AND (@retryRunId IS NULL OR EXISTS(SELECT 1 FROM dbo.SellerLiveSyncItems i
              WHERE i.RunId=@retryRunId AND i.AsinId=a.Id AND i.AsinCode=a.AsinCode AND i.Status IN('PENDING','FAILED')))
          ORDER BY a.Id;
        `)).recordset;
      if (!selected.length) throw syncError('seller_sync_empty', 'There are no eligible unfinished ASINs to synchronize.', 409);
      const active = (await db.request().input('sellerId', this.sql.VarChar(50), sellerId).query(`
        SELECT TOP(1) * FROM dbo.LiveSyncRuns WITH(UPDLOCK,HOLDLOCK)
        WHERE SellerScopeId=@sellerId AND Status IN('QUEUED','RUNNING')
          AND LeaseExpiresAt>SYSUTCDATETIME() ORDER BY CreatedAt DESC,Id DESC;
      `)).recordset[0];
      if (active) {
        const existing = (await db.request().input('id', this.sql.VarChar(50), active.Id)
          .query('SELECT AsinId,AsinCode FROM dbo.SellerLiveSyncItems WHERE RunId=@id;')).recordset;
        const scope = new Map(existing.map(item => [item.AsinId, item.AsinCode]));
        if (selected.some(item => scope.get(item.Id) !== item.AsinCode)) {
          throw syncError('seller_sync_scope_busy', 'A synchronization run with a different selection is already active for this seller.', 409);
        }
        return { reused: true, run: { runId: active.Id, sellerId }, snapshot: await this.snapshot(db, active) };
      }

      const run = { runId: `live-${randomUUID()}`, sellerId, userId, token: randomUUID(), sellerName: seller.Name, marketplace: market(seller.Marketplace) };
      await db.request().input('id', this.sql.VarChar(50), run.runId).input('sellerId', this.sql.VarChar(50), sellerId)
        .input('userId', this.sql.VarChar(50), userId).input('token', this.sql.VarChar(50), run.token)
        .input('ttl', this.sql.Int, this.leaseSeconds).input('count', this.sql.Int, selected.length)
        .input('options', this.sql.NVarChar(this.sql.MAX), JSON.stringify({ retryRunId }))
        .input('items', this.sql.NVarChar(this.sql.MAX), JSON.stringify(selected.map(a => ({ id: a.Id, code: a.AsinCode })))).query(`
          INSERT dbo.LiveSyncRuns(Id,Status,TriggerType,SellerScopeId,ActorUserId,LeaseToken,LeaseExpiresAt,HeartbeatAt,
            TotalSellers,TotalAsins,DeferredAsins,CreatedBy,DetailsJson)
          VALUES(@id,'QUEUED','SELLER',@sellerId,@userId,@token,DATEADD(second,@ttl,SYSUTCDATETIME()),SYSUTCDATETIME(),
            1,@count,@count,COALESCE(@userId,'system'),@options);
          INSERT dbo.SellerLiveSyncItems(RunId,AsinId,AsinCode)
            SELECT @id,id,code FROM OPENJSON(@items) WITH(id varchar(50),code nvarchar(100));
        `);
      const row = (await db.request().input('id', this.sql.VarChar(50), run.runId).query('SELECT * FROM dbo.LiveSyncRuns WHERE Id=@id;')).recordset[0];
      return { reused: false, run, snapshot: await this.snapshot(db, row) };
    });
  }

  async fence(run, parent = null, { access = true, lock = false } = {}) {
    const db = parent ? this.adapter(parent) : await this.getPool();
    if (access) {
      const { seller } = await this.assertAccess({ pool: db, sql: this.sql, sellerId: run.sellerId, userId: run.userId, lock });
      if (run.marketplace !== market(seller.Marketplace)) {
        throw syncError('seller_sync_access_changed', 'The seller marketplace changed during synchronization.', 409);
      }
    }
    const row = (await db.request().input('id', this.sql.VarChar(50), run.runId)
      .input('sellerId', this.sql.VarChar(50), run.sellerId).input('token', this.sql.VarChar(50), run.token)
      .query(`SELECT Id FROM dbo.LiveSyncRuns ${lock ? 'WITH(UPDLOCK,HOLDLOCK)' : ''}
        WHERE Id=@id AND SellerScopeId=@sellerId AND LeaseToken=@token
          AND Status IN('QUEUED','RUNNING') AND LeaseExpiresAt>SYSUTCDATETIME();`)).recordset[0];
    if (!row) throw syncError('seller_sync_lease_lost', safeMessage('seller_sync_lease_lost'), 409);
  }

  async claim(run) {
    await this.transaction(async tx => {
      await this.fence(run, tx, { lock: true });
      await new this.sql.Request(tx).input('id', this.sql.VarChar(50), run.runId)
        .query("UPDATE dbo.LiveSyncRuns SET Status='RUNNING',UpdatedAt=dbo.GetEnvDate() WHERE Id=@id;");
    });
  }

  async heartbeat(run) {
    const result = await (await this.getPool()).request().input('id', this.sql.VarChar(50), run.runId)
      .input('token', this.sql.VarChar(50), run.token).input('ttl', this.sql.Int, this.leaseSeconds).query(`
        UPDATE dbo.LiveSyncRuns SET HeartbeatAt=SYSUTCDATETIME(),LeaseExpiresAt=DATEADD(second,@ttl,SYSUTCDATETIME())
        WHERE Id=@id AND LeaseToken=@token AND Status IN('QUEUED','RUNNING') AND LeaseExpiresAt>SYSUTCDATETIME();
      `);
    if (!result.rowsAffected[0]) throw syncError('seller_sync_lease_lost', safeMessage('seller_sync_lease_lost'), 409);
  }

  async items(run) {
    await this.fence(run);
    return (await (await this.getPool()).request().input('id', this.sql.VarChar(50), run.runId)
      .input('sellerId', this.sql.VarChar(50), run.sellerId).query(`
        SELECT i.AsinId AS Id,i.AsinCode,i.Status,a.UploadedPrice,
          CASE WHEN a.Id IS NOT NULL AND a.AsinCode=i.AsinCode AND ${ELIGIBLE} THEN 1 ELSE 0 END AS Eligible
        FROM dbo.SellerLiveSyncItems i LEFT JOIN dbo.Asins a ON a.Id=i.AsinId AND a.SellerId=@sellerId
        WHERE i.RunId=@id ORDER BY i.AsinId;
      `)).recordset;
  }

  async item(run, asinId, parent) {
    const row = (await new this.sql.Request(parent).input('id', this.sql.VarChar(50), run.runId)
      .input('asinId', this.sql.VarChar(50), asinId).query(`
        SELECT * FROM dbo.SellerLiveSyncItems WITH(UPDLOCK,HOLDLOCK) WHERE RunId=@id AND AsinId=@asinId;
      `)).recordset[0];
    if (!row) throw syncError('seller_sync_scope_changed', 'The ASIN is not in this synchronization run.', 409);
    return row;
  }

  async mark(run, asinId, status, code = null, parent = null) {
    if (!['COMPLETED', 'FAILED', 'SKIPPED'].includes(status)) throw new Error('Invalid live item result');
    const write = async tx => {
      await this.fence(run, tx, { lock: true });
      const updated = await new this.sql.Request(tx).input('id', this.sql.VarChar(50), run.runId)
        .input('asinId', this.sql.VarChar(50), asinId).input('status', this.sql.VarChar(20), status)
        .input('code', this.sql.VarChar(80), code).query(`
          UPDATE dbo.SellerLiveSyncItems SET Status=@status,ErrorCode=@code,UpdatedAt=SYSUTCDATETIME()
          WHERE RunId=@id AND AsinId=@asinId AND Status='PENDING';
        `);
      if (status === 'COMPLETED' && updated.rowsAffected[0] !== 1) {
        throw syncError('seller_sync_result_conflict', 'The item result could not be committed.', 409);
      }
      return updated.rowsAffected[0] === 1;
    };
    return parent ? write(parent) : this.transaction(write);
  }

  async attempt(run, asinIds) {
    await this.transaction(async tx => {
      await this.fence(run, tx, { lock: true });
      await new this.sql.Request(tx).input('id', this.sql.VarChar(50), run.runId)
        .input('ids', this.sql.NVarChar(this.sql.MAX), JSON.stringify(asinIds)).query(`
          UPDATE dbo.SellerLiveSyncItems SET Attempts=Attempts+1,UpdatedAt=SYSUTCDATETIME()
          WHERE RunId=@id AND Status='PENDING' AND AsinId IN(SELECT value FROM OPENJSON(@ids));
        `);
    });
  }

  async snapshot(pool, row) {
    const counts = (await pool.request().input('id', this.sql.VarChar(50), row.Id).query(`
      SELECT COUNT(*) AS totalAsins,
        COALESCE(SUM(CASE WHEN Status='COMPLETED' THEN 1 ELSE 0 END),0) AS success,
        COALESCE(SUM(CASE WHEN Status='FAILED' THEN 1 ELSE 0 END),0) AS failed,
        COALESCE(SUM(CASE WHEN Status='SKIPPED' THEN 1 ELSE 0 END),0) AS skipped,
        COALESCE(SUM(CASE WHEN Status='PENDING' THEN 1 ELSE 0 END),0) AS pending
      FROM dbo.SellerLiveSyncItems WHERE RunId=@id;
    `)).recordset[0];
    const lastResult = { ...counts, duration: row.EndTime && row.StartTime ? Math.max(0, new Date(row.EndTime) - new Date(row.StartTime)) : 0 };
    return {
      runId: row.Id, sellerId: row.SellerScopeId, status: row.Status, terminal: TERMINAL.has(row.Status),
      progress: { processed: counts.success + counts.failed + counts.skipped, total: counts.totalAsins },
      lastRun: row.StartTime || row.CreatedAt, lastResult, reason: row.FailureCode || null,
      error: safeMessage(row.FailureCode),
    };
  }

  async get(sellerId, id = null) {
    if (id != null) runId(id);
    const pool = await this.getPool();
    await this.schema(pool);
    await this.expire(pool, sellerId, id);
    const row = (await pool.request().input('sellerId', this.sql.VarChar(50), sellerId)
      .input('id', this.sql.VarChar(50), id).query(`
        SELECT TOP(1) * FROM dbo.LiveSyncRuns WHERE SellerScopeId=@sellerId AND (@id IS NULL OR Id=@id)
        ORDER BY CASE WHEN Status IN('QUEUED','RUNNING') THEN 0 ELSE 1 END,HeartbeatAt DESC,CreatedAt DESC,Id DESC;
      `)).recordset[0];
    if (!row) {
      if (id) throw syncError('seller_sync_run_not_found', 'Synchronization run not found for this seller.', 404);
      return { runId: null, sellerId, status: 'IDLE', terminal: false, progress: null, lastRun: null, lastResult: null, error: null, reason: null };
    }
    return this.snapshot(pool, row);
  }

  async finish(run, reason = null) {
    return this.transaction(async (tx, db) => {
      // Check current access and take the seller lock before the run lock, as catalog commits do.
      // A revoked actor can still close their owned run as cancelled.
      let finalReason = reason;
      try { await this.fence(run, tx, { lock: true }); }
      catch (error) {
        if (!ACCESS_ERRORS.has(error.code)) throw error;
        finalReason = error.code;
        await this.fence(run, tx, { access: false, lock: true });
      }
      const row = (await db.request().input('id', this.sql.VarChar(50), run.runId)
        .query('SELECT * FROM dbo.LiveSyncRuns WHERE Id=@id;')).recordset[0];
      if ((row.ActorUserId ?? null) !== (run.userId ?? null)) {
        throw syncError('seller_sync_lease_lost', safeMessage('seller_sync_lease_lost'), 409);
      }
      const current = await this.snapshot(db, row);
      const counts = current.lastResult;
      const status = terminalStatus(counts, finalReason);
      if ((counts.failed || counts.pending) && !finalReason) finalReason = 'seller_sync_failed';
      await db.request().input('id', this.sql.VarChar(50), run.runId).input('status', this.sql.VarChar(50), status)
        .input('success', this.sql.Int, counts.success).input('failed', this.sql.Int, counts.failed)
        .input('skipped', this.sql.Int, counts.skipped).input('pending', this.sql.Int, counts.pending)
        .input('reason', this.sql.VarChar(80), finalReason).input('error', this.sql.NVarChar(this.sql.MAX), safeMessage(finalReason)).query(`
          UPDATE dbo.LiveSyncRuns SET Status=@status,UpdatedAsins=@success,FailedAsins=@failed,SkippedAsins=@skipped,
            DeferredAsins=@pending,ProcessedSellers=1,SuccessfulSellers=CASE WHEN @status='COMPLETED' THEN 1 ELSE 0 END,
            FailedSellers=CASE WHEN @status IN('FAILED','PARTIAL','INTERRUPTED','CANCELLED') THEN 1 ELSE 0 END,
            FailureCode=@reason,ErrorMessage=@error,EndTime=dbo.GetEnvDate(),UpdatedAt=dbo.GetEnvDate(),
            LeaseToken=NULL,LeaseExpiresAt=NULL WHERE Id=@id;
          IF @status='COMPLETED'
            UPDATE s SET LastSyncAt=r.EndTime
            FROM dbo.Sellers s JOIN dbo.LiveSyncRuns r ON r.SellerScopeId=s.Id
            WHERE r.Id=@id AND (s.LastSyncAt IS NULL OR s.LastSyncAt<r.EndTime);
        `);
      // The durable event and terminal seller status must commit or roll back together.
      if (status === 'COMPLETED' && !finalReason && run.marketplace === 'amazon.in' && dispatchEnabled()) {
        await this.enqueueRuleSync(tx, { source: 'AMAZON_CATALOG', sellerId: row.SellerScopeId, eventId: row.Id });
      }
      return { ...current, status, terminal: true, reason: finalReason, error: safeMessage(finalReason) };
    });
  }
}

module.exports = { SellerLiveSyncStore, terminalStatus, safeMessage, runId, ACTIVE, TERMINAL, ACCESS_ERRORS, ELIGIBLE };
