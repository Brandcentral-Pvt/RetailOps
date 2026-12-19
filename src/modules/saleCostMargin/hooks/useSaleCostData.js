import { useState, useCallback, useEffect } from 'react';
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
    startDate: '',
    endDate: '',
    sortBy: 'createdAt',
    sortOrder: 'desc',
  });
  const [uploadPreview, setUploadPreview] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const [batches, setBatches] = useState([]);

  const fetchSaleCostData = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        page: params.page || pagination.page,
        pageSize: params.pageSize || pagination.pageSize,
        search: params.search || filters.search,
        masterSkuId: params.masterSkuId || filters.masterSkuId,
        asinCode: params.asinCode || filters.asinCode,
        batchId: params.batchId || filters.batchId,
        startDate: params.startDate || filters.startDate,
        endDate: params.endDate || filters.endDate,
        sortBy: params.sortBy || filters.sortBy,
        sortOrder: params.sortOrder || filters.sortOrder,
      };
      const data = await listSaleCostData(queryParams);
      setSaleCostData(data.items || data);
      if (data.pagination) {
        setPagination(prev => ({ ...prev, ...data.pagination }));
      }
    } catch (err) {
      setError(err.message);
      setSaleCostData([]);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters]);

  const fetchSaleCostItem = useCallback(async (id) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getSaleCostData(id);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const removeSaleCostData = useCallback(async (id) => {
    setError(null);
    try {
      await deleteSaleCostData(id);
      await fetchSaleCostData();
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchSaleCostData]);

  const previewUpload = useCallback(async (file) => {
    setLoading(true);
    setError(null);
    setImportProgress(0);
    try {
      const data = await previewSaleCostSheet(file, {
        onProgress: (progress) => setImportProgress(progress),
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
        onProgress: (progress) => setImportProgress(progress),
      });
      await fetchSaleCostData();
      await fetchBatches();
      setUploadPreview(null);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setImporting(false);
      setImportProgress(0);
    }
  }, [fetchSaleCostData]);

  const fetchBatches = useCallback(async () => {
    try {
      const data = await getSaleCostUploadBatches();
      setBatches(data.items || data);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const fetchMarginAnalysis = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getMarginAnalysis(params);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchMasterSkuProfitability = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getMasterSkuProfitability(params);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const downloadExport = useCallback(async (params = {}) => {
    setError(null);
    try {
      const blob = await exportSaleCostData(params);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sale-cost-data-${new Date().toISOString().split('T')[0]}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, []);

  const clearPreview = useCallback(() => {
    setUploadPreview(null);
    setImportProgress(0);
  }, []);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  const updatePagination = useCallback((newPagination) => {
    setPagination(prev => ({ ...prev, ...newPagination }));
  }, []);

  useEffect(() => {
    fetchSaleCostData();
    fetchBatches();
  }, []);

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