import {useCallback,useEffect,useState} from 'react';

const STAGES={products:1,targets:2,operations:4};
const schedule=[['products','ops-products',300],['targets','ops-sales',750],['operations','ops-operations',1200]] as const;

/**
 * Fetch overview immediately. Secondary reads start when their section
 * approaches the viewport, with a bounded idle fallback so useful insights
 * still become available without a scroll. Every new authorized reporting
 * key gets a new schedule; old timers cannot enable requests for a new key.
 */
export function useDashboardStages(key:string|null){
 const [state,setState]=useState({key:'',mask:0});
 const activate=useCallback((bits=7)=>{
  if(!key)return;
  setState(prev=>({key,mask:(prev.key===key?prev.mask:0)|bits}));
 },[key]);
 useEffect(()=>{
  if(!key)return;
  let active=true;
  const timers=schedule.map(([name,,delay])=>window.setTimeout(()=>{if(active)activate(STAGES[name]);},delay));
  let observer:IntersectionObserver|undefined;
  if(typeof IntersectionObserver!=='undefined'){
   const sections=new Map<Element,number>();
   for(const [name,id] of schedule){const el=document.getElementById(id);if(el)sections.set(el,STAGES[name]);}
   observer=new IntersectionObserver(entries=>{
    if(!active)return;
    let bits=0;
    for(const entry of entries)if(entry.isIntersecting){bits|=sections.get(entry.target)||0;observer?.unobserve(entry.target);}
    if(bits)activate(bits);
   },{rootMargin:'200px'});
   for(const el of sections.keys())observer.observe(el);
  }
  return ()=>{active=false;timers.forEach(id=>clearTimeout(id));observer?.disconnect();};
 },[key,activate]);
 const mask=state.key===key?state.mask:0;
 return {products:Boolean(mask&STAGES.products),targets:Boolean(mask&STAGES.targets),operations:Boolean(mask&STAGES.operations),activate};
}
