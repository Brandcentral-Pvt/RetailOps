import { useCallback, useEffect, useMemo, useState } from 'react';
import { DEFAULT_PAGE_SIZE } from '../constants';

const SORT_ORDER = { ascend: 'asc', descend: 'desc' };

/**
 * Server-side paged list: filters, sorting and paging are sent to the API and
 * the latest request wins. `fetcher(query, { signal })` must be a stable
 * function that resolves to `{ data, pagination: { total } }`.
 */
export function usePagedList(fetcher, initialFilters = {}) {
  const [filters, setFilterState] = useState(initialFilters);
  const [paging, setPaging] = useState({ page: 1, limit: DEFAULT_PAGE_SIZE });
  const [sort, setSort] = useState({});
  const [reloadToken, setReloadToken] = useState(0);
  const [result, setResult] = useState({ key: null, items: [], total: 0, error: null });

  const query = useMemo(() => ({ ...filters, ...sort, ...paging }), [filters, sort, paging]);
  const requestKey = `${JSON.stringify(query)}#${reloadToken}`;

  useEffect(() => {
    const controller = new AbortController();
    fetcher(query, { signal: controller.signal })
      .then(payload => {
        if (controller.signal.aborted) return;
        setResult({ key: requestKey, items: payload.data || [], total: payload.pagination?.total || 0, error: null });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setResult({ key: requestKey, items: [], total: 0, error: error.message });
      });
    return () => controller.abort();
  }, [fetcher, query, requestKey]);

  /** Merge filter changes and go back to the first page. */
  const setFilters = useCallback(changes => {
    setFilterState(current => ({ ...current, ...changes }));
    setPaging(current => ({ ...current, page: 1 }));
  }, []);

  /** antd Table onChange handler. */
  const onTableChange = useCallback((pagination, _tableFilters, sorter) => {
    const active = Array.isArray(sorter) ? sorter[0] : sorter;
    const sortOrder = SORT_ORDER[active?.order];
    setSort(sortOrder ? { sortBy: active.field, sortOrder } : {});
    setPaging({ page: pagination.current || 1, limit: pagination.pageSize || DEFAULT_PAGE_SIZE });
  }, []);

  const reload = useCallback(() => setReloadToken(token => token + 1), []);

  return {
    items: result.items,
    total: result.total,
    error: result.error,
    loading: result.key !== requestKey,
    filters,
    query,
    page: paging.page,
    pageSize: paging.limit,
    setFilters,
    onTableChange,
    reload,
  };
}
