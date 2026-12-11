const PREFIXES=["core","r4","r5/buy-box","r6/oos-work","r7/asp","r8/coordination","r9/df","r10/po","r11/listing","r12/performance","r13/reports","r14/operations","sellers"];
export function isCanonicalPath(path){
  const pathname=path.split('?')[0];
  return PREFIXES.some(prefix=>pathname==='/pems/'+prefix||pathname.startsWith('/pems/'+prefix+'/')) || pathname.startsWith('/tasks-workspace/');
}
export function workspacePath(path){return path.startsWith('/pems/')&&isCanonicalPath(path)?path.replace('/pems/','/tasks-workspace/'):path;}
export function responsePayload(path,response,payload){
  const canonical=isCanonicalPath(path);
  if(!response.ok||payload?.success===false){const error=new Error(typeof payload?.error==='string'?payload.error:typeof payload?.message==='string'?payload.message:'Request failed ('+response.status+')');error.status=response.status;error.code=payload?.code;error.payload=payload;throw error;}
  if(canonical&&(!payload||payload.success!==true||!Object.hasOwn(payload,'data'))){const error=new Error('Invalid task API response.');error.status=502;error.code='TASKS_INVALID_RESPONSE';throw error;}
  return payload;
}

// Bound interactive reads, including response body parsing. Navigation
// cancellation differs from timeout, which must leave the loading state.
export async function withReadDeadline(work,{signal,timeoutMs=25000,timeoutError}={}){
  if(signal?.aborted)throw signal.reason??new Error('Request cancelled.');
  const controller=new AbortController();
  const cancel=()=>controller.abort(signal?.reason);
  signal?.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(()=>controller.abort(timeoutError?timeoutError():Object.assign(new Error(
    'Task data is taking too long to load. Another operation may be using the database. Please retry.'),{status:503,code:'TASKS_READ_TIMEOUT'})),timeoutMs);
  let onAbort;
  try{
    const cancelled=new Promise((_,reject)=>{
      onAbort=()=>reject(controller.signal.reason);
      controller.signal.addEventListener('abort',onAbort,{once:true});
      if(controller.signal.aborted)onAbort();
    });
    return await Promise.race([cancelled,Promise.resolve().then(()=>{
      if(controller.signal.aborted)throw controller.signal.reason;
      return work(controller.signal);
    })]);
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
    controller.signal.removeEventListener('abort',onAbort);
  }
}
