'use strict';
const requiresRepair=new Set(['RULES_RUN_SCHEMA_UNAVAILABLE','RULES_TASK_SCHEMA_UNAVAILABLE','TASKS_CORE_SCHEMA_UNAVAILABLE','RULES_ALERT_UNAVAILABLE','TASKS_RETIRED']);
function repairCode(error){
  for(let e=error,depth=0;e&&depth<6;e=e.cause,depth++){
    if(e.code==='ELOGIN')return 'RULES_DATABASE_LOGIN_REJECTED';
    if(requiresRepair.has(e.code))return e.code==='TASKS_RETIRED'?'RULES_TASKS_RETIRED':'RULES_STORAGE_REPAIR_REQUIRED';
  }
  return null;
}
// Persisted occurrence attempts survive process restarts. Explicit lease delays
// take precedence, and missed/deadline rules still apply in dispatchStore.
function delay(attempts,random=Math.random){
  const base=30*2**Math.min(4,Math.max(0,(attempts||1)-1));return base+Math.floor(random()*base/4);
}
module.exports={repairCode,delay};
