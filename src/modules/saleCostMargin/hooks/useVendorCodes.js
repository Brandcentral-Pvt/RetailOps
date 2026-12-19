import { useState, useCallback, useEffect } from 'react';
import {
  listVendorCodes,
  getVendorCode,
  createVendorCode,
  updateVendorCode,
  deleteVendorCode,
  bulkImportVendorCodes,
  getVendorCodesByType,
} from '../services/saleCostMarginApi';
import { VENDOR_CODE_TYPES } from '../constants';

export function useVendorCodes() {
  const [vendorCodes, setVendorCodes] = useState([]);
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
    codeType: '',
    sortBy: 'vendorCode',
    sortOrder: 'asc',
  });

  const fetchVendorCodes = useCallback(async (params = {}) => {
    setLoading(true);
    setError(null);
    try {
      const queryParams = {
        page: params.page || pagination.page,
        pageSize: params.pageSize || pagination.pageSize,
        search: params.search || filters.search,
        codeType: params.codeType || filters.codeType,
        sortBy: params.sortBy || filters.sortBy,
        sortOrder: params.sortOrder || filters.sortOrder,
      };
      const data = await listVendorCodes(queryParams);
      setVendorCodes(data.items || data);
      if (data.pagination) {
        setPagination(prev => ({ ...prev, ...data.pagination }));
      }
    } catch (err) {
      setError(err.message);
      setVendorCodes([]);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters.search, filters.codeType, filters.sortBy, filters.sortOrder]);

  const fetchVendorCode = useCallback(async (id) => {
    setLoading(true);
    setError(null);
    try {
      const data = await getVendorCode(id);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const addVendorCode = useCallback(async (data) => {
    setError(null);
    try {
      const result = await createVendorCode(data);
      await fetchVendorCodes();
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchVendorCodes]);

  const editVendorCode = useCallback(async (id, data) => {
    setError(null);
    try {
      const result = await updateVendorCode(id, data);
      await fetchVendorCodes();
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchVendorCodes]);

  const removeVendorCode = useCallback(async (id) => {
    setError(null);
    try {
      await deleteVendorCode(id);
      await fetchVendorCodes();
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchVendorCodes]);

  const bulkImport = useCallback(async (data) => {
    setLoading(true);
    setError(null);
    try {
      const result = await bulkImportVendorCodes(data);
      await fetchVendorCodes();
      return result;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [fetchVendorCodes]);

  const fetchByType = useCallback(async (codeType) => {
    setError(null);
    try {
      const data = await getVendorCodesByType(codeType);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, []);

  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  const updatePagination = useCallback((newPagination) => {
    setPagination(prev => ({ ...prev, ...newPagination }));
  }, []);

  useEffect(() => {
    fetchVendorCodes();
  }, []);

  return {
    vendorCodes,
    loading,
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
    updateFilters,
    updatePagination,
    setError,
  };
}