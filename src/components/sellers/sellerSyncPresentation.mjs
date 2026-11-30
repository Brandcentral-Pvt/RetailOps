const ACTIVE = new Set(['QUEUED', 'RUNNING']);
const TERMINAL = new Set(['COMPLETED', 'PARTIAL', 'DEFERRED', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'SKIPPED']);
const RETRYABLE = new Set(['PARTIAL', 'DEFERRED', 'FAILED', 'CANCELLED', 'INTERRUPTED']);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,50}$/.test(value);

export const isAmazonSeller = seller => ['amazon', 'amazon.in', 'amazon india', 'amazon_in', 'amazon-in'].includes(String(seller.marketplace || '').trim().toLowerCase());
export const isActiveSellerSync = run => ACTIVE.has(run?.status);
export const isBusySellerSync = run => run?.status === 'STARTING' || isActiveSellerSync(run);
export const canRetrySellerSync = run => run?.terminal === true && RETRYABLE.has(run.status)
  && (!run.lastResult || run.lastResult.failed + run.lastResult.pending > 0);

export function readSellerSyncAcceptance(response, sellerId) {
  if (response?.success !== true || response.accepted !== true || String(response.sellerId) !== String(sellerId) || !identifier(response.runId) || !ACTIVE.has(response.status)) {
    throw new Error('The sync request could not be verified. Check its status before trying again.');
  }
  return { runId: response.runId, status: response.status, terminal: false, reused: response.reused === true };
}

export function readSellerSyncStatus(response, sellerId, expectedRunId = null) {
  const run = response?.liveSync;
  const invalid = () => { throw new Error('The server could not verify this sync run. Check status again.'); };
  if (String(response?.sellerId) !== String(sellerId) || !run || typeof run !== 'object') return invalid();
  if (!expectedRunId && run.status === 'IDLE' && run.runId === null && run.terminal === false) return null;
  if (!identifier(run.runId) || (expectedRunId && run.runId !== expectedRunId)) return invalid();
  if ((!ACTIVE.has(run.status) && !TERMINAL.has(run.status)) || run.terminal !== TERMINAL.has(run.status)) return invalid();

  let progress = null;
  if (run.progress && integer(run.progress.processed) && integer(run.progress.total) && run.progress.processed <= run.progress.total) {
    progress = { processed: run.progress.processed, total: run.progress.total };
  }
  const result = run.lastResult;
  const keys = ['totalAsins', 'success', 'failed', 'skipped', 'pending'];
  const lastResult = result && keys.every(key => integer(result[key]))
    && result.success + result.failed + result.skipped + result.pending === result.totalAsins
    ? Object.fromEntries(keys.map(key => [key, result[key]])) : null;
  // A success label requires a complete, internally consistent result for this
  // exact run. Missing data, idle workers and stale run IDs cannot prove success.
  if (run.status === 'COMPLETED' && (!lastResult || !progress || lastResult.success < 1
    || lastResult.failed !== 0 || lastResult.pending !== 0 || lastResult.skipped !== 0
    || progress.processed !== progress.total || progress.total !== lastResult.totalAsins)) return invalid();
  return {
    runId: run.runId, status: run.status, terminal: run.terminal, progress, lastResult,
    lastRun: run.lastRun || null,
    error: typeof run.error === 'string' ? run.error : null,
    reason: typeof run.reason === 'string' ? run.reason : null,
  };
}

export function sellerSyncPresentation(run) {
  if (!run) return null;
  const labels = {
    STARTING: 'Requesting sync', QUEUED: 'Queued', RUNNING: 'Running', COMPLETED: 'Completed',
    PARTIAL: 'Partially completed', DEFERRED: 'Deferred', FAILED: 'Failed',
    CANCELLED: 'Cancelled', INTERRUPTED: 'Interrupted', SKIPPED: 'Skipped', UNKNOWN: 'Status unavailable',
  };
  const color = run.status === 'COMPLETED' ? 'green'
    : ['STARTING', 'QUEUED', 'RUNNING'].includes(run.status) ? 'blue'
      : run.status === 'FAILED' ? 'red' : 'orange';
  const result = run.lastResult;
  const summary = result
    ? [`${result.success.toLocaleString('en-IN')}/${result.totalAsins.toLocaleString('en-IN')} updated`,
      ...(result.failed ? [`${result.failed.toLocaleString('en-IN')} failed`] : []),
      ...(result.pending ? [`${result.pending.toLocaleString('en-IN')} pending`] : []),
      ...(result.skipped ? [`${result.skipped.toLocaleString('en-IN')} skipped`] : [])].join(' · ')
    : run.progress ? `${run.progress.processed.toLocaleString('en-IN')}/${run.progress.total.toLocaleString('en-IN')} processed` : null;
  const explanation = run.reason === 'seller_sync_paused' ? 'Seller paused. Resume the seller before retrying.'
    : run.reason === 'seller_sync_access_changed' ? 'Execution stopped because seller access changed.'
      : run.status === 'DEFERRED' ? (run.error || 'The provider deferred this work. Check provider availability before retrying.')
        : run.status === 'SKIPPED' ? (run.error || 'No eligible records were updated.')
          : run.error || null;
  return { label: labels[run.status] || labels.UNKNOWN, color, summary, explanation };
}

export function globalSyncOutcome(response, expectedRunId) {
  const unavailable = { status: 'UNKNOWN', type: 'info', message: 'Global sync stopped; check recorded results.' };
  if (!identifier(expectedRunId) || response?.runId !== expectedRunId || response.isRunning !== false) return unavailable;
  const summary = response.summary;
  const valid = summary && ['totalSellers', 'success', 'partial', 'failed', 'failedAsins'].every(key => integer(summary[key]))
    && typeof summary.aborted === 'boolean'
    && summary.success + summary.partial + summary.failed <= summary.totalSellers;
  const remaining = valid ? summary.totalSellers - summary.success - summary.partial - summary.failed : 0;
  const counts = valid ? [
    `${summary.success}/${summary.totalSellers} sellers completed`,
    ...(summary.partial ? [`${summary.partial} partial`] : []),
    ...(summary.failed ? [`${summary.failed} failed`] : []),
    ...(remaining ? [`${remaining} not completed`] : []),
  ].join(', ') : null;
  if (response.status === 'COMPLETED' && valid && summary.totalSellers > 0 && summary.success === summary.totalSellers
    && summary.partial === 0 && summary.failed === 0 && summary.failedAsins === 0 && summary.aborted === false) {
    return { status: 'COMPLETED', type: 'success', message: `Global sync completed: ${counts}.` };
  }
  if (response.status === 'FAILED') return { status: 'FAILED', type: 'error', message: `Global sync failed${counts ? `: ${counts}.` : '. Check recorded results.'}` };
  if (['ABORTED', 'CANCELLED', 'TIMEOUT', 'INTERRUPTED'].includes(response.status) || summary?.aborted === true) {
    return { status: response.status, type: 'warning', message: `Global sync ${response.status === 'TIMEOUT' ? 'timed out' : 'stopped'}${counts ? `: ${counts}.` : '; check recorded results.'}` };
  }
  if (response.status === 'COMPLETED' && valid && summary.totalSellers === 0) {
    return { status: 'SKIPPED', type: 'info', message: 'Global sync finished without eligible sellers.' };
  }
  if (['COMPLETED', 'PARTIAL'].includes(response.status) && valid) {
    return { status: 'PARTIAL', type: 'warning', message: `Global sync finished with unfinished work: ${counts}. Check recorded results.` };
  }
  return unavailable;
}
