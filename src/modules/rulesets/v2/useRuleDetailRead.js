import { useCallback, useEffect, useState } from 'react';
import { revalidateWhenVisible } from './revalidateWhenVisible.mjs';

export function useRead(scope, request, onDenied) {
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState(null);
  const key = scope + ':' + attempt;
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    let controller;
    async function read() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const data = await request({ signal });
        if (!signal.aborted) setResponse({ key, data });
      } catch (error) {
        if (signal.aborted) return;
        if ([401, 403].includes(error.status || error.response?.status)) onDenied(error);
        else setResponse({ key, error: error.message || 'Unable to load this information.' });
      }
    }
    void read();
    const unsubscribe = revalidateWhenVisible(read);
    return () => { unsubscribe(); controller.abort(); };
  }, [key, request, onDenied]);
  return { ...(response?.key === key ? response : {}), reload };
}

export function useRuleOptionLabels(api, collection, ids, onDenied) {
  const key = JSON.stringify([...new Set(ids)].sort());
  const lookup = api[collection];
  const request = useCallback(async ({ signal }) => {
    const selected = JSON.parse(key);
    if (!selected.length) return {};
    const data = await lookup({ ids: selected, page: 1, limit: 100, signal });
    return Object.fromEntries(data[collection].map(row => [row.id,
      row.version == null ? row.name : row.name + ' (version ' + row.version + ')']));
  }, [key, collection, lookup]);
  return useRead(collection + ':' + key, request, onDenied);
}
