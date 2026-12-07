'use strict';
const { createHash, randomUUID } = require('node:crypto');

const {classifyFeaturedOffer, merchantId, merchantName} = require('../utils/buyBoxUtils');

const { market } = require('./sellerSecurity');

function supportsScrapeMarket(sellerMarket, catalogMarket) {
  const catalog = market(catalogMarket);
  return market(sellerMarket) === 'amazon.in' && (!catalog || catalog === 'amazon.in');
}

const ACTIVE = ['QUEUED', 'RUNNING'];
const TERMINAL = ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'SKIPPED'];
const eligibleSql = alias => `${alias}.SellerPauseOwned=0 AND (${alias}.Status IS NULL OR ${alias}.Status NOT IN ('Archived','Inactive','Paused'))`;
const failure = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const lostLease = () => failure('SCRAPER_LEASE_LOST', 'This worker no longer owns the synchronization job.');
function validId(value, name = 'identifier') {
  if (typeof value !== 'string' || !value.trim() || value.length > 50 || /[\u0000-\u001f]/.test(value)) throw failure('invalid_scraper_input', `Invalid ${name}.`, 400);
  return value;
}
function normalizeInput({ sellerId, asins, userId, jobType = 'SCRAPE', targetType = 'SELLER', parentRunId, parentLeaseToken }) {
  if (!['SELLER', 'BULK'].includes(targetType) || !['SCRAPE', 'RETRY', 'RECOVERY', 'API_FALLBACK'].includes(jobType)) throw failure('invalid_scraper_input', 'Invalid scraper job type.', 400);
  if (targetType === 'SELLER') validId(sellerId, 'seller');
  if (sellerId != null) validId(sellerId, 'seller');
  if (userId != null) validId(userId, 'user');
  if (!Array.isArray(asins) || !asins.length || asins.length > 100000) throw failure('invalid_scraper_input', 'A job requires between 1 and 100,000 catalog records.', 400);
  const ids = [...new Set(asins.map(row => validId(row?.Id ?? row?.AsinId, 'catalog record')))].sort();
  if (jobType === 'API_FALLBACK') {
    validId(parentRunId, 'parent live run');
    validId(parentLeaseToken, 'parent lease');
    validId(sellerId, 'seller');
  }
  const fallbackKey = jobType === 'API_FALLBACK' && 'fallback:' + createHash('sha256').update(JSON.stringify([parentRunId, parentLeaseToken, sellerId, ids])).digest('hex');
  const scopeKey = fallbackKey || (targetType === 'SELLER' ? `seller:${sellerId}` : `bulk:${createHash('sha256').update(ids.join('\n')).digest('hex')}`);
  return { sellerId: sellerId || null, ids, userId: userId || null, jobType, targetType, scopeKey, parentRunId, parentLeaseToken };
}
function deriveStatus(counts, cancelled = false) {
  if (cancelled) return 'CANCELLED';
  if (counts.pending > 0) return 'QUEUED';
  if (counts.completed > 0) return counts.failed + counts.skipped + counts.cancelled > 0 ? 'PARTIAL' : 'COMPLETED';
  if (counts.failed > 0) return 'FAILED';
  if (counts.cancelled > 0) return 'CANCELLED';
  return 'SKIPPED';
}
function countsOf(row = {}) {
  const number = name => Number(row[name] || 0);
  return { total: number('Total'), completed: number('Completed'), failed: number('Failed'), skipped: number('Skipped'), cancelled: number('Cancelled'), pending: number('Pending') };
}
function safeError(error) {
  if (error?.code === 'scraper_offer_unknown') return 'The product page did not identify a featured merchant.';
  if (error?.code === 'seller_sync_access_changed') return 'Synchronization stopped because access changed.';
  if (error?.code === 'seller_sync_paused') return 'The seller is paused.';
  if (error?.code === 'SCRAPER_LEASE_LOST') return 'The synchronization worker was replaced.';
  if (error?.code === 'SCRAPER_WRITE_MISMATCH') return 'The expected catalog or job record could not be updated.';
  if (/CAPTCHA/i.test(error?.message || '')) return 'The provider requested a verification challenge. Retry later.';
  return 'The product could not be synchronized. Retry the failed records.';
}

