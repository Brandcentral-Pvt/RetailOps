import { useCallback } from 'react';
import { usePagedList } from './usePagedList';
import { useRemoteData } from './useRemoteData';
import {
  listVendorCodes, getVendorCodesByType, createVendorCode, updateVendorCode, deleteVendorCode, bulkImportVendorCodes,
} from '../services/saleCostMarginApi';

const loadByType = (_query, options) => getVendorCodesByType(options);

/** Active vendor codes grouped as { PO: [...], DF: [...] } for dropdowns. */
export function useVendorCodeOptions({ enabled = true } = {}) {
  const { data } = useRemoteData(loadByType, null, { enabled });
  return data || { PO: [], DF: [] };
}

export function useVendorCodes() {
  const list = usePagedList(listVendorCodes);
  const { reload } = list;

  const save = useCallback(async (id, values) => {
    const payload = id ? await updateVendorCode(id, values) : await createVendorCode(values);
    reload();
    return payload.data;
  }, [reload]);

  const remove = useCallback(async id => {
    await deleteVendorCode(id);
    reload();
  }, [reload]);

  const bulkImport = useCallback(async file => {
    const result = await bulkImportVendorCodes(file);
    reload();
    return result;
  }, [reload]);

  return { ...list, save, remove, bulkImport };
}
