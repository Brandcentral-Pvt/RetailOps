'use strict';

const { createHash } = require('node:crypto');
const execution = require('./replacementExecutionPersistence');
const outbox = require('./replacementOutbox');
const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const invalid = message => error('TASK_REVIEW_INPUT_INVALID', message, 400);
const conflict = message => error('TASK_REVIEW_REVISION_CONFLICT', message);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,50}$/.test(value) && !/^(all|none)$/i.test(value);
const pending = status => ['SUBMITTED', 'UNDER_REVIEW'].includes(status);
const finalDecisions = ['APPROVE', 'REWORK', 'REJECT'];
function commandInput(raw) {
  const keys = ['requestId', 'expectedRevision', 'submissionId', 'submissionRevision', 'decision', 'itemId', 'feedback'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !keys.includes(key))) throw invalid('Unsupported review properties.');
  if (!validId(raw.requestId) || !validId(raw.submissionId) || !Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision < 0 || raw.expectedRevision > 2147483646 ||
      !Number.isSafeInteger(raw.submissionRevision) || raw.submissionRevision < 1 || raw.submissionRevision > raw.expectedRevision) throw invalid('Request, task revision and exact submitted revision are required.');
  const item = ['ACCEPT_ITEM', 'RETURN_ITEM'].includes(raw.decision);
  if (!item && !['BEGIN_REVIEW', ...finalDecisions].includes(raw.decision)) throw invalid('Unsupported review decision.');
  if (item ? !validId(raw.itemId) : raw.itemId !== undefined) throw invalid('Select one submitted exception item for an item decision.');
  if (raw.feedback !== undefined && (typeof raw.feedback !== 'string' || raw.feedback.length > 2000)) throw invalid('Feedback must contain at most 2000 characters.');
  if (['REWORK', 'REJECT', 'RETURN_ITEM'].includes(raw.decision) && !raw.feedback?.trim()) throw invalid('Explain the correction required before returning work.');
  const normalized = { ...raw, feedback: raw.feedback?.trim() || '' };
  const encoded = JSON.stringify(Object.fromEntries(Object.keys(normalized).sort().map(key => [key, normalized[key]])));
  return { raw: normalized, commandHash: createHash('sha256').update(encoded).digest('hex') };
}
function historyFilters(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => !['page', 'limit'].includes(key))) throw invalid('Unsupported review history filter.');
  const read = (value, fallback, max) => {
    if (value === undefined) return fallback;
    if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value)) || !Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > max) throw invalid('Invalid review history page.');
    return Number(value);
  };
  return { page: read(query.page, 1, 100000), limit: read(query.limit, 50, 100) };
}
const columns = `r.Id id,r.ReplacementSubmissionId submissionId,r.ReplacementSubmissionRevision submissionRevision,
  r.ReplacementTaskRevision taskRevision,r.ReplacementItemId itemId,r.Decision decision,r.Feedback feedback,
  r.ReviewerId reviewerId,r.ReplacementCreatedAtUtc createdAt`;
