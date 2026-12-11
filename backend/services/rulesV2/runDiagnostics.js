'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {performance}=require('node:perf_hooks');
const current=new AsyncLocalStorage();
const driverCodes=new Set(['ETIMEOUT','ESOCKET','ECONNCLOSED','ENOTOPEN','ECONNRESET','ECONNREFUSED','ELOGIN','EINSTLOOKUP','ECANCEL','EREQUEST','EABORT']);

function diagnostic(error){
  const out={},seen=new Set(),queue=[error];
  while(queue.length && seen.size<12){
    const e=queue.shift();if(!e||seen.has(e))continue;seen.add(e);
    if(driverCodes.has(e.code))out.driverCode??=e.code;
    if(Number.isSafeInteger(e.number))out.sqlNumber??=e.number;
    if(e.name==='TimeoutError')out.waitTimeout=true;
    queue.push(e.cause,e.originalError,e.info,...(Array.isArray(e.precedingErrors)?e.precedingErrors.slice(0,3):[]));
  }
  return out;
}

// Only fixed call-site names enter this map. Aggregate repeated batches instead
// of logging an event per seller. Nested operations report the innermost failure.
async function measure(name,work){
  const state=current.getStore();if(!state)return work();
  const start=performance.now(),entry=state.operations[name]??={count:0,totalMs:0,maxMs:0};entry.count++;
  try{return await work();}catch(e){state.failures.set(e,{operation:name,...diagnostic(e),...state.failures.get(e)});throw e;}
  finally{const ms=Math.round(performance.now()-start);entry.totalMs+=ms;entry.maxMs=Math.max(entry.maxMs,ms);}
}

function trace(logger,identity,work){
  const state={operations:{},failures:new Map()};
  return current.run(state,async()=>{
    let failure;
    try{return await work();}catch(e){
      let at=e;for(let i=0;i<6&&at;i++,at=at.cause){if(state.failures.has(at))failure=state.failures.get(at);}
      failure={...diagnostic(e),...failure};throw e;
    }finally{
      try{logger[failure?'warn':'info']?.('Rulesets transaction diagnostics',{...identity,operations:state.operations,...(failure&&{failure})});}catch{/* telemetry must not change commit semantics */}
    }
  });
}
module.exports={diagnostic,measure,trace};
