import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { marketSyncApi } from '../../services/api';
import { canRetrySellerSync, isActiveSellerSync, isAmazonSeller, isBusySellerSync, readSellerSyncAcceptance, readSellerSyncStatus, sellerSyncPresentation } from './sellerSyncPresentation.mjs';

const POLL_INTERVAL = 8000;
const CONCURRENCY = 4;

export default function useSellerSyncRuns({ sellers, enabled, canStart, accessPending, onTerminal, onToast }) {
  const [runs, setRuns] = useState({});
  const runsRef = useRef({});
  const requests = useRef(new Map());
  const discovered = useRef(new Set());
  const mounted = useRef(true);
  const generation = useRef(0);
  const visibleKey = JSON.stringify(enabled ? sellers.filter(isAmazonSeller).map(seller => String(seller._id)).sort() : []);
  const visibleIds = useMemo(() => new Set(JSON.parse(visibleKey)), [visibleKey]);
  const context = useRef({ enabled, canStart, visibleIds, sellers, onTerminal, onToast, accessPending });
  useLayoutEffect(() => {
    context.current = { enabled, canStart, visibleIds, sellers, onTerminal, onToast, accessPending };
  }, [enabled, canStart, visibleIds, sellers, onTerminal, onToast, accessPending]);

  const allowed = useCallback(sellerId => mounted.current && context.current.enabled
    && !context.current.accessPending.current && context.current.visibleIds.has(String(sellerId)), []);
  const update = useCallback((sellerId, run) => {
    runsRef.current = { ...runsRef.current, [sellerId]: run };
    setRuns(runsRef.current);
  }, []);
  const invalidate = useCallback(() => {
    generation.current++;
    requests.current.forEach(request => request.controller.abort());
    requests.current.clear();
    discovered.current.clear();
    runsRef.current = {};
    if (mounted.current) setRuns({});
  }, []);

  const readStatus = useCallback(async (sellerId, { replace = false, runId } = {}) => {
    if (!allowed(sellerId)) return;
    const previousRequest = requests.current.get(sellerId);
    if (previousRequest && (!replace || previousRequest.kind === 'start')) return;
    previousRequest?.controller.abort();
    const expectedRunId = runId || runsRef.current[sellerId]?.runId || null;
    const request = { controller: new AbortController(), generation: generation.current, kind: 'status' };
    requests.current.set(sellerId, request);
    const current = () => allowed(sellerId) && !request.controller.signal.aborted
      && generation.current === request.generation && requests.current.get(sellerId) === request;
    try {
      const response = await marketSyncApi.getSellerSyncStatus(sellerId, { runId: expectedRunId, signal: request.controller.signal });
      if (!current()) return;
      const next = readSellerSyncStatus(response, sellerId, expectedRunId);
      const previous = runsRef.current[sellerId];
      update(sellerId, next);
      if (next?.terminal && previous?.runId === next.runId && !previous.terminal) {
        const presentation = sellerSyncPresentation(next);
        context.current.onToast(`Live sync ${presentation.label.toLowerCase()}${presentation.summary ? `: ${presentation.summary}` : '.'}`, next.status === 'COMPLETED' ? 'success' : 'warning');
        context.current.onTerminal();
      }
    } catch (error) {
      if (!current()) return;
      update(sellerId, {
        runId: expectedRunId, status: 'UNKNOWN', terminal: false,
        error: error.status === 403 ? 'Sync access changed. Revalidate seller access before retrying.'
          : error.status === 404 ? 'This run is unavailable. Check status again; its completion has not been confirmed.'
            : error.message || 'Sync status could not be retrieved. Check status again.',
      });
    } finally {
      if (requests.current.get(sellerId) === request) requests.current.delete(sellerId);
    }
  }, [allowed, update]);

  const start = useCallback(async sellerId => {
    const previous = runsRef.current[sellerId];
    if (!allowed(sellerId) || !context.current.canStart || isBusySellerSync(previous)
      || requests.current.get(sellerId)?.kind === 'start'
      || context.current.sellers.find(seller => String(seller._id) === String(sellerId))?.status !== 'Active') return;
    requests.current.get(sellerId)?.controller.abort();
    const request = { controller: new AbortController(), generation: generation.current, kind: 'start' };
    requests.current.set(sellerId, request);
    discovered.current.add(sellerId);
    update(sellerId, { status: 'STARTING', terminal: false });
    const current = () => allowed(sellerId) && !request.controller.signal.aborted
      && generation.current === request.generation && requests.current.get(sellerId) === request;
    let acceptedRunId = null;
    try {
      const response = await marketSyncApi.triggerLiveSync(sellerId, {
        signal: request.controller.signal, retryRunId: canRetrySellerSync(previous) ? previous.runId : undefined,
      });
      if (!current()) return;
      const accepted = readSellerSyncAcceptance(response, sellerId);
      acceptedRunId = accepted.runId;
      update(sellerId, accepted);
      context.current.onToast(accepted.reused ? 'Existing live sync found. Following its recorded progress.' : 'Live sync accepted. Following its recorded progress.', 'info');
    } catch (error) {
      if (!current()) return;
      update(sellerId, { runId: null, status: 'UNKNOWN', terminal: false, error: error.message || 'The sync request could not be verified. Check status.' });
      context.current.onToast(error.message || 'The sync request could not be verified. Check status.', 'error');
    } finally {
      if (requests.current.get(sellerId) === request) requests.current.delete(sellerId);
    }
    if (acceptedRunId && allowed(sellerId)) void readStatus(sellerId, { runId: acceptedRunId });
  }, [allowed, readStatus, update]);

  const checkStatus = useCallback(sellerId => readStatus(sellerId, { replace: true }), [readStatus]);
  const refreshActive = useCallback(async event => {
    const ids = [...context.current.visibleIds].filter(id => {
      const run = runsRef.current[id];
      return isActiveSellerSync(run) && (!event?.sellerId || String(event.sellerId) === id)
        && (!event?.runId || event.runId === run.runId);
    });
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, async () => {
      while (index < ids.length) await readStatus(ids[index++]);
    }));
  }, [readStatus]);

  useEffect(() => {
    mounted.current = true;
    const pending = requests.current;
    const seen = discovered.current;
    return () => { mounted.current = false; pending.forEach(request => request.controller.abort()); pending.clear(); seen.clear(); };
  }, []);

  useEffect(() => {
    let active = true;
    for (const [id, request] of requests.current) {
      if (!visibleIds.has(id)) { request.controller.abort(); requests.current.delete(id); }
    }
    const retained = Object.fromEntries(Object.entries(runsRef.current).filter(([id]) => visibleIds.has(id)));
    runsRef.current = retained;
    setRuns(retained);
    for (const id of discovered.current) if (!visibleIds.has(id)) discovered.current.delete(id);
    const ids = [...visibleIds].filter(id => !discovered.current.has(id));
    let index = 0;
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, async () => {
      while (active && index < ids.length) {
        const id = ids[index++];
        discovered.current.add(id);
        await readStatus(id);
      }
    }));
    return () => { active = false; };
  }, [visibleIds, readStatus]);

  useEffect(() => {
    if (!enabled) return;
    const interval = setInterval(() => { void refreshActive(); }, POLL_INTERVAL);
    return () => clearInterval(interval);
  }, [enabled, refreshActive]);

  const syncingIds = useMemo(() => new Set(Object.entries(runs).filter(([, run]) => isBusySellerSync(run)).map(([id]) => id)), [runs]);
  return { runs, syncingIds, start, checkStatus, refreshActive, invalidate };
}
