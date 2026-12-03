'use strict';
const taskRuntimeControl = require('../taskRuntimeControl');

const { createHash, randomUUID } = require('node:crypto');
const foundation = require('./replacementFoundation');
const { projectExecution } = require('./replacementExecutionPlan');
const execution = require('./replacementExecutionPersistence');
const review = require('./replacementReviewPersistence');
const outbox = require('./replacementOutbox');

const MODES = Object.freeze(['operations', 'reviews', 'reports']);
const STATES = Object.freeze(['DRAFT', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REWORK', 'REJECTED', 'CANCELLED']);
const REVIEW_STATES = Object.freeze(['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REWORK', 'REJECTED']);
const availability = (enabled = false) => ({ decisionsEnabled: enabled, verificationEnabled: false,
  capabilities: { write: enabled, reviewDecisions: enabled, verification: false } });
const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const invalid = message => error('TASK_OVERSIGHT_INVALID', message, 400);
const forbidden = () => error('TASK_OVERSIGHT_FORBIDDEN', 'Task oversight is not authorized.', 403);
const invalidState = () => error('TASK_OVERSIGHT_STATE_INVALID', 'The stored task submission is unavailable.');
const identifier = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(value) || /^(all|none)$/i.test(value)) throw invalid('A valid internal identifier is required.');
  return value;
};
const hash = value => createHash('sha256').update(value).digest('hex');

function mode(value = 'operations') {
  if (!MODES.includes(value)) throw invalid('Unsupported task oversight view.');
  return value;
}

function filters(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => !['mode', 'page', 'limit', 'status', 'search', 'sellerId'].includes(key))) throw invalid('Unsupported task filter.');
  const integer = (value, fallback, maximum) => {
    if (value === undefined) return fallback;
    if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value))) throw invalid('Invalid task pagination.');
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1 || n > maximum) throw invalid('Invalid task pagination.');
    return n;
  };
  const view = mode(query.mode);
  const status = query.status === undefined || query.status === '' ? null : query.status;
  if (status !== null && (!STATES.includes(status) || (view === 'reviews' && !REVIEW_STATES.includes(status)))) throw invalid('Unsupported task status.');
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 200)) throw invalid('Search must contain at most 200 characters.');
  const sellerId = query.sellerId === undefined || query.sellerId === '' ? null : identifier(query.sellerId);
  return { mode: view, page: integer(query.page, 1, 100000), limit: integer(query.limit, 25, 100), status, search: query.search?.trim() || null, sellerId };
}

function assertMode(user, view) {
  mode(view);
  foundation.assertCapability(user, 'tasks_view');
  foundation.assertCapability(user, view === 'reviews' ? 'tasks_approve' : 'tasks_manage');
}

function itemFilters(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => !['mode', 'page', 'limit'].includes(key))) throw invalid('Unsupported submission item filter.');
  return filters(query);
}

