'use strict';
const {performance}=require('node:perf_hooks');
const LIMIT_MS=95000;
const timeout=()=>Object.assign(new Error('Rule execution exceeded its transaction time budget.'),{
  status:503,code:'RULES_RUN_TIMEOUT',
});

// Cancel an active SQL request and await its settlement before rollback.
// Never race a transaction promise and leave writes running in the background.
async function withExecutionBudget(tx,work,{timeoutMs=LIMIT_MS,clock=()=>performance.now()}={}) {
  const deadline=clock()+timeoutMs;
  let elapsed=false,active=null;
  function check(){if(elapsed||clock()>=deadline)throw timeout();}
  const timer=setTimeout(()=>{
    elapsed=true;
    try{active?.cancel();}catch{/* The request may already have settled. */}
  },timeoutMs);
  const own=Object.getOwnPropertyDescriptor(tx,'request');
  const original=tx.request;
  try{
    if(typeof original==='function'){
      tx.request=function(...args){
        check();
        const req=original.apply(this,args);
        for(const method of ['query','execute','bulk','batch']){
          if(typeof req[method]!=='function')continue;
          const run=req[method].bind(req);
          req[method]=async(...params)=>{
            check();active=req;
            try{const result=await run(...params);check();return result;}
            catch(err){if(elapsed||clock()>=deadline)throw timeout();throw err;}
            finally{if(active===req)active=null;}
          };
        }
        return req;
      };
    }
    // Preserve the transaction object (including its request factory and
    // identity used by task admission). The deadline checker is supplemental.
    const result=await work(tx,check);
    check();
    return result;
  }finally{
    clearTimeout(timer);
    if(typeof original==='function'){
      if(own)Object.defineProperty(tx,'request',own);
      else delete tx.request;
    }
  }
}
module.exports={LIMIT_MS,withExecutionBudget};
