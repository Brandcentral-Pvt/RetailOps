import { useCallback } from 'react';
import { usePagedList } from './usePagedList';
import {
  listMarginRules,
  getMarginRule,
  saveMarginStage,
  saveMarginTpRule,
  submitMarginRule,
  deleteMarginRule,
  bulkImportMarginRules,
  downloadMarginTemplate,
  saveBlob,
} from '../services/saleCostMarginApi';

export function useMarginRules() {
  const list = usePagedList(listMarginRules);
  const { reload } = list;

  const fetchOne = useCallback(async id => {
    const payload = await getMarginRule(id);
    return payload.data;
  }, []);

  const saveStage = useCallback(async body => {
    const payload = await saveMarginStage(body);
    reload();
    return payload.data;
  }, [reload]);

  const saveTp = useCallback(async body => {
    const payload = await saveMarginTpRule(body);
    reload();
    return payload.data;
  }, [reload]);

  const submit = useCallback(async (id, body = {}) => {
    const payload = await submitMarginRule(id, body);
    reload();
    return payload.data;
  }, [reload]);

  const remove = useCallback(async id => {
    await deleteMarginRule(id);
    reload();
  }, [reload]);

  const bulkImport = useCallback(async file => {
    const result = await bulkImportMarginRules(file);
    reload();
    return result;
  }, [reload]);

  const downloadTemplate = useCallback(async () => {
    const blob = await downloadMarginTemplate();
    saveBlob(blob, 'margin-rules-template.xlsx');
  }, []);

  return { ...list, fetchOne, saveStage, saveTp, submit, remove, bulkImport, downloadTemplate };
}
