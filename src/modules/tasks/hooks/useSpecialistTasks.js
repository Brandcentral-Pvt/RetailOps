import {useCallback,useEffect,useRef,useState} from 'react';

// Keep status and task-list responses tied to the actual principal, view, and
// page. A response from an abandoned mode must not grant access or show rows.
export default function useSpecialistTasks({api,phase,actorId,mode,allowed,page}){
 const [status,setStatus]=useState(null),[list,setList]=useState(null);
 const sequence=useRef(0);
 const state=status?.actorId===actorId?status.kind:'loading';
 const key=JSON.stringify([actorId,mode,page]);
 const current=list?.key===key?list:null;
 const cancel=useCallback(()=>{sequence.current++;},[]);
 const denied=useCallback(()=>{cancel();setStatus({actorId,kind:'denied'});setList(null);},[actorId,cancel]);
 useEffect(()=>{
  let live=true;
  if(actorId)api[phase+'Status']().then(response=>{
   if(!live)return;
   if(typeof response.data?.enabled!=='boolean')throw Error('Task workspace status could not be verified.');
   setStatus({actorId,kind:response.data.enabled?'ready':'disabled'});
  }).catch(error=>{
   if(live)setStatus({actorId,kind:[401,403].includes(error?.status)?'denied':'error',message:error.message});
  });
  return()=>{live=false;};
 },[api,phase,actorId]);
 const refresh=useCallback(()=>{
  if(state!=='ready'||mode==='management'||!allowed)return;
  const n=++sequence.current;
  return api[phase+'Tasks'](mode,page,25).then(response=>{
   if(n!==sequence.current)return;
   setList({key,rows:response.data?.tasks||[],more:!!response.data?.pagination?.hasMore});
  }).catch(error=>{
   if(n!==sequence.current)return;
   if([401,403].includes(error?.status))denied();
   else setList({key,error:error.message||'Task list unavailable.'});
  });
 },[api,phase,state,mode,allowed,page,key,denied]);
 useEffect(()=>{void refresh();return cancel;},[refresh,cancel]);
 return {state,tasks:state==='ready'&&allowed?current?.rows||[]:[],more:!!current?.more,err:state==='error'?status.message:current?.error||'',refresh,denied};
}
