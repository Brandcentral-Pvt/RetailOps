const { makeFakePool } = require('../../testUtils/fakePool');
const XLSX = require('xlsx');

let mockPool;
let mockId = 0;

jest.mock('../../database/db', () => ({
  sql: require('../../testUtils/fakePool').FAKE_SQL,
  getPool: async () => mockPool,
  generateId: () => `id-${++mockId}`,
  withTransaction: async (fn) => fn(mockPool),
}));

jest.mock('../../services/liveDataSyncService', () => ({
  syncSellerLiveData: jest.fn().mockResolvedValue({
    success: true,
    updatedAsins: 1,
    failedAsins: 0,
    pendingAsinsCount: 0,
  }),
}));

const { clearPolicyCache } = require('../../services/oos/oosPolicyService');
const { normalizeRows } = require('../../services/oos/oosUploadService');
const incidents = require('../../services/oos/oosIncidentService');
const sync = require('../../services/oos/oosSyncService');
const exportsService = require('../../services/oos/oosExportService');
const submission = require('../../services/oos/oosSubmissionService');

const run = {
  Id: 'run-1', SellerId: 'seller-1', SellerName: 'Acme', Channel: 'amazon.in',
  RunDate: '2026-10-23', Status: 'RECONCILED', PolicyVersion: 'v1',
  CreatedBy: 'preparer', ManifestJson: '{"eligibleActiveAsins":10}',
};

const asinOos = {
  AsinCode: 'A1', Availability: 'OutOfStock', AvailabilityStatus: 'Currently unavailable.',
  ScrapeStatus: 'COMPLETED', StockLevel: null, LastScrapedAt: new Date(),
};
const freshObs = (source, qty) => ({
  Source: source, Channel: 'amazon.in', RawQuantity: qty,
  RawAvailability: null, RawStatus: null, SourceTimestamp: new Date(),
});

function resyncPool({ existingJob = null, asin = asinOos, observations = [freshObs('BRAND_CENTRAL', 5), freshObs('VENDOR_CENTRAL', 3)] } = {}) {
  return makeFakePool([
    { match: /FROM OosRuns WHERE Id = @id/, rows: [run] },
    { match: /FROM Asins WHERE SellerId = @sellerId AND Marketplace = @channel AND AsinCode = @asin/, rows: [asin] },
    { match: /FROM OosObservations WHERE RunId = @runId AND AsinCode = @asin/, rows: observations },
    { match: /FROM OosDecisions/, rows: [{ Id: 'dec-1', Category: 'DISCREPANCY', Revision: 2 }] },
    { match: /FROM OosResyncJobs WHERE IdempotencyKey = @key/, rows: existingJob ? [existingJob] : [] },
    { match: /INSERT INTO OosResyncJobs/, rows: [{ Id: 'job-1', Status: 'QUEUED' }] },
  ]);
}

beforeEach(() => {
  clearPolicyCache();
  mockId = 0;
  mockPool = makeFakePool();
});