class ScraperJobStore {
  constructor({ pool, sql, assertAccess, leaseSeconds = 120, maxConcurrentJobs = 2 }) {
    this.pool = pool;
    this.sql = sql;
    this.assertAccess = assertAccess;
    this.leaseSeconds = Math.max(30, Math.min(900, Number(leaseSeconds) || 120));
    this.maxConcurrentJobs = Math.max(1, Math.min(16, Number(maxConcurrentJobs) || 2));
  }
  async transaction(work) {
    // A deadlock victim has no committed effects. Retrying only that failure
    // is safe: provider requests never execute inside these transactions.
    for (let attempt = 0; ; attempt++) {
      const tx = new this.sql.Transaction(this.pool);
      await tx.begin(this.sql.ISOLATION_LEVEL.SERIALIZABLE);
      try { const result = await work(tx); await tx.commit(); return result; }
      catch (error) {
        await tx.rollback().catch(() => {});
        if (attempt >= 2 || ![error.number, error.originalError?.info?.number].includes(1205)) throw error;
        await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }
  }
  async appLock(tx, key) {
    const result = await tx.request().input('resource', this.sql.NVarChar(255), `retailops:scraper:${key}`).query(`
      DECLARE @result int;
      EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
      SELECT @result AS Result;`);
    if (result.recordset?.[0]?.Result < 0) throw failure('scraper_busy', 'Synchronization is busy. Retry shortly.');
  }
  async access(db, sellerId, userId, lock = true, active = true) {
    return this.assertAccess({ pool: db, sql: this.sql, sellerId, userId, active, lock });
  }
  async lockSellers(tx, sellerIds) {
    const sorted = [...new Set(sellerIds.filter(Boolean))].sort();
    // Lock every owner before any profile reads. Otherwise a BULK operation
    // can hold assignment locks for seller A while waiting for seller B,
    // whose assignment editor already holds B and needs those same mappings.
    for (const sellerId of sorted) {
      await tx.request().input('sellerLockId', this.sql.VarChar(50), sellerId).query(`
        SELECT Id FROM dbo.Sellers WITH(UPDLOCK,HOLDLOCK) WHERE Id=@sellerLockId;`);
    }
    return sorted;
  }
  async create(input) {
    const request = normalizeInput(input), sql = this.sql;
    // Discovery is outside the transaction so no catalog read lock is held
    // while acquiring seller locks. Identity is checked again under lock.
    const discovered = (await this.pool.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(request.ids)).query(`
      SELECT a.Id,a.SellerId FROM dbo.Asins a JOIN OPENJSON(@ids) WITH(Id varchar(50) '$') j ON j.Id=a.Id;`)).recordset;
    if (discovered.length !== request.ids.length) throw failure('scraper_scope_changed', 'One or more selected catalog records are unavailable.', 403);
    const owners = new Map(discovered.map(row => [row.Id, row.SellerId]));
    if (owners.size !== request.ids.length) throw failure('invalid_scraper_input', 'A catalog record was selected using conflicting identifier spellings.', 400);
    return this.transaction(async tx => {
      // One short admission lock also prevents SELLER/BULK overlap. There is
      // no provider I/O and both inserts are set based, regardless of size.
      await this.appLock(tx, 'admission');
      const existing = (await tx.request().input('scope', sql.NVarChar(100), request.scopeKey).input('target', sql.NVarChar(50), request.sellerId).query(`
        SELECT TOP(1) * FROM dbo.ScrapeJobHistory WITH(UPDLOCK,HOLDLOCK)
        WHERE Status IN ('QUEUED','RUNNING') AND (ScopeKey=@scope OR (ScopeKey IS NULL AND TargetType='SELLER' AND TargetId=@target))
        ORDER BY CreatedAt,Id;`)).recordset[0];
      const sellers = new Map();
      const sellerIds = await this.lockSellers(tx, discovered.map(row => row.SellerId));
      for (const sellerId of sellerIds) {
        sellers.set(sellerId, (await this.access(tx, sellerId, request.userId)).seller);
      }
      const rows = (await tx.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(request.ids)).query(`
        SELECT a.Id,a.AsinCode,a.SellerId,a.Status,a.SellerPauseOwned,a.Marketplace
        FROM dbo.Asins a WITH(UPDLOCK,HOLDLOCK)
        JOIN OPENJSON(@ids) WITH(Id varchar(50) '$') j ON j.Id=a.Id ORDER BY a.SellerId,a.Id;`)).recordset;
      if (rows.length !== request.ids.length || rows.some(row => owners.get(row.Id) !== row.SellerId)) throw failure('scraper_scope_changed', 'One or more selected catalog records changed ownership.', 403);
      if (rows.some(row => request.sellerId && row.SellerId !== request.sellerId)) throw failure('scraper_scope_changed', 'A selected catalog record belongs to another seller.', 403);
      if (rows.some(row => row.SellerPauseOwned || ['Archived', 'Inactive', 'Paused'].includes(row.Status) || !row.AsinCode || !supportsScrapeMarket(sellers.get(row.SellerId)?.Marketplace, row.Marketplace))) throw failure('scraper_ineligible', 'Selected records must belong to active Amazon India sellers and be eligible for synchronization.');
      if (existing) {
        const covered = (await tx.request().input('job', sql.NVarChar(50), existing.Id).input('ids', sql.NVarChar(sql.MAX), JSON.stringify(request.ids)).query(`
          SELECT COUNT(DISTINCT j.Id) AS n FROM OPENJSON(@ids) WITH(Id varchar(50) '$') j
          JOIN dbo.ScrapeJobDetails d ON d.JobId=@job AND d.AsinId=j.Id;`)).recordset[0].n;
        if (covered !== request.ids.length) throw failure('scraper_scope_busy', 'A different selection is already synchronizing for this seller. Wait for that job to finish.');
        return { jobId: existing.Id, status: existing.CancelRequested ? 'CANCELLING' : existing.Status, total: existing.TotalAsins, accepted: true, resumed: true };
      }
      const overlap = (await tx.request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(request.ids)).query(`
        SELECT TOP(1) h.Id FROM dbo.ScrapeJobDetails d JOIN dbo.ScrapeJobHistory h ON h.Id=d.JobId
        JOIN OPENJSON(@ids) WITH(Id varchar(50) '$') j ON j.Id=d.AsinId WHERE h.Status IN ('QUEUED','RUNNING');`)).recordset[0];
      if (overlap) throw failure('scraper_scope_busy', 'A selected catalog record already has an active synchronization job.');
      const id = randomUUID();
      await tx.request().input('id', sql.NVarChar(50), id).input('scope', sql.NVarChar(100), request.scopeKey)
        .input('jobType', sql.NVarChar(50), request.jobType).input('targetType', sql.NVarChar(20), request.targetType)
        .input('target', sql.NVarChar(50), request.sellerId).input('actor', sql.NVarChar(50), request.userId).input('total', sql.Int, rows.length)
        .query(`INSERT dbo.ScrapeJobHistory(Id,JobType,Status,TargetType,TargetId,InitiatedBy,TotalAsins,ScopeKey,CreatedAt,UpdatedAt)
          VALUES(@id,@jobType,'QUEUED',@targetType,@target,@actor,@total,@scope,dbo.GetEnvDate(),dbo.GetEnvDate());`);
      if (request.jobType === 'API_FALLBACK') {
        await tx.request().input('id', sql.NVarChar(50), id).input('parent', sql.VarChar(50), request.parentRunId)
          .input('lease', sql.VarChar(50), request.parentLeaseToken).query(
            'UPDATE dbo.ScrapeJobHistory SET ParentLiveRunId=@parent,ParentLiveLeaseToken=@lease WHERE Id=@id;');
      }
      await tx.request().input('job', sql.NVarChar(50), id).input('rows', sql.NVarChar(sql.MAX), JSON.stringify(rows.map(row => ({ Id: row.Id, AsinCode: row.AsinCode, SellerId: row.SellerId, LegacyScraping: row.Status === 'Scraping' }))))
        .query(`INSERT dbo.ScrapeJobDetails(Id,JobId,AsinId,AsinCode,SellerId,Status,Attempts,LegacyScraping,CreatedAt,UpdatedAt)
          SELECT CONVERT(nvarchar(50),NEWID()),@job,Id,AsinCode,SellerId,'PENDING',0,LegacyScraping,dbo.GetEnvDate(),dbo.GetEnvDate()
          FROM OPENJSON(@rows) WITH(Id nvarchar(50),AsinCode nvarchar(20),SellerId nvarchar(50),LegacyScraping bit);`);
      return { jobId: id, status: 'QUEUED', total: rows.length, accepted: true, resumed: false };
    });
  }
  async claim(jobId) {
    validId(jobId, 'job');
    const sql = this.sql, token = randomUUID();
    return this.transaction(async tx => {
      await this.appLock(tx, 'capacity');
      const row = (await tx.request().input('id', sql.NVarChar(50), jobId).query(`
        SELECT *,CASE WHEN LeaseExpiresAt>SYSUTCDATETIME() THEN 1 ELSE 0 END AS Leased
        FROM dbo.ScrapeJobHistory WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`)).recordset[0];
      if (!row || !ACTIVE.includes(row.Status) || row.Leased) return null;
      const capacity = (await tx.request().query("SELECT COUNT(*) AS n FROM dbo.ScrapeJobHistory WHERE Status='RUNNING' AND LeaseExpiresAt>SYSUTCDATETIME();")).recordset[0].n;
      if (capacity >= this.maxConcurrentJobs) return null;
      await tx.request().input('id', sql.NVarChar(50), jobId).input('token', sql.NVarChar(50), token).input('seconds', sql.Int, this.leaseSeconds).query(`
        UPDATE dbo.ScrapeJobHistory SET Status='RUNNING',LeaseToken=@token,LeaseExpiresAt=DATEADD(second,@seconds,SYSUTCDATETIME()),
          StartedAt=COALESCE(StartedAt,dbo.GetEnvDate()),FinishedAt=NULL,UpdatedAt=dbo.GetEnvDate() WHERE Id=@id;
        UPDATE dbo.ScrapeJobDetails SET Status='PENDING',AttemptToken=NULL,UpdatedAt=dbo.GetEnvDate() WHERE JobId=@id AND Status='RUNNING';
        WITH Duplicates AS(SELECT Id,ROW_NUMBER() OVER(PARTITION BY AsinId ORDER BY CASE WHEN Status='COMPLETED' THEN 0 ELSE 1 END,CreatedAt,Id) AS n
          FROM dbo.ScrapeJobDetails WHERE JobId=@id)
        UPDATE d SET Status='SKIPPED',Error='Duplicate historical job item.',AttemptToken=NULL,UpdatedAt=dbo.GetEnvDate()
          FROM dbo.ScrapeJobDetails d JOIN Duplicates x ON x.Id=d.Id WHERE x.n>1 AND d.Status IN ('PENDING','RUNNING');
        UPDATE d SET SellerId=COALESCE(d.SellerId,a.SellerId),LegacyScraping=CASE WHEN a.Status='Scraping' THEN 1 ELSE d.LegacyScraping END
          FROM dbo.ScrapeJobDetails d JOIN dbo.Asins a ON a.Id=d.AsinId WHERE d.JobId=@id AND d.Status='PENDING';`);
      await this.reconcile(tx, jobId);
      return { ...row, Status: 'RUNNING', LeaseToken: token };
    });
  }
  async heartbeat(jobId, token) {
    const r = await this.pool.request().input('id', this.sql.NVarChar(50), jobId).input('token', this.sql.NVarChar(50), token).input('seconds', this.sql.Int, this.leaseSeconds).query(`
      UPDATE dbo.ScrapeJobHistory SET LeaseExpiresAt=DATEADD(second,@seconds,SYSUTCDATETIME()),UpdatedAt=dbo.GetEnvDate()
      WHERE Id=@id AND LeaseToken=@token AND LeaseExpiresAt>SYSUTCDATETIME() AND Status='RUNNING';`);
    return r.rowsAffected[0] === 1;
  }
  async lockedJob(tx, jobId, token) {
    const row = (await tx.request().input('id', this.sql.NVarChar(50), jobId).input('token', this.sql.NVarChar(50), token).query(`
      SELECT *,CASE WHEN LeaseToken=@token AND LeaseExpiresAt>SYSUTCDATETIME() AND Status='RUNNING' THEN 1 ELSE 0 END AS Owned
      FROM dbo.ScrapeJobHistory WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`)).recordset[0];
    if (!row?.Owned) throw lostLease();
    return row;
  }
  async pending(jobId) {
    return (await this.pool.request().input('id', this.sql.NVarChar(50), jobId).query(`
      SELECT Id AS DetailId,AsinId AS Id,AsinCode,SellerId FROM dbo.ScrapeJobDetails WHERE JobId=@id AND Status='PENDING' ORDER BY CreatedAt,Id;`)).recordset;
  }
  async item(tx, job, detailId) {
    return (await tx.request().input('job', this.sql.NVarChar(50), job.Id).input('detail', this.sql.NVarChar(50), detailId).query(`
      SELECT d.* FROM dbo.ScrapeJobDetails d WITH(UPDLOCK,HOLDLOCK) WHERE d.JobId=@job AND d.Id=@detail;`)).recordset[0];
  }
  async itemAccess(tx, job, item) {
    if (!item?.SellerId || (job.TargetType === 'SELLER' && item.SellerId !== job.TargetId)) return 'Catalog ownership or identity changed.';
    if (job.JobType === 'API_FALLBACK') {
      const parent = await tx.request().input('run', this.sql.VarChar(50), job.ParentLiveRunId)
        .input('lease', this.sql.VarChar(50), job.ParentLiveLeaseToken).input('actor', this.sql.VarChar(50), job.InitiatedBy)
        .input('seller', this.sql.VarChar(50), item.SellerId).input('asin', this.sql.VarChar(50), item.AsinId)
        .input('code', this.sql.NVarChar(100), item.AsinCode).query(`
          SELECT r.Id FROM dbo.LiveSyncRuns r WITH(UPDLOCK,HOLDLOCK)
          JOIN dbo.SellerLiveSyncItems i WITH(UPDLOCK,HOLDLOCK) ON i.RunId=r.Id
          WHERE r.Id=@run AND r.LeaseToken=@lease AND r.LeaseExpiresAt>SYSUTCDATETIME()
            AND r.Status='RUNNING' AND r.SellerScopeId=@seller AND (r.ActorUserId=@actor OR (r.ActorUserId IS NULL AND @actor IS NULL))
            AND i.AsinId=@asin AND i.AsinCode=@code AND i.Status='PENDING';`);
      if (!parent.recordset.length) return 'The parent synchronization no longer owns this catalog item.';
    }
    let seller;
    try { ({ seller } = await this.access(tx, item.SellerId, job.InitiatedBy)); }
    catch (error) {
      if (error.code === 'seller_sync_paused') return 'Seller paused before synchronization could commit.';
      throw error;
    }
    const current = (await tx.request().input('id', this.sql.VarChar(50), item.AsinId).query(`
      SELECT Id,SellerId,AsinCode,Status,SellerPauseOwned,Marketplace FROM dbo.Asins WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`)).recordset[0];
    if (!current || current.SellerId !== item.SellerId || current.AsinCode !== item.AsinCode) return 'Catalog ownership or identity changed.';
    if (current.SellerPauseOwned || ['Archived', 'Inactive', 'Paused'].includes(current.Status)) return 'Catalog record is no longer eligible for synchronization.';
    if (!supportsScrapeMarket(seller.Marketplace, current.Marketplace)) return 'Marketplace is not supported by this scraper.';
    return null;
  }
  async setDetail(tx, detailId, status, error, token = null) {
    const result = await tx.request().input('id', this.sql.NVarChar(50), detailId).input('status', this.sql.NVarChar(20), status)
      .input('error', this.sql.NVarChar(this.sql.MAX), error || null).input('token', this.sql.NVarChar(50), token).query(`
        UPDATE dbo.ScrapeJobDetails SET Status=@status,Error=@error,AttemptToken=@token,UpdatedAt=dbo.GetEnvDate(),
          ScrapedAt=CASE WHEN @status='COMPLETED' THEN dbo.GetEnvDate() ELSE ScrapedAt END
        WHERE Id=@id AND Status IN ('PENDING','RUNNING');`);
    if (result.rowsAffected[0] !== 1) throw failure('SCRAPER_WRITE_MISMATCH', 'The expected job item was not updated.');
  }
  async prepare(jobId, token, detailId) {
    return this.transaction(async tx => {
      const job = await this.lockedJob(tx, jobId, token);
      if (job.CancelRequested) return null;
      const item = await this.item(tx, job, detailId);
      if (!item || item.Status !== 'PENDING') return null;
      const skip = await this.itemAccess(tx, job, item);
      if (skip) { await this.setDetail(tx, detailId, 'SKIPPED', skip); await this.reconcile(tx, jobId); return null; }
      await this.setDetail(tx, detailId, 'RUNNING', null, token);
      await tx.request().input('id', this.sql.NVarChar(50), detailId).query('UPDATE dbo.ScrapeJobDetails SET Attempts=Attempts+1 WHERE Id=@id;');
      return { Id: item.AsinId, AsinCode: item.AsinCode, SellerId: item.SellerId, DetailId: detailId };
    });
  }
  async commitItem(jobId, token, detailId, data, providerError) {
    return this.transaction(async tx => {
      const job = await this.lockedJob(tx, jobId, token);
      const item = await this.item(tx, job, detailId);
      if (!item || item.Status !== 'RUNNING' || item.AttemptToken !== token) return false;
      if (job.CancelRequested) { await this.setDetail(tx, detailId, 'CANCELLED', 'Cancelled before product data was committed.'); await this.reconcile(tx, jobId); return false; }
      const skip = await this.itemAccess(tx, job, item);
      if (skip) { await this.setDetail(tx, detailId, 'SKIPPED', skip); await this.reconcile(tx, jobId); return false; }
      const sql = this.sql;
      const request = tx.request().input('id', sql.VarChar(50), item.AsinId).input('seller', sql.VarChar(50), item.SellerId);
      let result;
      if (providerError) {
        result = await request.input('error', sql.NVarChar(sql.MAX), safeError(providerError)).query(`
          UPDATE a SET ScrapeStatus='FAILED',LastScrapeStatus='FAILED',LastScrapeError=@error,UpdatedAt=dbo.GetEnvDate()
          FROM dbo.Asins a WHERE a.Id=@id AND a.SellerId=@seller AND ${eligibleSql('a')};`);
      } else {
        const soldBy = merchantName(data.soldBy), id = merchantId(data.merchantId);
        const won = classifyFeaturedOffer({soldBy, merchantId: id});
        const fallback = job.JobType === 'API_FALLBACK';
        const missingOffer = fallback && won === null;
        // A fresh product page supersedes any marked winner in an older API offer array.
        const offers = won === null ? [] : [{isBuyBoxWinner: true, seller: soldBy, sellerId: id,
          priceAmount: Number.isFinite(data.currentPrice) && data.currentPrice > 0 ? data.currentPrice : null}];
        const errorText = missingOffer ? 'The product page did not identify a featured merchant.' : null;
        const text = (value, max) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
        const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
        result = await request.input('rating', sql.Decimal(3, 2), data.rating ?? null).input('reviews', sql.Int, data.reviewCount ?? null)
          .input('aplus', sql.Bit, data.hasAplus ?? null).input('title', sql.NVarChar(255), text(data.title, 255))
          .input('price', sql.Decimal(18,2), positive(data.currentPrice)).input('mrp', sql.Decimal(18,2), positive(data.mrp))
          .input('bsr', sql.Int, positive(data.bsr)).input('image', sql.NVarChar(sql.MAX), data.imageUrl || null)
          .input('brand', sql.NVarChar(255), text(data.brand, 255)).input('category', sql.NVarChar(255), text(data.category, 255))
          .input('availability', sql.NVarChar(255), text(data.availability, 255))
          .input('soldBy', sql.NVarChar(255), soldBy).input('merchant', sql.VarChar(50), id).input('won', sql.Bit, won)
          .input('offers', sql.NVarChar(sql.MAX), JSON.stringify(offers))
          .input('fallback', sql.Bit, fallback).input('status', sql.NVarChar(20), missingOffer ? 'FAILED' : 'COMPLETED')
          .input('error', sql.NVarChar(sql.MAX), errorText).query(`
          UPDATE a SET Rating=COALESCE(CASE WHEN @fallback=1 THEN Rating END,@rating,Rating),
            ReviewCount=COALESCE(CASE WHEN @fallback=1 THEN ReviewCount END,@reviews,ReviewCount),
            HasAplus=COALESCE(CASE WHEN @fallback=1 THEN HasAplus END,@aplus,HasAplus),
            Title=COALESCE(CASE WHEN @fallback=1 AND Title NOT LIKE 'Amazon Product%' THEN NULLIF(Title,'') END,@title,Title),
            CurrentPrice=COALESCE(@price,CurrentPrice),Mrp=COALESCE(@mrp,Mrp),BSR=COALESCE(CASE WHEN @fallback=1 THEN NULLIF(BSR,0) END,@bsr,BSR),
            Brand=COALESCE(CASE WHEN @fallback=1 THEN NULLIF(Brand,'') END,@brand,Brand),
            Category=COALESCE(CASE WHEN @fallback=1 THEN NULLIF(Category,'') END,@category,Category),
            ImageUrl=COALESCE(CASE WHEN @fallback=1 THEN NULLIF(ImageUrl,'') END,@image,ImageUrl),
            AvailabilityStatus=COALESCE(@availability,AvailabilityStatus),
            SoldBy=@soldBy,SoldBySec=NULL,FeaturedOfferMerchantId=@merchant,BuyBoxWin=@won,BuyBoxes=@offers,AllOffers=@offers,
            ScrapeStatus=@status,LastScrapeStatus=@status,LastScrapeError=@error,LastScrapedAt=dbo.GetEnvDate(),LastSyncSource='SCRAPER',UpdatedAt=dbo.GetEnvDate()
          FROM dbo.Asins a WHERE a.Id=@id AND a.SellerId=@seller AND ${eligibleSql('a')};`);
        if (missingOffer) providerError = failure('scraper_offer_unknown', errorText);
      }
      if (result.rowsAffected[0] !== 1) throw failure('SCRAPER_WRITE_MISMATCH', 'The expected catalog record was not updated.');
      if (job.JobType === 'API_FALLBACK') {
        // Persist the parent ledger in this transaction too. A restart after the
        // catalog commit must never send an already completed ASIN back to the provider.
        const parent = await tx.request().input('run', sql.VarChar(50), job.ParentLiveRunId)
          .input('lease', sql.VarChar(50), job.ParentLiveLeaseToken).input('asin', sql.VarChar(50), item.AsinId)
          .input('status', sql.VarChar(20), providerError ? 'FAILED' : 'COMPLETED')
          .input('code', sql.VarChar(80), providerError ? 'seller_sync_scraper_failed' : null).query(`
            UPDATE i SET Status=@status,ErrorCode=@code,UpdatedAt=SYSUTCDATETIME()
            FROM dbo.SellerLiveSyncItems i JOIN dbo.LiveSyncRuns r ON r.Id=i.RunId
            WHERE i.RunId=@run AND i.AsinId=@asin AND i.Status='PENDING'
              AND r.LeaseToken=@lease AND r.Status='RUNNING' AND r.LeaseExpiresAt>SYSUTCDATETIME();`);
        if (parent.rowsAffected[0] !== 1) throw failure('SCRAPER_WRITE_MISMATCH', 'The parent live run could not commit its result.');
      }
      await this.setDetail(tx, detailId, providerError ? 'FAILED' : 'COMPLETED', providerError ? safeError(providerError) : null);
      await this.reconcile(tx, jobId);
      return !providerError;
    });
  }
  async reconcile(tx, jobId) {
    const row = (await tx.request().input('id', this.sql.NVarChar(50), jobId).query(`
      SELECT COUNT(*) AS Total,
        COALESCE(SUM(CASE WHEN Status='COMPLETED' THEN 1 ELSE 0 END),0) AS Completed,
        COALESCE(SUM(CASE WHEN Status='FAILED' THEN 1 ELSE 0 END),0) AS Failed,
        COALESCE(SUM(CASE WHEN Status='SKIPPED' THEN 1 ELSE 0 END),0) AS Skipped,
        COALESCE(SUM(CASE WHEN Status='CANCELLED' THEN 1 ELSE 0 END),0) AS Cancelled,
        COALESCE(SUM(CASE WHEN Status IN ('PENDING','RUNNING') THEN 1 ELSE 0 END),0) AS Pending
      FROM dbo.ScrapeJobDetails WHERE JobId=@id;`)).recordset[0];
    const counts = countsOf(row);
    await tx.request().input('id', this.sql.NVarChar(50), jobId).input('total', this.sql.Int, counts.total)
      .input('completed', this.sql.Int, counts.completed).input('failed', this.sql.Int, counts.failed).input('skipped', this.sql.Int, counts.skipped).input('cancelled', this.sql.Int, counts.cancelled).query(`
        UPDATE dbo.ScrapeJobHistory SET TotalAsins=@total,CompletedAsins=@completed,FailedAsins=@failed,SkippedAsins=@skipped,CancelledAsins=@cancelled,UpdatedAt=dbo.GetEnvDate() WHERE Id=@id;`);
    return counts;
  }
  async clearLegacy(tx, job) {
    // Old code recorded no previous lifecycle value. Error is conservative; it
    // clears a completed job's transient without inventing an Active history.
    const owners = (await tx.request().input('job', this.sql.NVarChar(50), job.Id).query(`
      SELECT DISTINCT SellerId FROM dbo.ScrapeJobDetails WHERE JobId=@job AND LegacyScraping=1 AND SellerId IS NOT NULL ORDER BY SellerId;`)).recordset;
    await this.lockSellers(tx, owners.map(row => row.SellerId));
    for (const { SellerId: sellerId } of owners) {
      try { await this.access(tx, sellerId, job.InitiatedBy); }
      catch (error) {
        if (['seller_sync_access_changed', 'seller_sync_paused'].includes(error.code)) continue;
        throw error;
      }
      await tx.request().input('job', this.sql.NVarChar(50), job.Id).input('seller', this.sql.NVarChar(50), sellerId).query(`
        DECLARE @cleared TABLE(Id varchar(50));
        UPDATE a SET Status='Error',UpdatedAt=dbo.GetEnvDate() OUTPUT inserted.Id INTO @cleared
        FROM dbo.Asins a
        WHERE a.Status='Scraping' AND a.SellerPauseOwned=0 AND a.SellerId=@seller
          AND EXISTS(SELECT 1 FROM dbo.ScrapeJobDetails d WHERE d.JobId=@job AND d.AsinId=a.Id AND d.SellerId=a.SellerId AND d.LegacyScraping=1)
          AND NOT EXISTS(SELECT 1 FROM dbo.ScrapeJobDetails d JOIN dbo.ScrapeJobHistory h ON h.Id=d.JobId
            WHERE d.AsinId=a.Id AND d.JobId<>@job AND h.Status IN ('QUEUED','RUNNING'));
        UPDATE d SET Error=COALESCE(Error,'Legacy synchronization state cleared to Error; verify the catalog lifecycle before reactivating.')
          FROM dbo.ScrapeJobDetails d JOIN @cleared c ON c.Id=d.AsinId WHERE d.JobId=@job AND d.LegacyScraping=1;`);
    }
  }
  async finalize(tx, job, fatalError) {
    if (job.CancelRequested || fatalError) {
      const cancelled = job.CancelRequested || fatalError?.code === 'seller_sync_access_changed';
      await tx.request().input('id', this.sql.NVarChar(50), job.Id).input('status', this.sql.NVarChar(20), cancelled ? 'CANCELLED' : 'FAILED')
        .input('error', this.sql.NVarChar(this.sql.MAX), job.CancelRequested ? 'Cancelled by user.' : safeError(fatalError)).query(`
          UPDATE dbo.ScrapeJobDetails SET Status=@status,Error=@error,AttemptToken=NULL,UpdatedAt=dbo.GetEnvDate() WHERE JobId=@id AND Status IN ('PENDING','RUNNING');`);
    }
    const counts = await this.reconcile(tx, job.Id);
    const status = deriveStatus(counts, Boolean(job.CancelRequested || fatalError?.code === 'seller_sync_access_changed'));
    if (status !== 'QUEUED' && fatalError?.code !== 'seller_sync_access_changed') await this.clearLegacy(tx, job);
    await tx.request().input('id', this.sql.NVarChar(50), job.Id).input('status', this.sql.NVarChar(20), status)
      .input('error', this.sql.NVarChar(this.sql.MAX), fatalError ? safeError(fatalError) : job.CancelRequested ? 'Cancelled by user.' : null).query(`
        UPDATE dbo.ScrapeJobHistory SET Status=@status,Error=@error,FinishedAt=CASE WHEN @status='QUEUED' THEN NULL ELSE dbo.GetEnvDate() END,
          LeaseToken=NULL,LeaseExpiresAt=NULL,UpdatedAt=dbo.GetEnvDate() WHERE Id=@id;`);
    return { status, ...counts };
  }
  async finish(jobId, token, fatalError) {
    return this.transaction(async tx => this.finalize(tx, await this.lockedJob(tx, jobId, token), fatalError));
  }
  async cancel(jobId, userId = null) {
    validId(jobId, 'job');
    // Legacy rows may need current catalog ownership for discovery. Do this
    // outside SERIALIZABLE, then verify again after locking every seller so
    // cancellation never holds a catalog read lock while waiting for a pause.
    const discovered = (await this.pool.request().input('job', this.sql.NVarChar(50), jobId).query(`
      SELECT DISTINCT COALESCE(d.SellerId,a.SellerId) AS SellerId FROM dbo.ScrapeJobDetails d
      LEFT JOIN dbo.Asins a ON a.Id=d.AsinId WHERE d.JobId=@job;`)).recordset.map(item => item.SellerId);
    return this.transaction(async tx => {
      const row = (await tx.request().input('id', this.sql.NVarChar(50), jobId).query(`
        SELECT *,CASE WHEN LeaseExpiresAt>SYSUTCDATETIME() THEN 1 ELSE 0 END AS Leased FROM dbo.ScrapeJobHistory WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`)).recordset[0];
      if (!row) throw failure('scraper_not_found', 'Synchronization job not found.', 404);
      if (!ACTIVE.includes(row.Status)) return { jobId, cancelled: false, status: row.Status };
      // Cancellation is allowed for paused sellers but never with stale user
      // permissions. A BULK job requires access to every persisted owner.
      const prelocked = await this.lockSellers(tx, [...discovered, ...(row.TargetType === 'SELLER' ? [row.TargetId] : [])]);
      const owners = (await tx.request().input('job', this.sql.NVarChar(50), jobId).query(`
        SELECT DISTINCT COALESCE(d.SellerId,a.SellerId) AS SellerId FROM dbo.ScrapeJobDetails d
        LEFT JOIN dbo.Asins a ON a.Id=d.AsinId WHERE d.JobId=@job;`)).recordset.map(item => item.SellerId);
      if (row.TargetType === 'SELLER') owners.push(row.TargetId);
      if (userId !== null && owners.some(id => !id)) throw failure('seller_sync_access_changed', 'Job ownership is unavailable.', 403);
      if (owners.some(id => id && !prelocked.includes(id))) throw failure('seller_sync_access_changed', 'Job ownership changed before cancellation.', 403);
      for (const sellerId of [...new Set(owners.filter(Boolean))].sort()) await this.access(tx, sellerId, userId, true, false);
      await tx.request().input('id', this.sql.NVarChar(50), jobId).query('UPDATE dbo.ScrapeJobHistory SET CancelRequested=1,UpdatedAt=dbo.GetEnvDate() WHERE Id=@id;');
      if (!row.Leased) await this.finalize(tx, { ...row, CancelRequested: true });
      return { jobId, cancelled: true, status: row.Leased ? 'CANCELLING' : 'CANCELLED' };
    });
  }
  async get(jobId) {
    validId(jobId, 'job');
    return (await this.pool.request().input('id', this.sql.NVarChar(50), jobId).query(`
      SELECT Id,JobType,CASE WHEN Status='RUNNING' AND (LeaseExpiresAt IS NULL OR LeaseExpiresAt<=SYSUTCDATETIME()) THEN 'QUEUED' ELSE Status END AS Status,
        CASE WHEN Status='RUNNING' AND (LeaseExpiresAt IS NULL OR LeaseExpiresAt<=SYSUTCDATETIME()) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS RecoveryPending,
        TargetType,TargetId,InitiatedBy,TotalAsins,CompletedAsins,FailedAsins,SkippedAsins,CancelledAsins,
        StartedAt,FinishedAt,Error,CreatedAt,UpdatedAt,CancelRequested
      FROM dbo.ScrapeJobHistory WHERE Id=@id;`)).recordset[0] || null;
  }
  async details(jobId) {
    validId(jobId, 'job');
    return (await this.pool.request().input('id', this.sql.NVarChar(50), jobId).query(`
      SELECT Id,JobId,AsinId,AsinCode,SellerId,Status,Attempts,Error,ScrapedAt,CreatedAt,UpdatedAt
      FROM dbo.ScrapeJobDetails WHERE JobId=@id ORDER BY CreatedAt,Id;`)).recordset;
  }
  async recoverable(limit = 100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw failure('invalid_scraper_input', 'Invalid recovery limit.', 400);
    return (await this.pool.request().input('limit', this.sql.Int, limit).query(`
      SELECT TOP(@limit) Id FROM dbo.ScrapeJobHistory WHERE Status IN ('QUEUED','RUNNING')
        AND (LeaseExpiresAt IS NULL OR LeaseExpiresAt<=SYSUTCDATETIME()) ORDER BY CreatedAt,Id;`)).recordset;
  }
}

module.exports = { ScraperJobStore, normalizeInput, deriveStatus, safeError, ACTIVE, TERMINAL, validId };
