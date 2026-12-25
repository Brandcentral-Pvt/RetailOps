import { useCallback, useMemo, useState } from 'react';
import { useRemoteData } from './useRemoteData';
import {
  getMarginAnalysis,
  getMasterSkuProfitability,
  getPoDfComparison,
  getPoDfAnalytics,
  listMasterSkuBrands,
  listMasterSkuCategories,
} from '../services/saleCostMarginApi';

const NO_FILTERS = {};
const namedOnly = values => values.filter(value => value && !value.startsWith('('));
const loadBrands = (_q, options) => listMasterSkuBrands(options);
const loadCategories = (_q, options) => listMasterSkuCategories(options);

/**
 * Analytics data for the dashboard. Brand and category filter the sale cost
 * figures; the PO/DF figures are per ASIN and are not affected by them.
 * When `enabled` is false (e.g. a user with mapped_view_view only), skips
 * `/analytics/*` calls and loads facet lists instead.
 */
export function useSaleCostAnalytics({ enabled = true } = {}) {
  const [filters, setFilterState] = useState({});
  const hasFilter = Boolean(filters.brand || filters.category);
  const saleCostQuery = useMemo(() => ({ brand: filters.brand, category: filters.category }), [filters.brand, filters.category]);

  const overall = useRemoteData(getMarginAnalysis, NO_FILTERS, { enabled });
  const filtered = useRemoteData(getMarginAnalysis, saleCostQuery, { enabled: enabled && hasFilter });
  const profitability = useRemoteData(getMasterSkuProfitability, saleCostQuery, { enabled });
  const comparison = useRemoteData(getPoDfComparison, null, { enabled });
  const poDf = useRemoteData(getPoDfAnalytics, null, { enabled });
  const fallbackBrands = useRemoteData(loadBrands, null, { enabled: !enabled });
  const fallbackCategories = useRemoteData(loadCategories, null, { enabled: !enabled });
  const margin = hasFilter ? filtered : overall;

  const setFilters = useCallback(changes => setFilterState(current => ({ ...current, ...changes })), []);
  const reloadOverall = overall.reload;
  const reloadFiltered = filtered.reload;
  const reloadProfitability = profitability.reload;
  const reloadComparison = comparison.reload;
  const reloadPoDf = poDf.reload;
  const reload = useCallback(() => {
    if (!enabled) return;
    reloadOverall(); reloadFiltered(); reloadProfitability(); reloadComparison(); reloadPoDf();
  }, [enabled, reloadOverall, reloadFiltered, reloadProfitability, reloadComparison, reloadPoDf]);

  const brands = useMemo(() => (
    enabled
      ? namedOnly((overall.data?.byBrand || []).map(row => row.brand)).sort()
      : (Array.isArray(fallbackBrands.data) ? fallbackBrands.data : [])
  ), [enabled, overall.data, fallbackBrands.data]);

  const categories = useMemo(() => (
    enabled
      ? namedOnly((overall.data?.byCategory || []).map(row => row.category)).sort()
      : (Array.isArray(fallbackCategories.data) ? fallbackCategories.data : [])
  ), [enabled, overall.data, fallbackCategories.data]);

  return {
    filters,
    setFilters,
    reload,
    brands,
    categories,
    loading: enabled && (margin.loading || profitability.loading || comparison.loading || poDf.loading),
    error: enabled ? (margin.error || profitability.error || comparison.error || poDf.error) : null,
    marginAnalysis: margin.data,
    masterSkuProfitability: profitability.data || [],
    poDfComparison: comparison.data || [],
    poDfAnalytics: poDf.data,
  };
}
