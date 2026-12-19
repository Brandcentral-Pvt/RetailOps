import { useState, useCallback, useEffect } from 'react';
import {
  listMasterSkus,
  getMasterSku,
  createMasterSku,
  updateMasterSku,
  deleteMasterSku,
  bulkUpsertMasterSkus,
} from '../services/saleCostMarginApi';

export function useMasterSkus() {
  const [masterSkus, setMasterSkus] = useState([]);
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
    sortBy: 'masterSkuCode',
    sortOrder: 'asc',
  });

  const fetchMasterSkus = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        page: params.page || pagination.page,
        pageSize: params.pageSize || pagination.pageSize,
        search: params.search || filters.search,
        sortBy: params.sortBy || filters.sortBy,
        sortOrder: params.sortOrder || filters.sortOrder,
      };
      const data = await listMasterSkus(queryParams);
      setMasterSkus(data.items || data);
      if (data.pagination) {
        setPagination(prev => ({ ...prev, ...data.pagination }));
      }
    } catch (err) {
      setError(err.message);
      setMasterSkus([]);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters.search, filters.sortBy, filters.sortOrder]);

  const fetchMasterSku = useCallback(async (id) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getMasterSku(id);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const addMasterSku = useCallback(async (data) => {
    setError(null);
    try {
      const result = await createMasterSku(data);
      await fetchMasterSkus();
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchMasterSkus]);

  const editMasterSku = useCallback(async (id, data) => {
    setError(null);
    try {
      const result = await updateMasterSku(id, data);
      await fetchMasterSkus();
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchMasterSkus]);

  const removeMasterSku = useCallback(async (id) => {
    setError(null);
    try {
      await deleteMasterSku(id);
      await fetchMasterSkus();
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchMasterSkus]);

  const bulkImport = useCallback(async (data) => {
    setLoading(true);
    setError(null);
    try {
      const result = await bulkUpsertMasterSkus(data);
      await fetchMasterSkus();
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [fetchMasterSkus]);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  const updatePagination = useCallback((newPagination) => {
    setPagination(prev => ({ ...prev, ...newPagination }));
  }, []);

  useEffect(() => {
    fetchMasterSkus();
  }, []);

  return {
    masterSkus,
    loading,
    error,
    pagination,
    filters,
    fetchMasterSkus,
    fetchMasterSku,
    addMasterSku,
    editMasterSku,
    removeMasterSku,
    bulkImport,
    updateFilters,
    updatePagination,
    setError,
  };
}