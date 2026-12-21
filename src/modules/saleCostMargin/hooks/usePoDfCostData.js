import { useState, useCallback, useEffect, useRef } from 'react';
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
    vendorCode: '',
    codeType: '',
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
  const [asinDetail, setAsinDetail] = useState(null);
  const abortRef = useRef(null);

  const fetchPoDfCostData = useCallback(async (params = {}) => {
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
        asinCode: params.asinCode ?? filters.asinCode,
        vendorCode: params.vendorCode ?? filters.vendorCode,
        codeType: params.codeType ?? filters.codeType,
        batchId: params.batchId ?? filters.batchId,
        dateFrom: params.dateFrom ?? filters.dateFrom,
        dateTo: params.dateTo ?? filters.dateTo,
        sortBy: params.sortBy ?? filters.sortBy,
        sortOrder: params.sortOrder ?? filters.sortOrder,
      };
      const payload = await listPoDfCostData(queryParams, { signal: controller.signal });
      setPoDfCostData(Array.isArray(payload?.data) ? payload.data : []);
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
      setPoDfCostData([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters]);

  const fetchBatches = useCallback(async () => {
    try {
      const payload = await getPoDfUploadBatches({ limit: 100 });
      setBatches(Array.isArray(payload?.data) ? payload.data : []);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const fetchPoDfCostItem = useCallback(async (id) => {
    setError(null);
    const payload = await getPoDfCostData(id);
    return payload?.data ?? payload;
  }, []);

  const removePoDfCostData = useCallback(async (id) => {
    setError(null);
    await deletePoDfCostData(id);
    await fetchPoDfCostData();
  }, [fetchPoDfCostData]);

  const previewUpload = useCallback(async (file, codeType) => {
    setLoading(true);
    setError(null);
    setImportProgress(0);
    try {
      const data = await previewPoDfCostSheet(file, codeType, {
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

  const confirmImport = useCallback(async (file, codeType, batchId) => {
    setImporting(true);
    setError(null);
    setImportProgress(0);
    try {
      const data = await importPoDfCostSheet(file, codeType, batchId, {
        onProgress: progress => setImportProgress(progress),
      });
      await Promise.all([fetchPoDfCostData({ page: 1 }), fetchBatches()]);
      setUploadPreview(null);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setImporting(false);
      setImportProgress(0);
    }
  }, [fetchPoDfCostData, fetchBatches]);

  const fetchPoDfForAsin = useCallback(async (asinCode) => {
    setError(null);
    const payload = await getPoDfForAsin(asinCode);
    const detail = payload?.data ?? payload;
    setAsinDetail(detail);
    return detail;
  }, []);

  const clearAsinDetail = useCallback(() => {
    setAsinDetail(null);
  }, []);

  const fetchPoDfComparison = useCallback(async (params = {}) => {
    setError(null);
    const payload = await getPoDfComparison({
      asinCode: params.asinCode,
      vendorCode: params.vendorCode,
      codeType: params.codeType,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    });
    return Array.isArray(payload?.data) ? payload.data : [];
  }, []);

  const downloadExport = useCallback(async (params = {}) => {
    setError(null);
    const blob = await exportPoDfCostData({
      search: params.search ?? filters.search,
      asinCode: params.asinCode ?? filters.asinCode,
      vendorCode: params.vendorCode ?? filters.vendorCode,
      codeType: params.codeType ?? filters.codeType,
      batchId: params.batchId ?? filters.batchId,
      dateFrom: params.dateFrom ?? filters.dateFrom,
      dateTo: params.dateTo ?? filters.dateTo,
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `po-df-cost-data-${new Date().toISOString().split('T')[0]}.xlsx`;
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
      if (active) fetchPoDfCostData();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [fetchPoDfCostData]);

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
