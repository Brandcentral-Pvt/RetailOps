'use strict';

const security = require('./sellerSecurity');

const fields = ['Id', 'JobType', 'Status', 'TargetType', 'TargetId', 'InitiatedBy', 'TotalAsins',
  'CompletedAsins', 'FailedAsins', 'SkippedAsins', 'CancelledAsins', 'StartedAt', 'FinishedAt', 'CreatedAt', 'UpdatedAt'];
const states = new Set(['QUEUED', 'RUNNING', 'CANCELLING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'SKIPPED', 'INTERRUPTED']);
const recoveryCondition = "j.Status='RUNNING' AND (j.LeaseExpiresAt IS NULL OR j.LeaseExpiresAt<=SYSUTCDATETIME())";
const recoveryProjection = `CASE WHEN ${recoveryCondition} THEN 1 ELSE 0 END AS RecoveryPending`;

function validJobId(id) {
  if (typeof id !== 'string' || !id || id.length > 50 || /[\s,*\x00-\x1f\x7f]/.test(id)) {
    throw security.invalid('One valid synchronization job identifier is required.');
  }
}

// A legacy bulk job is visible only if every recorded product is still inside
// the reader's seller and marketplace scope. Orphaned details fail closed.
function jobScope(request, sql, user, alias = 'j') {
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(alias)) throw new Error('Invalid SQL alias');
  const allowed = 'SELECT S.Id FROM dbo.Sellers S' + security.bindScope(request, sql, user, {}, 'S');
  return `(
    (${alias}.TargetType='SELLER' AND ${alias}.TargetId IN (${allowed}))
    OR (${alias}.TargetType='BULK' AND EXISTS(SELECT 1 FROM dbo.ScrapeJobDetails d WHERE d.JobId=${alias}.Id))
  ) AND NOT EXISTS(
    SELECT 1 FROM dbo.ScrapeJobDetails d LEFT JOIN dbo.Asins a ON a.Id=d.AsinId
    WHERE d.JobId=${alias}.Id AND (a.SellerId IS NULL OR a.SellerId NOT IN (${allowed})
      OR (d.SellerId IS NOT NULL AND d.SellerId<>a.SellerId)
      OR (${alias}.TargetType='SELLER' AND a.SellerId<>${alias}.TargetId))
  )`;
}

function publicJob(row) {
  if (!row) return null;
  const out = Object.fromEntries(fields.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
  out.RecoveryPending = Boolean(row.RecoveryPending);
  if (row.RecoveryPending && row.Status === 'RUNNING') out.Status = 'QUEUED';
  if (row.CancelRequested && ['QUEUED', 'RUNNING'].includes(row.Status)) out.Status = 'CANCELLING';
  out.Error = row.Error ? 'Synchronization did not finish successfully. Review its item results and retry eligible work.' : null;
  return out;
}

function publicDetail(row) {
  const allowed = ['Id', 'JobId', 'AsinId', 'AsinCode', 'Status', 'Attempts', 'ScrapedAt', 'CreatedAt', 'UpdatedAt'];
  return {
    ...Object.fromEntries(allowed.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])),
    Error: row.Error ? (row.Status === 'COMPLETED'
      ? 'This catalog record has a prior synchronization state that needs review before reactivation.'
      : 'This item could not be synchronized. Retry eligible failed items.') : null,
  };
}

async function checkedScraperJob({ pool, sql, user, jobId }) {
  validJobId(jobId);
  const request = pool.request().input('jobId', sql.NVarChar(50), jobId);
  const scope = jobScope(request, sql, user);
  const row = (await request.query(`SELECT ${fields.map(name => 'j.' + name).join(',')},j.Error,j.CancelRequested,${recoveryProjection}
    FROM dbo.ScrapeJobHistory j WHERE j.Id=@jobId AND ${scope}`)).recordset[0];
  if (!row) throw Object.assign(new Error('Synchronization job is unavailable.'), { status: 404, code: 'sync_job_not_found' });
  return publicJob(row);
}

