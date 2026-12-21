import { useState, useCallback, useEffect, useRef } from 'react';
import {
  getMarginAnalysis,
  getMasterSkuProfitability,
  getPoDfComparison,
} from '../services/saleCostMarginApi';

export function useSaleCostAnalytics() {
  const [marginAnalysis, setMarginAnalysis] = useState(null);
  const [masterSkuProfitability, setMasterSkuProfitability] = useState([]);
  const [poDfComparison, setPoDfComparison] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [filters, setFilters] = useState({
    masterSku: '',
    asinCode: '',
    brand: '',
    category: '',
    vendorCode: '',
    codeType: '',
    dateFrom: '',
    dateTo: '',
  });
  const abortRef = useRef(null);

  const fetchAllAnalytics = useCallback(async (overrideParams = null) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const p = overrideParams || filters;
    setLoading(true);
    setError(null);
    try {
      const [marginPayload, profitPayload, comparisonPayload] = await Promise.all([
        getMarginAnalysis(
          {
            masterSku: p.masterSku,
            asinCode: p.asinCode,
            brand: p.brand,
            category: p.category,
            dateFrom: p.dateFrom,
            dateTo: p.dateTo,
          },
          { signal: controller.signal }
        ),
        getMasterSkuProfitability(
          {
            masterSku: p.masterSku,
            asinCode: p.asinCode,
            brand: p.brand,
            category: p.category,
            dateFrom: p.dateFrom,
            dateTo: p.dateTo,
          },
          { signal: controller.signal }
        ),
        getPoDfComparison(
          {
            asinCode: p.asinCode,
            vendorCode: p.vendorCode,
            codeType: p.codeType,
            dateFrom: p.dateFrom,
            dateTo: p.dateTo,
          },
          { signal: controller.signal }
        ),
      ]);

      const marginData = marginPayload?.data ?? marginPayload ?? null;
      const profitData = Array.isArray(profitPayload?.data) ? profitPayload.data : [];
      const comparisonData = Array.isArray(comparisonPayload?.data) ? comparisonPayload.data : [];

      setMarginAnalysis(marginData);
      setMasterSkuProfitability(profitData);
      setPoDfComparison(comparisonData);
      return { margin: marginData, profitability: profitData, comparison: comparisonData };
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return null;
      setError(err.message);
      return null;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [filters]);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) fetchAllAnalytics();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [fetchAllAnalytics]);

  return {
    marginAnalysis,
    masterSkuProfitability,
    poDfComparison,
    loading,
    error,
    filters,
    fetchAllAnalytics,
    updateFilters,
    setError,
  };
}
