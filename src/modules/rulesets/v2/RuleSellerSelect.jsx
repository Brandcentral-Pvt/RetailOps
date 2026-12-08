import React, { useCallback, useId } from 'react';
import { TaskSellerSelect } from '../../tasks/components/TaskWorkspaceUi';
import { useRuleOptionLabels } from './useRuleDetailRead';

export default function RuleSellerSelect({ api, ids, onChange, onDenied, maxCount, disabled }) {
  const inputId = useId();
  const labels = useRuleOptionLabels(api, 'sellers', ids, onDenied);
  const loadSellers = useCallback(async (params, { signal }) => {
    const { sellers, pagination } = await api.sellers({ ...params, signal });
    // The Rulesets directory already limits this response to active Amazon India sellers.
    return { data:{ sellers:sellers.map(row => ({ ...row, marketplace:'amazon.in' })), pagination } };
  }, [api]);
  return <div className="rs7-seller-select">
    <label htmlFor={inputId}>Sellers</label>
    <TaskSellerSelect id={inputId} aria-label="Sellers" placeholder="Search sellers" disabled={disabled}
      value={ids} virtual={false} options={ids.map(id => ({ value:id, label:labels.data?.[id] || id }))}
      loadSellers={loadSellers} onDenied={onDenied} onChange={onChange} maxCount={maxCount}/>
    {labels.error && <p role="alert">Could not load selected seller names. <button type="button" onClick={labels.reload}>Retry</button></p>}
  </div>;
}