async function listScraperJobs({ pool, sql, user, limit = 20, status, sellerId }) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw security.invalid('Job history limit must be between 1 and 100.');
  if (status !== undefined && (typeof status !== 'string' || !states.has(status))) throw security.invalid('Invalid synchronization job status.');
  const request = pool.request().input('limit', sql.Int, limit);
  const scope = jobScope(request, sql, user);
  if (status) request.input('status', sql.NVarChar(20), status);
  if (sellerId) request.input('seller', sql.VarChar(50), sellerId);
  const statusFilter = status === 'CANCELLING' ? " AND j.Status IN ('QUEUED','RUNNING') AND j.CancelRequested=1"
    : status === 'QUEUED' ? ` AND (j.Status='QUEUED' OR (${recoveryCondition})) AND j.CancelRequested=0`
      : status === 'RUNNING' ? " AND j.Status='RUNNING' AND j.LeaseExpiresAt>SYSUTCDATETIME() AND j.CancelRequested=0"
        : status ? ' AND j.Status=@status' : '';
  const result = await request.query(`SELECT TOP (@limit) ${fields.map(name => 'j.' + name).join(',')},j.Error,j.CancelRequested,${recoveryProjection}
    FROM dbo.ScrapeJobHistory j WHERE ${scope}${statusFilter}
    ${sellerId ? `AND ((j.TargetType='SELLER' AND j.TargetId=@seller) OR
      (j.TargetType='BULK' AND EXISTS(SELECT 1 FROM dbo.ScrapeJobDetails sd JOIN dbo.Asins a ON a.Id=sd.AsinId WHERE sd.JobId=j.Id AND a.SellerId=@seller)))` : ''}
    ORDER BY j.CreatedAt DESC,j.Id DESC`);
  return result.recordset.map(publicJob);
}

async function scopedScraperStats({ pool, sql, user }) {
  const jobs = pool.request(), asins = pool.request();
  const jobWhere = jobScope(jobs, sql, user);
  const sellerWhere = security.bindScope(asins, sql, user, {}, 'S');
  const [counts, catalog, history] = await Promise.all([
    jobs.query(`SELECT COUNT(*) AS totalJobs,COALESCE(SUM(j.CompletedAsins),0) AS totalScraped,
      COALESCE(SUM(j.FailedAsins),0) AS totalFailed,
      COALESCE(SUM(CASE WHEN j.Status IN ('QUEUED','RUNNING') THEN 1 ELSE 0 END),0) AS activeJobs,
      COALESCE(SUM(CASE WHEN j.Status='RUNNING' AND j.LeaseExpiresAt>SYSUTCDATETIME() THEN 1 ELSE 0 END),0) AS running
      FROM dbo.ScrapeJobHistory j WHERE ${jobWhere}`),
    asins.query(`SELECT COUNT(*) AS asinsScraped FROM dbo.Asins a
      WHERE a.SellerId IN (SELECT S.Id FROM dbo.Sellers S${sellerWhere})
        AND (a.ScrapeStatus='COMPLETED' OR a.LastScrapeStatus='COMPLETED')`),
    listScraperJobs({ pool, sql, user, limit: 1 }),
  ]);
  return { ...counts.recordset[0], asinsScraped: catalog.recordset[0].asinsScraped, lastJob: history[0] || null };
}

async function scopedSellerSummary({ pool, sql, user }) {
  const request = pool.request(), where = security.bindScope(request, sql, user, {}, 'S');
  const result = await request.query(`SELECT TOP(10) S.Id,S.Name,COUNT(a.Id) AS TotalAsins,
    SUM(CASE WHEN a.ScrapeStatus='COMPLETED' OR a.LastScrapeStatus='COMPLETED' THEN 1 ELSE 0 END) AS ScrapedCount,
    MAX(a.LastScrapedAt) AS LastScrapedAt FROM dbo.Sellers S LEFT JOIN dbo.Asins a ON a.SellerId=S.Id
    ${where} GROUP BY S.Id,S.Name ORDER BY LastScrapedAt DESC,S.Id`);
  return result.recordset.map(row => ({ sellerId: row.Id, sellerName: row.Name,
    totalAsins: row.TotalAsins || 0, scrapedCount: row.ScrapedCount || 0, lastScrapedAt: row.LastScrapedAt || null }));
}

module.exports = { checkedScraperJob, listScraperJobs, publicJob, publicDetail, jobScope, scopedScraperStats, scopedSellerSummary };
