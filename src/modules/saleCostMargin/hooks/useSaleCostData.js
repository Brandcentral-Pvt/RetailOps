import { useState, useCallback, useEffect, useRef } from 'react';
import {
  listSaleCostData,
  getSaleCostData,
  deleteSaleCostData,
  previewSaleCostSheet,
  importSaleCostSheet,
  getSaleCostUploadBatches,
  getMarginAnalysis,
  getMasterSkuProfitability,
  exportSaleCostData,
} from '../services/saleCostMarginApi';

export function useSaleCostData() {
  const [saleCostData, setSaleCostData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 0,
  });
  const [filters, setFilters] = useState({
    search: '',
    masterSkuId: '',
    asinCode: '',
    batchId: '',
    dateFrom: '',
    dateTo: '',
    sortBy: 'CreatedAt',
    sortOrder: 'desc',
  });
  const [uploadPreview, setUploadPreview] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const [batches, setBatches] = useState([]);
  const abortRef = useRef(null);

  const fetchSaleCostData = useCallback(async (params = {}) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        page: params.page ?? pagination.page,
        limit: params.pageSize ?? params.limit ?? pagination.pageSize,
        search: params.search ?? filters.search,
        masterSkuId: params.masterSkuId ?? filters.masterSkuId,
        asinCode: params.asinCode ?? filters.asinCode,
        batchId: params.batchId ?? filters.batchId,
        dateFrom: params.dateFrom ?? filters.dateFrom,
        dateTo: params.dateTo ?? filters.dateTo,
        sortBy: params.sortBy ?? filters.sortBy,
        sortOrder: params.sortOrder ?? filters.sortOrder,
      };
      const payload = await listSaleCostData(queryParams, { signal: controller.signal });
      setSaleCostData(Array.isArray(payload?.data) ? payload.data : []);
      if (payload?.pagination) {
        setPagination(prev => ({
          ...prev,
          page: payload.pagination.page ?? prev.page,
          pageSize: payload.pagination.limit ?? payload.pagination.pageSize ?? prev.pageSize,
          total: payload.pagination.total ?? 0,
          totalPages: payload.pagination.totalPages ?? 0,
        }));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setError(err.message);
      setSaleCostData([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters]);

  const fetchBatches = useCallback(async () => {
    try {
      const payload = await getSaleCostUploadBatches({ limit: 100 });
      setBatches(Array.isArray(payload?.data) ? payload.data : []);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const fetchSaleCostItem = useCallback(async (id) => {
    setError(null);
    const payload = await getSaleCostData(id);
    return payload?.data ?? payload;
  }, []);

  const removeSaleCostData = useCallback(async (id) => {
    setError(null);
    await deleteSaleCostData(id);
    await fetchSaleCostData();
  }, [fetchSaleCostData]);

  const previewUpload = useCallback(async (file) => {
    setLoading(true);
    setError(null);
    setImportProgress(0);
    try {
      const data = await previewSaleCostSheet(file, {
        onProgress: progress => setImportProgress(progress),
      });
      setUploadPreview(data);
      return data;
    } catch (err) {
      setError(err.message);
      setUploadPreview(null);
      throw err;
    } finally {
      setLoading(false);
      setImportProgress(0);
    }
  }, []);

  const confirmImport = useCallback(async (file, batchId) => {
    setImporting(true);
    setError(null);
    setImportProgress(0);
    try {
      const data = await importSaleCostSheet(file, batchId, {
        onProgress: progress => setImportProgress(progress),
      });
      await Promise.all([fetchSaleCostData({ page: 1 }), fetchBatches()]);
      setUploadPreview(null);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setImporting(false);
      setImportProgress(0);
    }
  }, [fetchSaleCostData, fetchBatches]);

  const fetchMarginAnalysis = useCallback(async (params = {}) => {
    const payload = await getMarginAnalysis(params);
    return payload?.data ?? payload;
  }, []);

  const fetchMasterSkuProfitability = useCallback(async (params = {}) => {
    const payload = await getMasterSkuProfitability(params);
    return payload?.data ?? payload;
  }, []);

  const downloadExport = useCallback(async (params = {}) => {
    setError(null);
    const blob = await exportSaleCostData({
      search: params.search ?? filters.search,
      masterSkuId: params.masterSkuId ?? filters.masterSkuId,
      asinCode: params.asinCode ?? filters.asinCode,
      batchId: params.batchId ?? filters.batchId,
      dateFrom: params.dateFrom ?? filters.dateFrom,
      dateTo: params.dateTo ?? filters.dateTo,
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sale-cost-data-${new Date().toISOString().split('T')[0]}.xlsx`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }, [filters]);

  const clearPreview = useCallback(() => {
    setUploadPreview(null);
    setImportProgress(0);
  }, []);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
    setPagination(prev => ({ ...prev, page: 1 }));
  }, []);

  const updatePagination = useCallback((newPagination) => {
    setPagination(prev => ({ ...prev, ...newPagination }));
  }, []);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) fetchSaleCostData();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [fetchSaleCostData]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) fetchBatches();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [fetchBatches]);

  return {
    saleCostData,
    loading,
    error,
    pagination,
    filters,
    uploadPreview,
    importing,
    importProgress,
    batches,
    fetchSaleCostData,
    fetchSaleCostItem,
    removeSaleCostData,
    previewUpload,
    confirmImport,
    fetchBatches,
    fetchMarginAnalysis,
    fetchMasterSkuProfitability,
    downloadExport,
    clearPreview,
    updateFilters,
    updatePagination,
    setError,
  };
}
