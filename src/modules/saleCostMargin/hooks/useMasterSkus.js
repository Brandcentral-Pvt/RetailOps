import { useState, useCallback, useEffect, useRef } from 'react';
import {
  listMasterSkus,
  getMasterSku,
  createMasterSku,
  updateMasterSku,
  deleteMasterSku,
  bulkUpsertMasterSkus,
  exportMasterSkus,
} from '../services/saleCostMarginApi';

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

export function useMasterSkus() {
  const [masterSkus, setMasterSkus] = useState([]);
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
    brand: '',
    category: '',
    sortBy: 'MasterSku',
    sortOrder: 'asc',
  });
  const abortRef = useRef(null);

  const fetchMasterSkus = useCallback(async (params = {}) => {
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
        brand: params.brand ?? filters.brand,
        category: params.category ?? filters.category,
        sortBy: params.sortBy ?? filters.sortBy,
        sortOrder: params.sortOrder ?? filters.sortOrder,
      };
      const payload = await listMasterSkus(queryParams, { signal: controller.signal });
      setMasterSkus(Array.isArray(payload?.data) ? payload.data : []);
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
      setMasterSkus([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters.search, filters.brand, filters.category, filters.sortBy, filters.sortOrder]);

  const fetchMasterSku = useCallback(async (id) => {
    setError(null);
    const payload = await getMasterSku(id);
    return payload?.data ?? payload;
  }, []);

  const addMasterSku = useCallback(async (data) => {
    setError(null);
    const result = await createMasterSku(data);
    await fetchMasterSkus();
    return result;
  }, [fetchMasterSkus]);

  const editMasterSku = useCallback(async (id, data) => {
    setError(null);
    const result = await updateMasterSku(id, data);
    await fetchMasterSkus();
    return result;
  }, [fetchMasterSkus]);

  const removeMasterSku = useCallback(async (id) => {
    setError(null);
    await deleteMasterSku(id);
    await fetchMasterSkus();
  }, [fetchMasterSkus]);

  const bulkImport = useCallback(async (file) => {
    setImporting(true);
    setError(null);
    try {
      const result = await bulkUpsertMasterSkus(file);
      await fetchMasterSkus({ page: 1 });
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setImporting(false);
    }
  }, [fetchMasterSkus]);

  const downloadExport = useCallback(async (params = {}) => {
    setError(null);
    const blob = await exportMasterSkus({
      search: params.search ?? filters.search,
      brand: params.brand ?? filters.brand,
      category: params.category ?? filters.category,
    });
    triggerDownload(blob, `master-skus-${new Date().toISOString().split('T')[0]}.xlsx`);
  }, [filters.search, filters.brand, filters.category]);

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
      if (active) fetchMasterSkus();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [fetchMasterSkus]);

  return {
    masterSkus,
    loading,
    importing,
    error,
    pagination,
    filters,
    fetchMasterSkus,
    fetchMasterSku,
    addMasterSku,
    editMasterSku,
    removeMasterSku,
    bulkImport,
    downloadExport,
    updateFilters,
    updatePagination,
    setError,
  };
}
