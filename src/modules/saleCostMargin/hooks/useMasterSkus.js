import { useCallback } from 'react';
import { usePagedList } from './usePagedList';
import { useRemoteData } from './useRemoteData';
import {
  listMasterSkus, listMasterSkuBrands, listMasterSkuCategories,
  createMasterSku, updateMasterSku, deleteMasterSku,
} from '../services/saleCostMarginApi';

const loadBrands = (_query, options) => listMasterSkuBrands(options);
const loadCategories = (_query, options) => listMasterSkuCategories(options);

/** Brand and category values present in the Master SKU registry (filter dropdowns). */
export function useMasterSkuFacets({ enabled = true } = {}) {
  const brands = useRemoteData(loadBrands, null, { enabled });
  const categories = useRemoteData(loadCategories, null, { enabled });
  const reload = useCallback(() => { brands.reload(); categories.reload(); }, [brands, categories]);
  return { brands: brands.data || [], categories: categories.data || [], reload };
}

export function useMasterSkus() {
  const list = usePagedList(listMasterSkus);
  const { reload } = list;

  const save = useCallback(async (id, values) => {
    const payload = id ? await updateMasterSku(id, values) : await createMasterSku(values);
    reload();
    return payload.data;
  }, [reload]);

  const remove = useCallback(async id => {
    await deleteMasterSku(id);
    reload();
  }, [reload]);

  return { ...list, save, remove };
}
