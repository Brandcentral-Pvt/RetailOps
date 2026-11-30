'use strict';
const {AdsScopeError}=require('./adsCanonicalScope');
const boundedInt=(value,fallback,min,max)=>{const n=Number(value);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;};
const cancelled=()=>Object.assign(Error('Dashboard request cancelled'),{code:'ECANCEL'});
const busy=()=>new AdsScopeError('dashboard_busy','Dashboard reporting is busy. Retry shortly.',429);
// Per-process admission control. SQL work is never released early merely
// because the HTTP client timed out: the slot lasts until SQL has settled.
function createAdmission({limit=4,maxQueued=16,waitMs=5000}={}){
 let active=0;
 const queue=[];
 function acquire(signal){
  if(signal?.aborted)return Promise.reject(cancelled());
  if(active<limit){active++;return Promise.resolve(release);}
  if(queue.length>=maxQueued)return Promise.reject(busy());
  return new Promise((resolve,reject)=>{
   const entry={resolve,signal};
   const cleanup=()=>{clearTimeout(entry.timer);signal?.removeEventListener('abort',entry.cancel);};
   entry.cleanup=cleanup;
   const drop=error=>{const i=queue.indexOf(entry);if(i<0)return;queue.splice(i,1);cleanup();reject(error);};
   entry.cancel=()=>drop(cancelled());
   entry.timer=setTimeout(()=>drop(busy()),waitMs);
   signal?.addEventListener('abort',entry.cancel,{once:true});
   queue.push(entry);
  });
 }
 function release(){
  const next=queue.shift();
  if(next){next.cleanup();next.resolve(release);}else active--;
 }
 return {
  async run(work,signal){const done=await acquire(signal);try{if(signal?.aborted)throw cancelled();return await work();}finally{done();}},
  stats:()=>({active,queued:queue.length,limit})
 };
}
const admission=createAdmission({limit:boundedInt(process.env.DASHBOARD_SQL_CONCURRENCY,4,1,16),maxQueued:boundedInt(process.env.DASHBOARD_SQL_QUEUE_LIMIT,16,0,100)});
async function queryWithDeadline(request,query,signal,timeoutMs=35000){
 if(signal?.aborted)throw cancelled();
 let expired=false;
 const cancel=()=>{try{request.cancel?.();}catch{}};
 const timer=setTimeout(()=>{expired=true;cancel();},timeoutMs);
 timer.unref?.();
 signal?.addEventListener('abort',cancel,{once:true});
 try{
  const r=await request.query(query);
  if(expired)throw Object.assign(Error('Dashboard SQL deadline exceeded'),{code:'ETIMEOUT'});
  if(signal?.aborted)throw cancelled();
  return r;
 }catch(e){if(expired)throw Object.assign(Error('Dashboard SQL deadline exceeded'),{code:'ETIMEOUT'});throw e;}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
module.exports={createAdmission,admission,queryWithDeadline};
