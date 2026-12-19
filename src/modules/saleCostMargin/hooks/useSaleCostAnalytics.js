import { useState, useCallback, useEffect } from 'react';
import {
  getMarginAnalysis,
  getMasterSkuProfitability,
  getPoDfComparison,
  listSaleCostData,
  listPoDfCostData,
} from '../services/saleCostMarginApi';

export function useSaleCostAnalytics() {
  const [marginAnalysis, setMarginAnalysis] = useState(null);
  const [masterSkuProfitability, setMasterSkuProfitability] = useState([]);
  const [poDfComparison, setPoDfComparison] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [filters, setFilters] = useState({
    masterSkuId: '',
    asinCode: '',
    vendorCodeId: '',
    codeType: '',
    startDate: '',
    endDate: '',
    groupBy: 'masterSku',
  });

  const fetchMarginAnalysis = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        masterSkuId: params.masterSkuId || filters.masterSkuId,
        asinCode: params.asinCode || filters.asinCode,
        startDate: params.startDate || filters.startDate,
        endDate: params.endDate || filters.endDate,
        groupBy: params.groupBy || filters.groupBy,
      };
      const data = await getMarginAnalysis(queryParams);
      setMarginAnalysis(data);
      return data;
    } catch (err) {
      setError(err.message);
      setMarginAnalysis(null);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const fetchMasterSkuProfitability = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        masterSkuId: params.masterSkuId || filters.masterSkuId,
        startDate: params.startDate || filters.startDate,
        endDate: params.endDate || filters.endDate,
      };
      const data = await getMasterSkuProfitability(queryParams);
      setMasterSkuProfitability(data.items || data);
      return data;
    } catch (err) {
      setError(err.message);
      setMasterSkuProfitability([]);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const fetchPoDfComparison = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        asinCode: params.asinCode || filters.asinCode,
        vendorCodeId: params.vendorCodeId || filters.vendorCodeId,
        codeType: params.codeType || filters.codeType,
        startDate: params.startDate || filters.startDate,
        endDate: params.endDate || filters.endDate,
      };
      const data = await getPoDfComparison(queryParams);
      setPoDfComparison(data.items || data);
      return data;
    } catch (err) {
      setError(err.message);
      setPoDfComparison([]);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const fetchAllAnalytics = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const [margin, profitability, comparison] = await Promise.all([
        getMarginAnalysis(params),
        getMasterSkuProfitability(params),
        getPoDfComparison(params),
      ]);
      setMarginAnalysis(margin);
      setMasterSkuProfitability(profitability.items || profitability);
      setPoDfComparison(comparison.items || comparison);
      return { margin, profitability, comparison };
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  useEffect(() => {
    fetchAllAnalytics();
  }, []);

  return {
    marginAnalysis,
    masterSkuProfitability,
    poDfComparison,
    loading,
    error,
    filters,
    fetchMarginAnalysis,
    fetchMasterSkuProfitability,
    fetchPoDfComparison,
    fetchAllAnalytics,
    updateFilters,
    setError,
  };
}