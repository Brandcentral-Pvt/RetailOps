import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { EVENT_BUS } from '../../../store/eventBus';
import tasksApi from '../services/retainedTasksApi';

// The feed contains identifiers and revisions only. Every poll rechecks current
// authorization, and canonical reads remain the authority for displayed data.
// The cursor is deliberately local to this mounted, authenticated workspace.
export default function useTaskReviewSync({ enabled, mode = 'employee', taskId,
  onInvalidate, onAccessLost, onError, pollMs = 5000, reconcileMs = 30000 }) {
  const { user } = useAuth();
  const identity = user?.Id || user?.id || user?._id;
  const callbacks = useRef({ onInvalidate, onAccessLost, onError, taskId });
  useLayoutEffect(()=>{callbacks.current={onInvalidate,onAccessLost,onError,taskId};},[onInvalidate,onAccessLost,onError,taskId]);
  const trigger = useRef(() => {});
  const [error, setError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);

  useEffect(() => {
    setError(''); setLastSyncedAt(null);
    if (!enabled || !identity) return undefined;
    let active = true, stopped = false, running = false, timer;
    let cursor, lastReconcile = Date.now(), queuedReconcile = false;
    const controller = new AbortController();
    const schedule = delay => {
      clearTimeout(timer);
      if (active && !stopped) timer = setTimeout(() => run('poll'), delay);
    };
    async function run(reason, forceReconcile = false) {
      if (!active || stopped) return;
      if (running) { queuedReconcile ||= forceReconcile; return; }
      if (reason === 'poll' && document.visibilityState === 'hidden') { schedule(pollMs); return; }
      clearTimeout(timer); running = true;
      let more = false;
      try {
        const events = [];
        let reconcile = forceReconcile || Date.now() - lastReconcile >= reconcileMs;
        // Drain a bounded number of pages, then yield before continuing. A busy
        // portfolio must not monopolize the browser or skip a feed page.
        for (let page = 0; page < 4; page += 1) {
          const options = { ...(cursor ? { cursor } : {}), limit: 100 };
          const response = mode === 'employee'
            ? await tasksApi.employeeWorkspaceEvents(options, { signal: controller.signal })
            : await tasksApi.oversightEvents(mode, options, { signal: controller.signal });
          if (!active || stopped) return;
          const feed = response?.data;
          if (!feed || !Array.isArray(feed.events) || typeof feed.cursor !== 'string') throw new Error('Task updates could not be verified.');
          events.push(...feed.events);
          cursor = feed.cursor;
          reconcile ||= feed.reconcile === true;
          more = feed.hasMore === true;
          if (!more) break;
        }
        if (events.length || reconcile) {
          await callbacks.current.onInvalidate?.({ events, reconcile, reason, taskId: callbacks.current.taskId });
          if (!active || stopped) return;
        }
        if (reconcile) lastReconcile = Date.now();
        setError(''); setLastSyncedAt(new Date());
      } catch (failure) {
        if (!active || controller.signal.aborted) return;
        if ([401, 403, 404].includes(failure.status)) {
          stopped = true;
          callbacks.current.onAccessLost?.(failure);
        } else {
          const message = 'Automatic updates are temporarily unavailable. Refresh to check the latest task state.';
          setError(message); callbacks.current.onError?.(failure);
          // A feed outage must not prevent canonical reconciliation after a
          // reconnect or at the normal fallback interval.
          if (forceReconcile || Date.now() - lastReconcile >= reconcileMs) {
            lastReconcile = Date.now();
            try {
              await callbacks.current.onInvalidate?.({ events: [], reconcile: true, reason, taskId: callbacks.current.taskId });
            } catch (reconciliationFailure) {
              if (active && !controller.signal.aborted && [401, 403, 404].includes(reconciliationFailure.status)) {
                stopped = true; callbacks.current.onAccessLost?.(reconciliationFailure);
              }
            }
          }
        }
      } finally {
        running = false;
        if (active && !stopped) {
          if (queuedReconcile) { queuedReconcile = false; timer = setTimeout(() => run('reconcile', true), 0); }
          else schedule(more ? 100 : pollMs);
        }
      }
    }
    const reconcile = () => run('reconnect', true);
    const visible = () => { if (document.visibilityState === 'visible') run('visible', true); };
    trigger.current = () => run('manual', true);
    window.addEventListener('online', reconcile);
    window.addEventListener('focus', reconcile);
    document.addEventListener('visibilitychange', visible);
    EVENT_BUS.on('realtime:connected', reconcile);
    schedule(0);
    return () => {
      active = false; controller.abort(); clearTimeout(timer); trigger.current = () => {};
      window.removeEventListener('online', reconcile);
      window.removeEventListener('focus', reconcile);
      document.removeEventListener('visibilitychange', visible);
      EVENT_BUS.off('realtime:connected', reconcile);
    };
  }, [enabled, identity, mode, pollMs, reconcileMs]);

  return { error, lastSyncedAt, syncNow: () => trigger.current() };
}