// A scope predicate is shared by summaries, paginated rows, task detail and
// downloads. A mixed-portfolio task is either wholly visible or wholly hidden.
function scopePredicate(request, sql, user, view, security, strictScope, { events = false } = {}) {
  assertMode(user, view);
  let scope;
  try { scope = strictScope(user); } catch { throw forbidden(); }
  const sellerIds = [...new Set(scope.sellerIds)];
  if (!scope.unrestricted && sellerIds.length > 1000) throw forbidden();
  const markets = security.marketScope(user);
  request.input('actor', sql.VarChar(50), user.Id)
    .input('unrestricted', sql.Bit, scope.unrestricted)
    .input('allowedSellers', sql.NVarChar(sql.MAX), JSON.stringify(sellerIds))
    .input('allowedMarkets', sql.NVarChar(sql.MAX), markets === null ? null : JSON.stringify(markets));
  const review = view === 'reviews' ? ` AND i.ReviewerId=@actor AND i.AssignedTo IS NOT NULL AND i.AssignedTo<>@actor
    ${events ? '' : "AND i.Status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','REWORK','REJECTED')"}
    AND EXISTS(SELECT 1 FROM dbo.PemsReplacementSubmissions rs WHERE rs.TaskInstanceId=i.Id)` : '';
  return `i.ReplacementVersionId IS NOT NULL AND i.Source='REPLACEMENT'
    AND EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id)
    AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b LEFT JOIN dbo.Sellers s ON s.Id=b.SellerId
      WHERE b.TaskInstanceId=i.Id AND (s.Id IS NULL OR s.Marketplace IS NULL OR b.MarketplaceSnapshot IS NULL OR b.MarketplaceSnapshot<>'amazon.in'
        OR ${security.marketplaceSql('s')}<>b.MarketplaceSnapshot
        OR (@unrestricted=0 AND NOT EXISTS(SELECT 1 FROM OPENJSON(@allowedSellers) a WHERE a.value=b.SellerId))
        OR (@allowedMarkets IS NOT NULL AND NOT EXISTS(SELECT 1 FROM OPENJSON(@allowedMarkets) m WHERE m.value=b.MarketplaceSnapshot))))${review}`;
}

function submission(row, task) {
  if (!row) return null;
  let snapshot;
  try { snapshot = JSON.parse(row.snapshotJson); } catch { throw invalidState(); }
  if (typeof row.snapshotJson !== 'string' || hash(row.snapshotJson) !== row.snapshotHash || !snapshot ||
      snapshot.versionId !== task.versionId || row.versionId !== task.versionId || snapshot.revision !== row.revision ||
      !Array.isArray(snapshot.activities)) throw invalidState();
  return { id: row.id, versionId: row.versionId, revision: row.revision, submittedBy: row.submittedBy,
    submittedAt: row.submittedAt, snapshotHash: row.snapshotHash, snapshot };
}

function sealedEvidence(value) {
  if (!value) return [];
  const files = [], seen = new Set();
  for (const activity of value.snapshot.activities) {
    if (!activity || !Array.isArray(activity.evidence)) throw invalidState();
    for (const file of activity.evidence) {
      if (!activity.completed || !file || file.activityId !== activity.id || !/^[A-Za-z0-9_-]{1,50}$/.test(file.id || '') ||
          !/^[a-f0-9]{64}$/.test(file.hash || '') || seen.has(file.id)) throw invalidState();
      files.push({ id: file.id, activityId: file.activityId, hash: file.hash });
      seen.add(file.id);
    }
  }
  return files;
}

function submittedPlan(snapshot, rows, value) {
  const byId = new Map(value.snapshot.activities.map(activity => [activity.id, activity]));
  if (byId.size !== rows.length || byId.size !== value.snapshot.activities.length) throw invalidState();
  const sealedRows = rows.map(row => {
    const saved = byId.get(row.Id);
    if (!saved || saved.key !== row.WorkflowActivityKey || !Number.isSafeInteger(saved.revision) || typeof saved.completed !== 'boolean') throw invalidState();
    return { ...row, OutputJson: saved.output === null ? null : JSON.stringify(saved.output), OutputRevision: saved.revision,
      IsCompleted: saved.completed, EvidenceCount: saved.evidence.length };
  });
  return projectExecution(snapshot, sealedRows);
}

