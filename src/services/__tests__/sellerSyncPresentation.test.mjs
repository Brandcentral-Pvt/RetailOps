import test from 'node:test';
import assert from 'node:assert/strict';
import { canRetrySellerSync, globalSyncOutcome, isActiveSellerSync, readSellerSyncAcceptance, readSellerSyncStatus, sellerSyncPresentation } from '../../components/sellers/sellerSyncPresentation.mjs';

const sellerId = 'seller-one';
const runId = 'run-one';
const status = (changes = {}) => ({ sellerId, liveSync: { runId, status: 'RUNNING', terminal: false, progress: { processed: 1, total: 5 }, ...changes } });
const completed = (changes = {}) => status({ status: 'COMPLETED', terminal: true, progress: { processed: 5, total: 5 }, lastResult: { totalAsins: 5, success: 5, skipped: 0, failed: 0, pending: 0 }, ...changes });

test('acceptance requires the exact seller, a durable run ID and an explicit active state', () => {
  const response = { success: true, accepted: true, sellerId, runId, status: 'QUEUED', reused: true };
  assert.deepEqual(readSellerSyncAcceptance(response, sellerId), { runId, status: 'QUEUED', terminal: false, reused: true });
  for (const invalid of [{ ...response, runId: null }, { ...response, sellerId: 'other' }, { ...response, accepted: false }, { ...response, status: 'IN_PROGRESS' }, { success: true }]) {
    assert.throws(() => readSellerSyncAcceptance(invalid, sellerId), /could not be verified/);
  }
});

test('idle only means no recorded run when discovering latest, never completion of an accepted run', () => {
  const idle = { sellerId, liveSync: { runId: null, status: 'IDLE', terminal: false } };
  assert.equal(readSellerSyncStatus(idle, sellerId), null);
  assert.throws(() => readSellerSyncStatus(idle, sellerId, runId), /could not verify/);
  for (const invalid of [{}, { sellerId }, { sellerId, liveSync: {} }, status({ runId: 'older-run' }), status({ status: 'UNKNOWN' }), { ...status(), sellerId: 'other-seller' }]) {
    assert.throws(() => readSellerSyncStatus(invalid, sellerId, runId), /could not verify/);
  }
});

test('completion requires consistent finished counts with no skipped or unfinished rows', () => {
  const result = readSellerSyncStatus(completed(), sellerId, runId);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(sellerSyncPresentation(result).summary, '5/5 updated');
  for (const changes of [
    { terminal: false }, { lastResult: null }, { progress: null }, { progress: { processed: 4, total: 5 } },
    { lastResult: { totalAsins: 5, success: 4, skipped: 0, failed: 1, pending: 0 } },
    { lastResult: { totalAsins: 5, success: 4, skipped: 0, failed: 0, pending: 1 } },
    { lastResult: { totalAsins: 5, success: 4, skipped: 1, failed: 0, pending: 0 } },
    { lastResult: { totalAsins: 5, success: 0, skipped: 5, failed: 0, pending: 0 } },
    { lastResult: { totalAsins: 5, success: 5, skipped: 1, failed: 0, pending: 0 } },
  ]) assert.throws(() => readSellerSyncStatus(completed(changes), sellerId, runId), /could not verify/);
});

test('partial, deferred, failed and interrupted work remain distinct with truthful retry scopes', () => {
  for (const state of ['PARTIAL', 'DEFERRED', 'FAILED', 'CANCELLED', 'INTERRUPTED']) {
    const run = readSellerSyncStatus(status({ status: state, terminal: true, lastResult: { totalAsins: 5, success: 2, failed: 1, skipped: 0, pending: 2 } }), sellerId, runId);
    assert.equal(isActiveSellerSync(run), false);
    assert.equal(canRetrySellerSync(run), true);
    assert.equal(sellerSyncPresentation(run).summary, '2/5 updated · 1 failed · 2 pending');
    assert.notEqual(sellerSyncPresentation(run).color, 'green');
  }
  assert.equal(canRetrySellerSync(readSellerSyncStatus(completed(), sellerId, runId)), false);
  assert.equal(canRetrySellerSync({ runId, status: 'UNKNOWN', terminal: false }), false);
  assert.equal(canRetrySellerSync({ runId, status: 'SKIPPED', terminal: true }), false);
  assert.equal(canRetrySellerSync({ runId, status: 'PARTIAL', terminal: true, lastResult: { totalAsins: 5, success: 4, failed: 0, pending: 0, skipped: 1 } }), false);
});

test('unusable counts are omitted, and seller pause and access interruption explain the next action', () => {
  const invalidCounts = readSellerSyncStatus(status({ status: 'PARTIAL', terminal: true, progress: { processed: -1, total: 5 }, lastResult: { totalAsins: 5, success: '5' } }), sellerId, runId);
  assert.equal(sellerSyncPresentation(invalidCounts).summary, null);
  assert.equal(sellerSyncPresentation({ status: 'INTERRUPTED', reason: 'seller_sync_paused' }).explanation, 'Seller paused. Resume the seller before retrying.');
  assert.equal(sellerSyncPresentation({ status: 'INTERRUPTED', reason: 'seller_sync_access_changed' }).explanation, 'Execution stopped because seller access changed.');
  assert.equal(sellerSyncPresentation({ status: 'UNKNOWN' }).label, 'Status unavailable');
});

test('global completion needs the persisted exact run and complete successful counts', () => {
  const response = { runId, status: 'COMPLETED', isRunning: false, summary: { totalSellers: 3, success: 3, partial: 0, failed: 0, failedAsins: 0, aborted: false } };
  assert.equal(globalSyncOutcome(response, runId).type, 'success');
  for (const invalid of [{}, { isRunning: false, activeSyncs: 0 }, { ...response, runId: 'old-run' }, { ...response, summary: null }]) {
    assert.equal(globalSyncOutcome(invalid, runId).type, 'info');
  }
  const partial = { ...response, summary: { ...response.summary, success: 1, partial: 1, failed: 1 } };
  assert.equal(globalSyncOutcome(partial, runId).type, 'warning');
  assert.match(globalSyncOutcome(partial, runId).message, /1\/3 sellers completed, 1 partial, 1 failed/);
  assert.equal(globalSyncOutcome({ ...response, status: 'FAILED' }, runId).type, 'error');
  assert.equal(globalSyncOutcome({ ...response, status: 'TIMEOUT' }, runId).type, 'warning');
});
