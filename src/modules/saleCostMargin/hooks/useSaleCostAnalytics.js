import { useCallback, useMemo, useState } from 'react';
import { useRemoteData } from './useRemoteData';
import { getMarginAnalysis, getMasterSkuProfitability, getPoDfComparison, getPoDfAnalytics } from '../services/saleCostMarginApi';

const NO_FILTERS = {};
const namedOnly = values => values.filter(value => value && !value.startsWith('('));

/**
 * Analytics data for the dashboard. Brand and category filter the sale cost
 * figures; the PO/DF figures are per ASIN and are not affected by them.
 */
export function useSaleCostAnalytics() {
  const [filters, setFilterState] = useState({});
  const hasFilter = Boolean(filters.brand || filters.category);
  const saleCostQuery = useMemo(() => ({ brand: filters.brand, category: filters.category }), [filters.brand, filters.category]);

  // The unfiltered analysis also provides the brand/category choices.
  const overall = useRemoteData(getMarginAnalysis, NO_FILTERS);
  const filtered = useRemoteData(getMarginAnalysis, saleCostQuery, { enabled: hasFilter });
  const profitability = useRemoteData(getMasterSkuProfitability, saleCostQuery);
  const comparison = useRemoteData(getPoDfComparison, null);
  const poDf = useRemoteData(getPoDfAnalytics, null);
  const margin = hasFilter ? filtered : overall;

  const setFilters = useCallback(changes => setFilterState(current => ({ ...current, ...changes })), []);
  const reloadOverall = overall.reload;
  const reloadFiltered = filtered.reload;
  const reloadProfitability = profitability.reload;
  const reloadComparison = comparison.reload;
  const reloadPoDf = poDf.reload;
  const reload = useCallback(() => {
    reloadOverall(); reloadFiltered(); reloadProfitability(); reloadComparison(); reloadPoDf();
  }, [reloadOverall, reloadFiltered, reloadProfitability, reloadComparison, reloadPoDf]);

  const brands = useMemo(() => namedOnly((overall.data?.byBrand || []).map(row => row.brand)).sort(), [overall.data]);
  const categories = useMemo(() => namedOnly((overall.data?.byCategory || []).map(row => row.category)).sort(), [overall.data]);

  return {
    filters,
    setFilters,
    reload,
    brands,
    categories,
    loading: margin.loading || profitability.loading || comparison.loading || poDf.loading,
    error: margin.error || profitability.error || comparison.error || poDf.error,
    marginAnalysis: margin.data,
    masterSkuProfitability: profitability.data || [],
    poDfComparison: comparison.data || [],
    poDfAnalytics: poDf.data,
  };
}