const TASK_COLUMNS = `i.Id id,i.Title title,i.Description description,i.Status status,i.ReplacementRevision revision,
  i.ReplacementVersionId versionId,i.AssignedTo assignedTo,i.ReviewerId reviewerId,i.DueDate dueDate,i.CreatedAt createdAt,
  i.ReplacementOccurrenceUtc occurrenceAt,
  COALESCE(NULLIF(LTRIM(RTRIM(CONCAT(au.FirstName,' ',au.LastName))),''),NULLIF(i.AssigneeName,''),i.AssignedTo) assigneeName,
  COALESCE(NULLIF(LTRIM(RTRIM(CONCAT(ru.FirstName,' ',ru.LastName))),''),NULLIF(i.ReviewerName,''),i.ReviewerId) reviewerName,
  JSON_VALUE(CASE WHEN ISJSON(i.ViewDefinitionSnapshot)=1 THEN i.ViewDefinitionSnapshot END,'$.viewKey') viewKey,
  (SELECT COUNT(*) FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=i.Id) portfolioCount,
  (SELECT COUNT(*) FROM dbo.PemsTaskCatalogItems c WHERE c.TaskInstanceId=i.Id) itemCount,
  latest.Id submissionId,latest.Revision submissionRevision,latest.SubmittedAtUtc submittedAt,
  CASE WHEN latest.Id IS NULL THEN 'NOT_SUBMITTED' ELSE 'DECISIONS_DISABLED' END reviewReadiness`;
const TASK_JOINS = `LEFT JOIN dbo.Users au ON au.Id=i.AssignedTo LEFT JOIN dbo.Users ru ON ru.Id=i.ReviewerId
  OUTER APPLY(SELECT TOP(1) rs.Id,rs.Revision,rs.SubmittedAtUtc FROM dbo.PemsReplacementSubmissions rs
    WHERE rs.TaskInstanceId=i.Id ORDER BY rs.Revision DESC,rs.Id DESC) latest`;

