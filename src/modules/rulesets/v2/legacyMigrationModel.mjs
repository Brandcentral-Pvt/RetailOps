export const MIGRATION_FILTERS = [
  ['ALL','All legacy rules','total'],
  ['PENDING','Not migrated','pending'],
  ['ACTIVE','Active legacy rules','active'],
  ['PAUSED','Paused legacy rules','paused'],
  ['MIGRATED','Migrated','migrated'],
];

export function migrationFilters(params) {
  const state=params.get('legacyState') || 'ALL';
  const search=(params.get('legacySearch') || '').replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,100);
  return {search,state:MIGRATION_FILTERS.some(([value])=>value===state)?state:'ALL'};
}

export function migrationLink(page=1,id,{search='',state='ALL'}={}) {
  const query=new URLSearchParams({view:'legacy-migration'});
  if(page>1)query.set('page',String(page));
  if(search)query.set('legacySearch',search);
  if(state!=='ALL')query.set('legacyState',state);
  if(id)query.set('legacy',id);
  return '?'+query.toString();
}

export function differenceCount(comparison) {
  return ['legacyOnly','v2Only','scopeOnlyLegacy','scopeOnlyV2'].reduce((sum,key)=>sum+(Number(comparison[key])||0),0);
}

export function executionLabel(rule) {
  return rule.status==='MIGRATED'?'Retired':rule.isActive?'Active':'Paused';
}

// Executions update counters and timestamps. They are not definition edits,
// and must not discard a confirmed comparison or an uncertain apply receipt.
export function migrationReviewKey(rule,actions) {
  const definition=rule.definitionFingerprint || [
    rule.name,rule.sellerId,rule.sellerIds,rule.isActive,rule.isAutomated,rule.runFrequency,rule.runTime,
    rule.legacyActions,rule.mappedCondition,rule.reasons,rule.warnings,rule.config,
  ];
  return JSON.stringify([rule.id,definition,rule.status,rule.targetRuleId,actions]);
}
