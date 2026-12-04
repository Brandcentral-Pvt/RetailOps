import {createContext,useContext,useLayoutEffect,useRef} from 'react';
export const TaskDetailContext=createContext(null);
export function useTaskDetail(){return useContext(TaskDetailContext);}
export function useTaskDetailLock(active,kind='command'){
 const register=useTaskDetail()?.registerLock;
 const token=useRef(Symbol('task-detail-lock'));
 useLayoutEffect(()=>{
  if(!register||!active)return;
  register(token.current,kind);
  return()=>register(token.current,null);
 },[active,register,kind]);
}
