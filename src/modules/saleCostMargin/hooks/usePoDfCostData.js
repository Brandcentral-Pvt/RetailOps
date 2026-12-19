import { useState, useCallback, useEffect } from 'react';
import {
  listPoDfCostData,
  getPoDfCostData,
  deletePoDfCostData,
  previewPoDfCostSheet,
  importPoDfCostSheet,
  getPoDfUploadBatches,
  getPoDfForAsin,
  getPoDfComparison,
  exportPoDfCostData,
} from '../services/saleCostMarginApi';

export function usePoDfCostData() {
  const [poDfCostData, setPoDfCostData] = useState([]);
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
    asinCode: '',
    vendorCodeId: '',
    codeType: '',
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
  const [asinDetail, setAsinDetail] = useState(null);

  const fetchPoDfCostData = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        page: params.page || pagination.page,
        pageSize: params.pageSize || pagination.pageSize,
        search: params.search || filters.search,
        asinCode: params.asinCode || filters.asinCode,
        vendorCodeId: params.vendorCodeId || filters.vendorCodeId,
        codeType: params.codeType || filters.codeType,
        batchId: params.batchId || filters.batchId,
        startDate: params.startDate || filters.startDate,
        endDate: params.endDate || filters.endDate,
        sortBy: params.sortBy || filters.sortBy,
        sortOrder: params.sortOrder || filters.sortOrder,
      };
      const data = await listPoDfCostData(queryParams);
      setPoDfCostData(data.items || data);
      if (data.pagination) {
        setPagination(prev => ({ ...prev, ...data.pagination }));
      }
    } catch (err) {
      setError(err.message);
      setPoDfCostData([]);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters]);

  const fetchPoDfCostItem = useCallback(async (id) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getPoDfCostData(id);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const removePoDfCostData = useCallback(async (id) => {
    setError(null);
    try {
      await deletePoDfCostData(id);
      await fetchPoDfCostData();
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchPoDfCostData]);

  const previewUpload = useCallback(async (file) => {
    setLoading(true);
    setError(null);
    setImportProgress(0);
    try {
      const data = await previewPoDfCostSheet(file, {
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
      const data = await importPoDfCostSheet(file, batchId, {
        onProgress: (progress) => setImportProgress(progress),
      });
      await fetchPoDfCostData();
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
  }, [fetchPoDfCostData]);

  const fetchBatches = useCallback(async () => {
    try {
      const data = await getPoDfUploadBatches();
      setBatches(data.items || data);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const fetchPoDfForAsin = useCallback(async (asinCode) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getPoDfForAsin(asinCode);
      setAsinDetail(data);
      return data;
    } catch (err) {
      setError(err.message);
      setAsinDetail(null);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const clearAsinDetail = useCallback(() => {
    setAsinDetail(null);
  }, []);

  const fetchPoDfComparison = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getPoDfComparison(params);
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
      const blob = await exportPoDfCostData(params);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `po-df-cost-data-${new Date().toISOString().split('T')[0]}.xlsx`;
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
    fetchPoDfCostData();
    fetchBatches();
  }, []);

  return {
    poDfCostData,
    loading,
    error,
    pagination,
    filters,
    uploadPreview,
    importing,
    importProgress,
    batches,
    asinDetail,
    fetchPoDfCostData,
    fetchPoDfCostItem,
    removePoDfCostData,
    previewUpload,
    confirmImport,
    fetchBatches,
    fetchPoDfForAsin,
    clearAsinDetail,
    fetchPoDfComparison,
    downloadExport,
    clearPreview,
    updateFilters,
    updatePagination,
    setError,
  };
}