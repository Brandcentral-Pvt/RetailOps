import { useState, useCallback, useEffect, useRef } from 'react';
import {
  listVendorCodes,
  getVendorCode,
  createVendorCode,
  updateVendorCode,
  deleteVendorCode,
  bulkImportVendorCodes,
  getVendorCodesByType,
  exportVendorCodes,
} from '../services/saleCostMarginApi';
import { VENDOR_CODE_TYPES } from '../constants';

function triggerDownload(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

export function useVendorCodes() {
  const [vendorCodes, setVendorCodes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState(null);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 0,
  });
  const [filters, setFilters] = useState({
    search: '',
    codeType: '',
    sortBy: 'VendorCode',
    sortOrder: 'asc',
  });
  const abortRef = useRef(null);

  const fetchVendorCodes = useCallback(async (params = {}) => {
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
        codeType: params.codeType ?? filters.codeType,
        sortBy: params.sortBy ?? filters.sortBy,
        sortOrder: params.sortOrder ?? filters.sortOrder,
      };
      const payload = await listVendorCodes(queryParams, { signal: controller.signal });
      setVendorCodes(Array.isArray(payload?.data) ? payload.data : []);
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
      setVendorCodes([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters.search, filters.codeType, filters.sortBy, filters.sortOrder]);

  const fetchVendorCode = useCallback(async (id) => {
    setError(null);
    const payload = await getVendorCode(id);
    return payload?.data ?? payload;
  }, []);

  const addVendorCode = useCallback(async (data) => {
    setError(null);
    const result = await createVendorCode(data);
    await fetchVendorCodes();
    return result;
  }, [fetchVendorCodes]);

  const editVendorCode = useCallback(async (id, data) => {
    setError(null);
    const result = await updateVendorCode(id, data);
    await fetchVendorCodes();
    return result;
  }, [fetchVendorCodes]);

  const removeVendorCode = useCallback(async (id) => {
    setError(null);
    await deleteVendorCode(id);
    await fetchVendorCodes();
  }, [fetchVendorCodes]);

  const bulkImport = useCallback(async (file) => {
    setImporting(true);
    setError(null);
    try {
      const result = await bulkImportVendorCodes(file);
      await fetchVendorCodes({ page: 1 });
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setImporting(false);
    }
  }, [fetchVendorCodes]);

  const fetchByType = useCallback(async (codeType) => {
    setError(null);
    const payload = await getVendorCodesByType(codeType);
    return payload?.data ?? payload;
  }, []);

  const downloadExport = useCallback(async (params = {}) => {
    setError(null);
    const blob = await exportVendorCodes({
      search: params.search ?? filters.search,
      codeType: params.codeType ?? filters.codeType,
    });
    triggerDownload(blob, `vendor-codes-${new Date().toISOString().split('T')[0]}.xlsx`);
  }, [filters.search, filters.codeType]);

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
      if (active) fetchVendorCodes();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [fetchVendorCodes]);

  return {
    vendorCodes,
    loading,
    importing,
    error,
    pagination,
    filters,
    codeTypes: VENDOR_CODE_TYPES,
    fetchVendorCodes,
    fetchVendorCode,
    fetchByType,
    addVendorCode,
    editVendorCode,
    removeVendorCode,
    bulkImport,
    downloadExport,
    updateFilters,
    updatePagination,
    setError,
  };
}
