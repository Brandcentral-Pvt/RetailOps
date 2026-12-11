const counters=['total','approved','attention','manual','stopped','active','paused','scheduled','postSync','running','due','failed'];
// Older deployed workers omit the additional counts and mutation fences.
// Never invent zero counts or infer a revision from a visible rule state.
export function operationsContractCurrent(data){
  return Boolean(data&&Array.isArray(data.rules)&&counters.every(key=>Number.isSafeInteger(data.summary?.[key])&&data.summary[key]>=0)&&
    data.rules.every(row=>Number.isSafeInteger(row.revision)&&row.revision>0&&Object.hasOwn(row,'stopGeneration')&&Object.hasOwn(row,'draftVersion')));
}