describe('upload normalisation', () => {
  it('preserves a missing quantity as null (never 0) and records invalid ASINs', () => {
    const { rows, invalid } = normalizeRows([
      { asin: 'B00GOOD123', quantity: null, availability: 'Currently unavailable.' },
      { asin: 'not-an-asin', quantity: 0 },
      { asin: '', quantity: 4 },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBeNull();
    expect(invalid.map((r) => r.invalidReason)).toEqual(['INVALID_ASIN', 'MISSING_ASIN']);
  });

  it('deduplicates by ASIN, preferring the row with a real quantity', () => {
    const { rows } = normalizeRows([
      { asin: 'B00GOOD123', quantity: null, availability: 'In stock' },
      { asin: 'B00GOOD123', quantity: 7, availability: 'In stock' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(7);
  });

  it('accepts alternate column names through a mapping', () => {
    const { rows } = normalizeRows(
      [{ 'ASIN Code': 'B00GOOD123', 'Stock Level': '3', 'Stock Status': 'Only 3 left in stock.' }],
      {},
    );
    expect(rows[0].asin).toBe('B00GOOD123');
    expect(rows[0].quantity).toBe(3);
  });
});

describe('durable incidents', () => {
  it('appends evidence instead of duplicating an open incident', async () => {
    const open = { Id: 'inc-1', SellerId: 's1', Channel: 'amazon.in', AsinCode: 'A1', Status: 'OPEN' };
    mockPool = makeFakePool([
      { match: /FROM OosIncidents\s+WHERE SellerId = @sellerId AND Channel = @channel AND AsinCode = @asin/, rows: [open] },
    ]);
    const result = await incidents.ensureOpenIncident({
      sellerId: 's1', channel: 'amazon.in', asin: 'A1', runId: 'run-1', detail: { category: 'DISCREPANCY' },
    });
    expect(result.created).toBe(false);
    expect(result.incident.Id).toBe('inc-1');
    expect(mockPool.callWhere(/INSERT INTO OosIncidents/)).toBeNull();
    const evidence = mockPool.callWhere(/INSERT INTO OosIncidentEvents/);
    expect(evidence.inputs.eventType).toBe('EVIDENCE');
  });

  it('creates one incident + OPENED event when none is open', async () => {
    mockPool = makeFakePool([
      { match: /FROM OosIncidents\s+WHERE SellerId = @sellerId AND Channel = @channel AND AsinCode = @asin/, rows: [] },
      { match: /INSERT INTO OosIncidents/, rows: [{ Id: 'id-1', Status: 'OPEN' }] },
    ]);
    const result = await incidents.ensureOpenIncident({ sellerId: 's1', channel: 'amazon.in', asin: 'A1' });
    expect(result.created).toBe(true);
    expect(mockPool.callWhere(/INSERT INTO OosIncidentEvents/).inputs.eventType).toBe('OPENED');
  });
});

describe('resync', () => {
  it('collapses duplicate requests on the idempotency key', async () => {
    mockPool = resyncPool({ existingJob: { Id: 'job-old', Status: 'QUEUED' } });
    const result = await sync.requestResync({ runId: 'run-1', asin: 'A1', requestedBy: 'u1' });
    expect(result.created).toBe(false);
    expect(result.job.Id).toBe('job-old');
    expect(mockPool.callWhere(/INSERT INTO OosResyncJobs/)).toBeNull();
  });

  it('refuses a resync when evidence is not fresh/positive', async () => {
    mockPool = resyncPool({ asin: { ...asinOos, Availability: 'InStock', AvailabilityStatus: 'In stock' }, observations: [] });
    await expect(sync.requestResync({ runId: 'run-1', asin: 'A1' })).rejects.toMatchObject({
      status: 422, code: 'RESYNC_NOT_ELIGIBLE',
    });
  });

  it('accepting a request alone never resolves the discrepancy', async () => {
    mockPool = makeFakePool([
      { match: /FROM OosResyncJobs WHERE Id = @id/, rows: [{ Id: 'job-1', SellerId: 's1', Channel: 'amazon.in', AsinCode: 'A1', RunId: 'run-1', CreatedAt: new Date('2026-10-23T10:00:00Z') }] },
    ]);
    const result = await sync.verifyResync('job-1', 'u1');
    expect(result.resolved).toBe(false);
    expect(result.status).toBe('OPEN_DISCREPANCY');
    const update = mockPool.callWhere(/UPDATE OosResyncJobs/);
    expect(update.inputs.status).toBe('OPEN_DISCREPANCY');
  });

  it('resolves only on a newer verified in-stock observation', async () => {
    mockPool = makeFakePool([
      { match: /FROM OosResyncJobs WHERE Id = @id/, rows: [{ Id: 'job-1', SellerId: 's1', Channel: 'amazon.in', AsinCode: 'A1', RunId: 'run-1', CreatedAt: new Date('2026-10-23T10:00:00Z') }] },
      { match: /FROM Asins WHERE SellerId = @sellerId AND Marketplace = @channel AND AsinCode = @asin/, rows: [{ AsinCode: 'A1', Availability: 'InStock', LastScrapedAt: new Date('2026-10-23T11:00:00Z') }] },
      { match: /SELECT TOP 1 Id FROM OosIncidents/, rows: [{ Id: 'inc-1' }] },
      { match: /FROM OosIncidents WHERE Id = @id/, rows: [{ Id: 'inc-1', Status: 'OPEN' }] },
    ]);
    const result = await sync.verifyResync('job-1', 'u1');
    expect(mockPool.callWhere(/FROM Asins WHERE SellerId = @sellerId AND Marketplace = @channel AND AsinCode = @asin/).inputs).toEqual(expect.objectContaining({ sellerId: 's1', channel: 'amazon.in', asin: 'A1' }));
    expect(result.resolved).toBe(true);
    expect(result.status).toBe('VERIFIED_RECOVERED');
    expect(result.incidentResolved).toBe(true);
  });
});

describe('immutable export', () => {
  function exportPool() {
    return makeFakePool([
      { match: /FROM OosRuns WHERE Id = @id/, rows: [run] },
      { match: /FROM vw_OosAffectedAsins v WHERE v.RunId = @runId/, rows: [{ AsinCode: 'A1', Category: 'DISCREPANCY', RuleId: 'R2', Confidence: 85, Revision: 1, Reason: 'x', EvidenceJson: '{}' }] },
      { match: /FROM OosImports WHERE RunId = @runId/, rows: [{ Id: 'imp-1', SourceType: 'BRAND_CENTRAL', TotalRows: 2, AcceptedCount: 2, RejectedCount: 0, Status: 'VALIDATED', FileHash: 'h' }] },
      { match: /FROM OosIncidents WHERE SellerId = @sellerId AND Channel = @channel/, rows: [{ Id: 'inc-1', AsinCode: 'A1', Status: 'OPEN', OwnerId: 'u1' }] },
      { match: /FROM OosResyncJobs WHERE RunId = @runId/, rows: [] },
      { match: /ISNULL\(MAX\(Version\), 0\) AS MaxVersion/, rows: [{ MaxVersion: 1 }] },
      { match: /INSERT INTO OosExports/, rows: [{ Id: 'exp-1', Version: 2, FileHash: 'abc' }] },
    ]);
  }

  it('writes four required sheets, stores the exact workbook hash and never overwrites an export', async () => {
    const fs = require('fs');
    const crypto = require('crypto');
    const writtenPaths = [];
    try {
      mockPool = exportPool();
      const a = await exportsService.buildExport('run-1', { createdBy: 'u1' });
      const first = mockPool.callWhere(/INSERT INTO OosExports/).inputs;
      writtenPaths.push(first.storagePath);
      mockPool = exportPool();
      const b = await exportsService.buildExport('run-1', { createdBy: 'u1' });
      const second = mockPool.callWhere(/INSERT INTO OosExports/).inputs;
      writtenPaths.push(second.storagePath);
      expect(XLSX.read(a.buffer, { type: 'buffer' }).SheetNames).toEqual([
        '01 Active OOS', '02 Discrepancies', '03 Resync Resolved', '04 Summary & Sources',
      ]);
      expect(a.sheets).toHaveLength(4);
      expect(a.fileHash).toBe(crypto.createHash('sha256').update(a.buffer).digest('hex'));
      expect(b.fileHash).toBe(crypto.createHash('sha256').update(b.buffer).digest('hex'));
      expect(first.fileHash).toBe(a.fileHash);
      expect(first.fileName).toBe('oos-export-v2.xlsx');
      expect(second.storagePath).not.toBe(first.storagePath);
      expect(Buffer.isBuffer(a.buffer)).toBe(true);
      expect(Buffer.compare(fs.readFileSync(first.storagePath),a.buffer)).toBe(0);
      expect(Buffer.compare(fs.readFileSync(second.storagePath),b.buffer)).toBe(0);
      expect(a.version).toBe(2);
    } finally {
      for (const path of writtenPaths) fs.rmSync(path, { force: true });
    }
  });
});

describe('daily submission gate', () => {
  const owned = {
    AsinCode: 'A1', OwnerId: 'u1', CommunicationStatus: 'APPROVED',
    NextAction: 'Chase PO', FollowUpDate: '2026-10-24',
  };

  function submissionPool({ openIncidents = [owned], exportRow = { Version: 2, FileHash: 'hash-1' }, runStatus = 'RECONCILED', latestReview = null } = {}) {
    return makeFakePool([
      { match: /FROM OosRuns WHERE Id = @id/, rows: [{ ...run, Status: runStatus }] },
      { match: /FROM OosSubmissionReviews WHERE RunId = @runId/, rows: latestReview ? [latestReview] : [] },
      { match: /AS Missing/, rows: [{ Missing: 0 }] },
      { match: /FROM OosImports WHERE RunId = @runId/, rows: [{ Id: 'imp-1', Status: 'VALIDATED' }] },
      { match: /FROM OosIncidents WHERE SellerId = @sellerId AND Channel = @channel AND Status = 'OPEN'/, rows: openIncidents },
      { match: /FROM OosExports WHERE RunId = @runId ORDER BY Version DESC/, rows: exportRow ? [exportRow] : [] },
      { match: /INSERT INTO OosSubmissionReviews/, rows: [{ Id: 'rev-1', Status: 'APPROVED' }] },
    ]);
  }

  it('submits while fully-owned open incidents persist; only independent review closes it', async () => {
    mockPool = submissionPool();
    const result = await submission.submitRun('run-1', { actorId: 'u1' });
    expect(result.ok).toBe(true);
    expect(result.runStatus).toBe('SUBMITTED');
    expect(result.openIncidents).toBe(1);
    expect(mockPool.callWhere(/UPDATE OosRuns SET Status = 'CLOSED'/)).toBeNull();
    expect(mockPool.callWhere(/INSERT INTO OosSubmissionReviews/).inputs).toEqual(expect.objectContaining({ reviewerId: null, status: 'SUBMITTED' }));
    mockPool = submissionPool({ runStatus: 'SUBMITTED', latestReview: { Status: 'SUBMITTED', BlockingReasonsJson: '[]' } });
    const reviewed = await submission.reviewSubmission('run-1', { reviewerId: 'reviewer-1', actorId: 'reviewer-1', decision: 'APPROVED' });
    expect(reviewed.runStatus).toBe('CLOSED');
    expect(mockPool.callWhere(/UPDATE OosRuns SET Status = 'CLOSED'/)).not.toBeNull();
  });

  it('blocks when an open incident has no owner/communication/follow-up', async () => {
    mockPool = submissionPool({ openIncidents: [{ AsinCode: 'A1', OwnerId: 'u1' }] });
    const result = await submission.submitRun('run-1', { reviewerId: 'reviewer-1' });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/communication status/i);
    expect(mockPool.callWhere(/UPDATE OosRuns SET Status = 'CLOSED'/)).toBeNull();
  });

  it('requires a reviewer independent of the preparer', async () => {
    mockPool = submissionPool();
    await expect(submission.reviewSubmission('run-1', { reviewerId: 'preparer', actorId: 'preparer', decision: 'APPROVED' })).rejects.toMatchObject({ code: 'SELF_REVIEW_FORBIDDEN' });
    await expect(submission.reviewSubmission('run-1', { reviewerId: 'reviewer-1', actorId: 'preparer', decision: 'APPROVED' })).rejects.toMatchObject({ code: 'REVIEWER_MISMATCH' });
    await expect(submission.reviewSubmission('run-1', { reviewerId: 'reviewer-1', actorId: 'reviewer-1', decision: 'APPROVED' })).rejects.toMatchObject({ code: 'REVIEW_NOT_SUBMITTED' });
  });

  it('blocks when no immutable export exists', async () => {
    mockPool = submissionPool({ exportRow: null });
    const result = await submission.submitRun('run-1', { reviewerId: 'reviewer-1' });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/export/i);
  });
});