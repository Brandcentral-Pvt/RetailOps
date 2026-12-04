// Preserve explicit old task identities, never reinterpret them as canonical
// tasks. An old template link goes through the server identity resolver.
export function historicalTaskLocation(params){
 const system=params.get('taskSystem');
 if(!['existing','versioned'].includes(system))return null;
 const id=params.get('task')||params.get('taskId')||params.get('id')||params.get('instanceId');
 if(id)return '/tasks/archive?task='+encodeURIComponent(id);
 return null;
}
