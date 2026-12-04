const PREFIXES=["core","r4","r5/buy-box","r6/oos-work","r7/asp","r8/coordination","r9/df","r10/po","r11/listing","r12/performance","r13/reports","r14/operations","sellers"];
export function isCanonicalPath(path){
  const pathname=path.split('?')[0];
  return PREFIXES.some(prefix=>pathname==='/pems/'+prefix||pathname.startsWith('/pems/'+prefix+'/')) || pathname.startsWith('/tasks-workspace/');
}
export function workspacePath(path,clean){return clean&&path.startsWith('/pems/')&&isCanonicalPath(path)?path.replace('/pems/','/tasks-workspace/'):path;}
export function responsePayload(path,response,payload){
  const canonical=isCanonicalPath(path);
  if(!response.ok||payload?.success===false){const error=new Error(typeof payload?.error==='string'?payload.error:typeof payload?.message==='string'?payload.message:'Request failed ('+response.status+')');error.status=response.status;error.code=payload?.code;error.payload=payload;throw error;}
  if(canonical&&(!payload||payload.success!==true||!Object.hasOwn(payload,'data'))){const error=new Error('Invalid task API response.');error.status=502;error.code='TASKS_INVALID_RESPONSE';throw error;}
  return payload;
}
