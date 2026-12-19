import { useCallback } from 'react';
import { usePagedList } from './usePagedList';
import { useRemoteData } from './useRemoteData';
import {
  listPoDfCostData, listPoDfBatches, updatePoDfCostRecord, deletePoDfCostRecord, exportPoDfCostData, saveBlob,
} from '../services/saleCostMarginApi';

const RECENT_BATCHES = { status: 'COMPLETED', limit: 50 };
const loadBatches = async (query, options) => ({ data: (await listPoDfBatches(query, options)).data });

export function usePoDfCostData() {
  const list = usePagedList(listPoDfCostData);
  const batches = useRemoteData(loadBatches, RECENT_BATCHES);
  const { reload, filters } = list;
  const reloadBatches = batches.reload;

  const update = useCallback(async (id, values) => {
    const payload = await updatePoDfCostRecord(id, values);
    reload();
    return payload.data;
  }, [reload]);

  const remove = useCallback(async id => {
    await deletePoDfCostRecord(id);
    reload();
  }, [reload]);

  /** Download the rows matching the current filters. */
  const exportCurrent = useCallback(async () => {
    saveBlob(await exportPoDfCostData(filters), `po-df-cost-data-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }, [filters]);

  const reloadAll = useCallback(() => { reload(); reloadBatches(); }, [reload, reloadBatches]);

  return { ...list, batches: batches.data || [], update, remove, exportCurrent, reloadAll };
}
