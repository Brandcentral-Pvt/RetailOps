'use strict';

// Drivers, task contracts and schema checks can wrap the actual SQL error.
// Inspect the bounded error chain, but never return SQL text or credentials.
function errorFacts(error) {
  const seen=new Set(),queue=[error],codes=[],numbers=[];
  while(queue.length&&seen.size<24){
    const e=queue.shift();
    if(!e||typeof e!=='object'||seen.has(e))continue;
    seen.add(e);
    if(typeof e.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.code))codes.push(e.code);
    if(Number.isSafeInteger(e.number))numbers.push(e.number);
    queue.push(e.cause,e.originalError,e.info);
    if(Array.isArray(e.precedingErrors))queue.push(...e.precedingErrors.slice(0,12));
  }
  return {codes:[...new Set(codes)],numbers:[...new Set(numbers)]};
}
function technicalFailure(error) {
  const {codes,numbers}=errorFacts(error);
  const has=(...values)=>values.some(v=>codes.includes(v));
  const retry=code=>({code,retryable:true});
  if(has('RULES_RUN_TIMEOUT'))return retry('RULES_RUN_TIMEOUT');
  if(numbers.includes(1205))return retry('RULES_DATABASE_DEADLOCK');
  if(numbers.includes(1222)||has('TASKS_READ_BUSY'))return retry('RULES_DATABASE_LOCK_TIMEOUT');
  if(has('ETIMEOUT'))return retry('RULES_QUERY_TIMEOUT');
  if(has('ELOGIN','EINSTLOOKUP','ESOCKET','ECONNCLOSED','ENOTOPEN','ECONNRESET','ECONNREFUSED'))return retry('RULES_DATABASE_CONNECTION_UNAVAILABLE');
  if(has('RULES_RUN_SCHEMA_UNAVAILABLE','RULES_TASK_SCHEMA_UNAVAILABLE','TASKS_CORE_SCHEMA_UNAVAILABLE',
      'TASKS_R5_SCHEMA_UNAVAILABLE','TASKS_R5_AFFECTED_SCHEMA_UNAVAILABLE','TASKS_SCOPE_SCHEMA_UNAVAILABLE'))
    return retry('RULES_SCHEMA_UNAVAILABLE');
  if(has('TASKS_CONTROL_UNAVAILABLE'))return retry('RULES_TASK_RUNTIME_UNAVAILABLE');
  return null;
}
module.exports={errorFacts,technicalFailure};
