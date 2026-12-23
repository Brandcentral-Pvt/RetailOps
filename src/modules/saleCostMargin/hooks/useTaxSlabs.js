import { useCallback } from 'react';
import { usePagedList } from './usePagedList';
import { listTaxSlabs, createTaxSlab, updateTaxSlab, deleteTaxSlab } from '../services/saleCostMarginApi';

export function useTaxSlabs() {
  const list = usePagedList(listTaxSlabs);
  const { reload } = list;

  const save = useCallback(async (id, body) => {
    const payload = id ? await updateTaxSlab(id, body) : await createTaxSlab(body);
    reload();
    return payload.data;
  }, [reload]);

  const remove = useCallback(async id => {
    await deleteTaxSlab(id);
    reload();
  }, [reload]);

  return { ...list, save, remove };
}
