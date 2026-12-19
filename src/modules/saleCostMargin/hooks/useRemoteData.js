import { useCallback, useEffect, useState } from 'react';

/**
 * Load one resource and reload it when `query` changes. `loader(query, { signal })`
 * must be a stable function resolving to `{ data }`; pass `enabled: false` to skip.
 */
export function useRemoteData(loader, query, { enabled = true } = {}) {
  const [reloadToken, setReloadToken] = useState(0);
  const [result, setResult] = useState({ key: null, data: null, error: null });
  const requestKey = enabled ? `${JSON.stringify(query ?? null)}#${reloadToken}` : null;

  useEffect(() => {
    if (requestKey === null) return undefined;
    const controller = new AbortController();
    loader(JSON.parse(requestKey.slice(0, requestKey.lastIndexOf('#'))) ?? undefined, { signal: controller.signal })
      .then(payload => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data: payload.data, error: null });
      })
      .catch(error => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data: null, error: error.message });
      });
    return () => controller.abort();
  }, [loader, requestKey]);

  const reload = useCallback(() => setReloadToken(token => token + 1), []);
  const current = result.key === requestKey;

  return {
    // The previous data stays visible while a newer request is loading.
    data: result.data,
    error: current ? result.error : null,
    loading: enabled && !current,
    reload,
  };
}