function makeOversight({ sql, getPool, resolveAccessProfile, security, strictScope, isEnabled = foundation.enabled,
  isReviewEnabled = foundation.reviewEnabled, generateId = () => randomUUID().replace(/-/g, '').slice(0, 24) }) {
  const requireEnabled = () => {
    if (!isEnabled()) throw error('TASK_FOUNDATION_DISABLED', 'Versioned task oversight is not enabled.');
  };
  async function transaction(work) {
    const pool = await getPool();
    for (let attempt = 0; attempt < 3; attempt++) {
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try { const result = await work(tx); await tx.commit(); return result; }
      catch (e) { await tx.rollback().catch(() => {}); if (e.number !== 1205 || attempt === 2) throw e; }
    }
  }
  async function actor(tx, actorId, view) {
    const row = (await tx.request().input('actor', sql.VarChar(50), identifier(actorId)).query(`SELECT U.Id,U.RoleId,U.IsActive,
      U.ExtraPermissions,U.ExcludedPermissions,U.ForcePasswordReset,U.PasswordExpiresAt,U.IsFirstLogin,U.SetupCompletedAt,
      R.Name RoleName,R.DisplayName RoleDisplayName,R.IsActive RoleActive
      FROM dbo.Users U WITH(HOLDLOCK) JOIN dbo.Roles R WITH(HOLDLOCK) ON R.Id=U.RoleId WHERE U.Id=@actor;`)).recordset[0];
    if (!row?.IsActive || !row.RoleActive || row.ForcePasswordReset || (row.IsFirstLogin && !row.SetupCompletedAt) ||
        (row.PasswordExpiresAt && new Date(row.PasswordExpiresAt) <= new Date())) throw forbidden();
    const user = { Id: row.Id, ...await resolveAccessProfile(row, tx) };
    assertMode(user, view);
    return user;
  }
  const scopedRequest = (tx, user, view, options) => {
    const request = tx.request();
    const where = scopePredicate(request, sql, user, view, security, strictScope, options);
    return { request, where };
  };
  async function status({ actorId, mode: rawMode }) {
    const view = mode(rawMode);
    if (!isEnabled()) return { enabled: false, ...availability() };
    return transaction(async tx => { await actor(tx, actorId, view); return { enabled: true, ...availability(isReviewEnabled()) }; });
  }
  async function list({ actorId, query = {} }) {
    requireEnabled();
    const f = filters(query);
    return transaction(async tx => {
      const user = await actor(tx, actorId, f.mode), asOf = new Date();
      const make = () => {
        const bound = scopedRequest(tx, user, f.mode);
        bound.request.input('status', sql.VarChar(30), f.status).input('search', sql.NVarChar(200), f.search)
          .input('sellerId', sql.VarChar(50), f.sellerId).input('asOf', sql.DateTime2(3), asOf);
        bound.where += ` AND (@status IS NULL OR i.Status=@status) AND (@search IS NULL OR CHARINDEX(@search,i.Title)>0 OR CHARINDEX(@search,i.InstanceCode)>0)`;
        bound.where += ` AND (@sellerId IS NULL OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands selected WHERE selected.TaskInstanceId=i.Id AND selected.SellerId=@sellerId))`;
        if (f.mode === 'reviews' && !f.status) bound.where += ` AND i.Status IN ('SUBMITTED','UNDER_REVIEW')`;
        return bound;
      };
      const summaryRequest = make();
      const counts = STATES.map(state => `COALESCE(SUM(CONVERT(bigint,CASE WHEN i.Status='${state}' THEN 1 ELSE 0 END)),0) [${state}]`).join(',');
      const raw = (await summaryRequest.request.query(`SELECT COUNT_BIG(*) total,${counts},
        COALESCE(SUM(CONVERT(bigint,CASE WHEN i.DueDate<@asOf AND i.Status NOT IN ('APPROVED','CANCELLED') THEN 1 ELSE 0 END)),0) overdue
        FROM dbo.PemsTaskInstances i WHERE ${summaryRequest.where};`)).recordset[0];
      const names = { DRAFT: 'draft', ASSIGNED: 'assigned', ACCEPTED: 'accepted', IN_PROGRESS: 'inProgress', SUBMITTED: 'submitted',
        UNDER_REVIEW: 'underReview', APPROVED: 'approved', REWORK: 'rework', REJECTED: 'rejected', CANCELLED: 'cancelled' };
      const summary = { total: Number(raw.total), ...Object.fromEntries(STATES.map(state => [names[state], Number(raw[state])])), overdue: Number(raw.overdue) };
      const pageRequest = make();
      const tasks = (await pageRequest.request.input('skip', sql.Int, (f.page - 1) * f.limit).input('take', sql.Int, f.limit)
        .query(`SELECT ${TASK_COLUMNS} FROM dbo.PemsTaskInstances i ${TASK_JOINS} WHERE ${pageRequest.where}
          ORDER BY CASE WHEN i.DueDate IS NULL THEN 1 ELSE 0 END,i.DueDate,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return { tasks: tasks.map(row => ({ ...row, reviewReadiness: readiness(row) })), pagination: { page: f.page, limit: f.limit, total: summary.total }, summary, asOf, ...availability(isReviewEnabled()) };
    });
  }
  function readiness(task) {
    if (!task.submissionId) return 'NOT_SUBMITTED';
    if (!isReviewEnabled()) return 'DECISIONS_DISABLED';
    return ['SUBMITTED', 'UNDER_REVIEW'].includes(task.status) ? 'READY_FOR_REVIEW' : 'DECIDED';
  }
  const reviewTask = row => ({ Id: row.id, Status: row.status, AssignedTo: row.assignedTo, ReviewerId: row.reviewerId,
    ReplacementRevision: row.revision, ReplacementVersionId: row.versionId, ViewDefinitionSnapshot: row.snapshot });
  async function checkedTask(tx, user, view, taskId, forWrite = false) {
    const { request, where } = scopedRequest(tx, user, view);
    const row = (await request.input('taskId', sql.VarChar(50), taskId)
      .query(`SELECT ${TASK_COLUMNS},i.ViewDefinitionSnapshot snapshot FROM dbo.PemsTaskInstances i ${forWrite ? 'WITH(UPDLOCK,HOLDLOCK)' : ''} ${TASK_JOINS}
        WHERE i.Id=@taskId AND ${where}${forWrite ? ' AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE b.TaskInstanceId=i.Id AND ISNULL(s.IsActive,0)=0)' : ''};`)).recordset[0];
    // The same response covers missing IDs and foreign portfolios.
    if (!row) throw error('TASK_NOT_FOUND', 'Task not found or no longer accessible.', 404);
    return { ...row, reviewReadiness: readiness(row) };
  }
  async function latestSubmission(tx, task) {
    const row = (await tx.request().input('taskId', sql.VarChar(50), task.id).query(`SELECT TOP(1) Id id,VersionId versionId,
      Revision revision,SubmittedBy submittedBy,SubmittedAtUtc submittedAt,SnapshotHash snapshotHash,SnapshotJson snapshotJson
      FROM dbo.PemsReplacementSubmissions WHERE TaskInstanceId=@taskId ORDER BY Revision DESC,Id DESC;`)).recordset[0];
    return submission(row, task);
  }
  async function submissionEvidence(tx, taskId, sealed) {
    const files = sealedEvidence(sealed);
    if (!sealed?.snapshot.buyBox) return files;
    // A Buy Box action may explicitly cite an older task attachment. Only the
    // immutable action selected by this submission grants review access to it.
    const linked = (await tx.request().input('taskId', sql.VarChar(50), taskId).input('submissionId', sql.VarChar(50), sealed.id)
      .query(`SELECT DISTINCT e.Id id,e.ActivityId activityId,b.ContentHash hash FROM dbo.PemsBbxSubmissionItems si
        JOIN dbo.PemsBbxItemActions a ON a.Id=si.ActionId AND a.TaskInstanceId=si.TaskInstanceId AND a.ItemId=si.ItemId
        JOIN dbo.PemsEvidence e ON e.Id=a.EvidenceId AND e.TaskInstanceId=si.TaskInstanceId
        JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id
        WHERE si.SubmissionId=@submissionId AND si.TaskInstanceId=@taskId;`)).recordset;
    const byId = new Map(files.map(file => [file.id, file]));
    for (const file of linked) {
      const previous = byId.get(file.id);
      if (previous && (previous.hash !== file.hash || previous.activityId !== file.activityId)) throw invalidState();
      byId.set(file.id, file);
    }
    return [...byId.values()];
  }
  function evidenceRequest(tx, view, taskId, files) {
    return tx.request().input('taskId', sql.VarChar(50), taskId).input('onlySealed', sql.Bit, view === 'reviews')
      .input('sealedEvidence', sql.NVarChar(sql.MAX), JSON.stringify(files));
  }
  const evidenceWhere = `e.TaskInstanceId=@taskId AND (@onlySealed=0 OR EXISTS(
    SELECT 1 FROM OPENJSON(@sealedEvidence) WITH(id varchar(50),activityId varchar(50),hash char(64)) j
    WHERE j.id=e.Id AND j.activityId=e.ActivityId AND j.hash=b.ContentHash))`;
  async function detail({ actorId, taskId, mode: rawMode }) {
    requireEnabled();identifier(taskId);const view = mode(rawMode);
    return transaction(async tx => {
      const user = await actor(tx, actorId, view), row = await checkedTask(tx, user, view, taskId);
      const sealed = await latestSubmission(tx, row), rows = await execution.loadRows(tx, sql, taskId);
      const files = await submissionEvidence(tx, taskId, sealed);
      const plan = view === 'reviews' ? submittedPlan(row.snapshot, rows, sealed) : projectExecution(row.snapshot, rows);
      const portfolios = (await tx.request().input('taskId', sql.VarChar(50), taskId).query(`SELECT b.SellerId sellerId,
        b.SellerName name,b.MarketplaceSnapshot marketplace,s.IsActive isActive FROM dbo.PemsTaskBrands b
        JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE b.TaskInstanceId=@taskId ORDER BY b.SortOrder,b.SellerId;`)).recordset;
      const evidence = (await evidenceRequest(tx, view, taskId, files).query(`SELECT e.Id id,e.ActivityId activityId,
        e.FileName name,e.FileSize size,e.MimeType mime,CASE WHEN e.ReplacementEvidenceEpoch=a.ReplacementEvidenceEpoch THEN 1 ELSE 0 END currentEpoch
        FROM dbo.PemsEvidence e JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id
        JOIN dbo.PemsActivities a ON a.Id=e.ActivityId AND a.TaskInstanceId=e.TaskInstanceId WHERE ${evidenceWhere} ORDER BY e.Id;`)).recordset;
      const { snapshot, ...task } = row;
      return { task, plan, portfolios, submission: sealed, evidence,
        review: await review.projection(tx, sql, reviewTask(row), sealed?.id, isReviewEnabled(), view === 'reviews'), ...availability(isReviewEnabled()) };
    });
  }
  async function downloadEvidence({ actorId, taskId, evidenceId, mode: rawMode }) {
    requireEnabled();identifier(taskId);identifier(evidenceId);const view = mode(rawMode);
    return transaction(async tx => {
      const user = await actor(tx, actorId, view), task = await checkedTask(tx, user, view, taskId);
      const sealed = await latestSubmission(tx, task);
      const files = await submissionEvidence(tx, taskId, sealed);
      const row = (await evidenceRequest(tx, view, taskId, files).input('evidenceId', sql.VarChar(50), evidenceId)
        .query(`SELECT e.FileName name,b.Content bytes,b.ContentHash hash FROM dbo.PemsEvidence e
          JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE ${evidenceWhere} AND e.Id=@evidenceId;`)).recordset[0];
      if (!row) throw error('TASK_EVIDENCE_NOT_FOUND', 'Evidence not found in this task submission.', 404);
      if (hash(row.bytes) !== row.hash) throw invalidState();
      return { name: row.name, bytes: row.bytes };
    });
  }
  async function submissionItems({ actorId, taskId, query = {} }) {
    requireEnabled();identifier(taskId);const f = itemFilters(query);
    return transaction(async tx => {
      const user = await actor(tx, actorId, f.mode), task = await checkedTask(tx, user, f.mode, taskId);
      const sealed = await latestSubmission(tx, task);
      const applicable = task.viewKey === 'BUY_BOX_V1';
      const base = { applicable, submissionId: sealed?.id || null, asOf: sealed?.snapshot.buyBox?.asOf || null,
        reviewSummary: await review.itemSummary(tx, sql, taskId, sealed?.id), ...availability(isReviewEnabled()) };
      if (!applicable || !sealed) return { ...base, items: [], pagination: { page: f.page, limit: f.limit, total: 0 } };
      if (!sealed.snapshot.buyBox) throw invalidState();
      const make = () => tx.request().input('taskId', sql.VarChar(50), taskId).input('submissionId', sql.VarChar(50), sealed.id);
      const total = Number((await make().query(`SELECT COUNT_BIG(*) total FROM dbo.PemsBbxSubmissionItems
        WHERE SubmissionId=@submissionId AND TaskInstanceId=@taskId;`)).recordset[0].total);
      const items = (await make().input('skip', sql.Int, (f.page - 1) * f.limit).input('take', sql.Int, f.limit).query(`
        SELECT c.Id id,c.SellerId sellerId,p.SellerName sellerName,c.CatalogId catalogId,c.AsinCode asinCode,c.Brand brand,c.Marketplace marketplace,
          si.Outcome outcome,si.ActionId actionId,si.ObservationId observationId,o.ObservedAtUtc observedAt,o.ReceivedAtUtc receivedAt,
          o.WinnerMerchantId winnerMerchantId,o.WinnerName winnerName,a.Reason reason,a.Disposition disposition,a.Note note,
          a.EvidenceId evidenceId,a.ActorId actionActorId,a.CreatedAtUtc actionAt,
          rd.Id reviewId,rd.Decision reviewDecision,rd.Feedback reviewFeedback,rd.ReplacementTaskRevision reviewRevision
        FROM dbo.PemsBbxSubmissionItems si
        JOIN dbo.PemsTaskCatalogItems c ON c.Id=si.ItemId AND c.TaskInstanceId=si.TaskInstanceId
        JOIN dbo.PemsTaskBrands p ON p.TaskInstanceId=si.TaskInstanceId AND p.SellerId=c.SellerId AND p.MarketplaceSnapshot=c.Marketplace
        LEFT JOIN dbo.PemsBbxItemActions a ON a.Id=si.ActionId AND a.TaskInstanceId=si.TaskInstanceId AND a.ItemId=si.ItemId
        LEFT JOIN dbo.PemsBbxObservations o ON o.Id=si.ObservationId AND o.SellerId=c.SellerId AND o.CatalogId=c.CatalogId AND o.Marketplace=c.Marketplace AND o.AsinCode=c.AsinCode
        OUTER APPLY(SELECT TOP(1) r.Id,r.Decision,r.Feedback,r.ReplacementTaskRevision FROM dbo.PemsTaskReviews r
          WHERE r.TaskInstanceId=si.TaskInstanceId AND r.ReplacementSubmissionId=si.SubmissionId AND r.ReplacementItemId=si.ItemId
          ORDER BY r.ReplacementTaskRevision DESC,r.Id DESC) rd
        WHERE si.SubmissionId=@submissionId AND si.TaskInstanceId=@taskId
        ORDER BY c.SellerId,c.AsinCode,c.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return { ...base, items, pagination: { page: f.page, limit: f.limit, total } };
    });
  }
  async function reviewDecision({ actorId, taskId, command }) {
    requireEnabled();identifier(taskId);
    if (!isReviewEnabled()) throw error('TASK_REVIEW_DISABLED', 'Review decisions are not enabled.');
    const input = review.commandInput(command);
    return transaction(async tx => {
      await taskRuntimeControl.assertAllowed('write', { transaction: tx });
      const user = await actor(tx, actorId, 'reviews'), task = await checkedTask(tx, user, 'reviews', taskId, true);
      const sealed = await latestSubmission(tx, task);
      return review.execute(tx, sql, generateId, reviewTask(task), user.Id, input, sealed);
    });
  }
  async function reviewHistory({ actorId, taskId, mode: rawMode, query = {} }) {
    requireEnabled();identifier(taskId);const view = mode(rawMode);review.historyFilters(query);
    return transaction(async tx => {
      const user = await actor(tx, actorId, view);await checkedTask(tx, user, view, taskId);
      return review.history(tx, sql, taskId, query);
    });
  }
  async function events({ actorId, mode: rawMode, cursor, limit }) {
    requireEnabled();const view = mode(rawMode);outbox.input(cursor, limit);
    return transaction(async tx => {
      const user = await actor(tx, actorId, view);
      return outbox.read(tx, sql, user.Id, { cursor, limit }, () => scopedRequest(tx, user, view, { events: true }));
    });
  }
  return { status, list, detail, downloadEvidence, submissionItems, reviewDecision, reviewHistory, events };
}

let live;
function service() {
  if (!live) live = makeOversight({ ...require('../../database/db'),
    resolveAccessProfile: require('../accessProfileService').resolveAccessProfile,
    security: require('../sellerSecurity'), strictScope: require('../adsCanonicalScope').strictScope });
  return live;
}
module.exports = { filters, itemFilters, assertMode, scopePredicate, submission, sealedEvidence, submittedPlan, makeOversight,
  status: args => service().status(args), list: args => service().list(args), detail: args => service().detail(args),
  downloadEvidence: args => service().downloadEvidence(args), submissionItems: args => service().submissionItems(args),
  reviewDecision: args => service().reviewDecision(args), reviewHistory: args => service().reviewHistory(args), events: args => service().events(args) };