async function history(tx, sql, taskId, query = {}) {
  const f = historyFilters(query), make = () => tx.request().input('task', sql.VarChar(50), taskId);
  const total = Number((await make().query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskReviews WHERE TaskInstanceId=@task AND ReplacementSubmissionId IS NOT NULL;')).recordset[0].total);
  const entries = (await make().input('skip', sql.Int, (f.page - 1) * f.limit).input('take', sql.Int, f.limit)
    .query(`SELECT ${columns} FROM dbo.PemsTaskReviews r WHERE r.TaskInstanceId=@task AND r.ReplacementSubmissionId IS NOT NULL
      ORDER BY r.ReplacementTaskRevision DESC,r.Id DESC OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
  const latestDecision = (await make().query(`SELECT TOP(1) ${columns} FROM dbo.PemsTaskReviews r
    WHERE r.TaskInstanceId=@task AND r.ReplacementSubmissionId IS NOT NULL AND r.ReplacementItemId IS NULL
    ORDER BY r.ReplacementTaskRevision DESC,r.Id DESC;`)).recordset[0] || null;
  return { history: entries, historyPagination: { ...f, total }, latestDecision };
}
async function itemSummary(tx, sql, taskId, submissionId) {
  if (!submissionId) return { total: 0, accepted: 0, returned: 0, pending: 0 };
  const row = (await tx.request().input('task', sql.VarChar(50), taskId).input('submission', sql.VarChar(50), submissionId)
    .query(`SELECT COUNT_BIG(*) total,
      COALESCE(SUM(CASE WHEN latest.Decision='ACCEPT_ITEM' THEN 1 ELSE 0 END),0) accepted,
      COALESCE(SUM(CASE WHEN latest.Decision='RETURN_ITEM' THEN 1 ELSE 0 END),0) returned,
      COALESCE(SUM(CASE WHEN latest.Id IS NULL THEN 1 ELSE 0 END),0) pending
      FROM dbo.PemsBbxSubmissionItems si
      OUTER APPLY(SELECT TOP(1) r.Id,r.Decision FROM dbo.PemsTaskReviews r
        WHERE r.TaskInstanceId=si.TaskInstanceId AND r.ReplacementSubmissionId=si.SubmissionId AND r.ReplacementItemId=si.ItemId
        ORDER BY r.ReplacementTaskRevision DESC,r.Id DESC) latest
      WHERE si.TaskInstanceId=@task AND si.SubmissionId=@submission AND si.Outcome NOT IN('WON','EXCLUDED');`)).recordset[0];
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}
async function projection(tx, sql, task, submissionId, enabled, mayDecide) {
  const summary = await itemSummary(tx, sql, task.Id, submissionId);
  const canDecide = !!enabled && !!mayDecide && pending(task.Status), blockingItemCount = summary.pending + summary.returned;
  return { enabled: !!enabled, canDecide, canApprove: canDecide && blockingItemCount === 0, blockingItemCount,
    itemSummary: summary, ...await history(tx, sql, task.Id), canStartRework: ['REWORK', 'REJECTED'].includes(task.Status) };
}
async function execute(tx, sql, generateId, task, actorId, input, submission) {
  const replay = await execution.receipt(tx, sql, task.Id, actorId, input);
  if (replay) return replay;
  const raw = input.raw;
  if (raw.expectedRevision !== task.ReplacementRevision || !submission || raw.submissionId !== submission.id || raw.submissionRevision !== submission.revision) {
    throw conflict('The task or submitted revision changed. Refresh before deciding.');
  }
  if (!pending(task.Status)) throw error('TASK_REVIEW_STATE_INVALID', 'This submission already has a final decision.');
  if (raw.decision === 'BEGIN_REVIEW' && task.Status !== 'SUBMITTED') throw error('TASK_REVIEW_STATE_INVALID', 'This submission is already under review.');
  if (raw.itemId) {
    const item = (await tx.request().input('task', sql.VarChar(50), task.Id).input('submission', sql.VarChar(50), submission.id)
      .input('item', sql.VarChar(50), raw.itemId).query(`SELECT Outcome outcome FROM dbo.PemsBbxSubmissionItems
        WHERE TaskInstanceId=@task AND SubmissionId=@submission AND ItemId=@item;`)).recordset[0];
    if (!item) throw error('TASK_REVIEW_ITEM_NOT_FOUND', 'Submitted exception item not found.', 404);
    if (['WON', 'EXCLUDED'].includes(item.outcome)) throw invalid('This submitted item is not a review exception.');
  }
  if (raw.decision === 'APPROVE') {
    const summary = await itemSummary(tx, sql, task.Id, submission.id);
    if (summary.pending || summary.returned) throw error('TASK_REVIEW_ITEMS_PENDING', 'Accept the employee work on each submitted exception before approving this submission.');
  }
  await execution.grantWrite(tx, sql, task.Id);
  let reviewId = null;
  if (raw.decision !== 'BEGIN_REVIEW') {
    reviewId = generateId();
    await tx.request().input('id', sql.VarChar(50), reviewId).input('task', sql.VarChar(50), task.Id)
      .input('actor', sql.VarChar(50), actorId).input('decision', sql.NVarChar(20), raw.decision).input('feedback', sql.NVarChar(2000), raw.feedback)
      .input('submission', sql.VarChar(50), submission.id).input('submissionRevision', sql.Int, submission.revision)
      .input('revision', sql.Int, task.ReplacementRevision + 1).input('item', sql.VarChar(50), raw.itemId || null).input('request', sql.VarChar(50), raw.requestId)
      .query(`INSERT dbo.PemsTaskReviews(Id,TaskInstanceId,ReviewerId,Decision,Feedback,ReplacementSubmissionId,ReplacementSubmissionRevision,
        ReplacementTaskRevision,ReplacementItemId,ReplacementRequestId,ReplacementCreatedAtUtc)
        VALUES(@id,@task,@actor,@decision,@feedback,@submission,@submissionRevision,@revision,@item,@request,SYSUTCDATETIME());`);
  }
  const status = { APPROVE: 'APPROVED', REWORK: 'REWORK', REJECT: 'REJECTED' }[raw.decision] || 'UNDER_REVIEW';
  const result = await tx.request().input('task', sql.VarChar(50), task.Id).input('expected', sql.Int, task.ReplacementRevision)
    .input('status', sql.VarChar(30), status).input('return', sql.Bit, ['REWORK', 'REJECTED'].includes(status))
    .query(`DECLARE @changed TABLE(Id varchar(50)); UPDATE dbo.PemsTaskInstances SET Status=@status,ReplacementRevision=ReplacementRevision+1,
      ReviewStatus=@status,ReviewedAt=dbo.GetEnvDate(),UpdatedAt=dbo.GetEnvDate(),
      ReplacementReworkAfterRevision=CASE WHEN @return=1 THEN ReplacementRevision+1 ELSE ReplacementReworkAfterRevision END,
      ReworkCount=ISNULL(ReworkCount,0)+CASE WHEN @return=1 THEN 1 ELSE 0 END,
      CompletedAt=CASE WHEN @status='APPROVED' AND JSON_VALUE(ViewDefinitionSnapshot,'$.viewKey')<>'BUY_BOX_V1' THEN dbo.GetEnvDate() ELSE NULL END
      OUTPUT inserted.Id INTO @changed WHERE Id=@task AND ReplacementRevision=@expected AND Status IN('SUBMITTED','UNDER_REVIEW');
      SELECT Id FROM @changed;`);
  if (result.recordset.length !== 1) throw conflict('Task changed before the review committed.');
  const receipt = { taskId: task.Id, status, revision: task.ReplacementRevision + 1, submissionId: submission.id,
    submissionRevision: submission.revision, decision: raw.decision, ...(reviewId ? { reviewId } : {}) };
  await execution.audit(tx, sql, generateId, task.Id, actorId, 'REPLACEMENT_REVIEW',
    { requestId: raw.requestId, submissionId: submission.id, submissionRevision: submission.revision, decision: raw.decision, itemId: raw.itemId, reviewId, revision: receipt.revision }, task.Status, status);
  await execution.putReceipt(tx, sql, task.Id, actorId, input, receipt);
  await outbox.append(tx, sql, task, receipt.revision, 'REVIEW_' + raw.decision);
  await execution.revokeWrite(tx, sql, task.Id);
  return receipt;
}
module.exports = { commandInput, historyFilters, history, itemSummary, projection, execute };
