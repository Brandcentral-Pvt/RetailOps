// Coalesce bursts of socket invalidation messages; do not cancel an
// already-running query. Pending keys are bounded by the caller's allowlist.
export function createDashboardInvalidator({invalidate,delay=3000,schedule=setTimeout,cancel=clearTimeout}){
 const pending=new Map();
 let timer=null,disposed=false;
 function flush(){
  if(disposed)return;
  if(timer!==null){cancel(timer);timer=null;}
  const keys=[...pending.values()];pending.clear();
  for(const key of keys)invalidate(key);
 }
 return {
  add(key){if(disposed||!Array.isArray(key)||!key.length)return;pending.set(JSON.stringify(key),key);if(timer===null)timer=schedule(flush,delay);},
  flush,
  dispose(){disposed=true;if(timer!==null)cancel(timer);timer=null;pending.clear();}
 };
}
export const FINANCIAL_KEYS=[['dashboard','scoped'],['dashboard','products'],['targets','dashboard']];
export const REALTIME_KEYS={
 dataUpdate:FINANCIAL_KEYS,
 asinUpdated:[['asins'],['asinTable'],['dashboard','operations'],...FINANCIAL_KEYS],
 sellerSynced:[['sellers'],['dashboard','options'],['dashboard','pipeline'],['dashboard','operations'],...FINANCIAL_KEYS],
 targetReached:[['goals'],['targets','dashboard']],
 alerts:[['alerts','dashboard'],['dashboard','operations']],
 taskUpdated:[['tasks','dashboard'],['task-stats'],['dashboard','operations']]
};
