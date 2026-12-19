import React,{useEffect,useState} from 'react';
import {Alert,Button,Input,Pagination,Select,Space} from 'antd';
import tasksApi from '../services/tasksApi';
export default function TaskTeamSelect({value,onChange,disabled,onDenied}){
 const [search,setSearch]=useState(''),[page,setPage]=useState(1),[result,setResult]=useState(null),[attempt,setAttempt]=useState(0),[known,setKnown]=useState(null);
 const key=JSON.stringify([search,page,attempt]),current=result?.key===key?result:null;
 const rows=current?.rows||[],total=current?.total||0,loading=!current,error=current?.error||'';
 useEffect(()=>{let live=true;const c=new AbortController();
  tasksApi.r25Teams({page,limit:25,search},{signal:c.signal}).then(r=>{if(live)setResult({key,rows:r.data.teams||[],total:r.data.pagination?.total||0});}).catch(e=>{if(live&&!c.signal.aborted){setResult({key,error:e.message});if([401,403].includes(e.status))onDenied?.();}});
  return()=>{live=false;c.abort();};
 },[search,page,key,onDenied]);
 const options=rows.map(r=>({value:r.id,label:r.name}));
 if(value&&known?.value===value&&!options.some(r=>r.value===value))options.unshift(known);
 return <div style={{display:'grid',gap:8}}><Input.Search disabled={disabled} placeholder="Search teams or departments" maxLength={100} onSearch={v=>{setPage(1);setSearch(v);}}/>
  <Select aria-label="Internal team" disabled={disabled||loading} loading={loading} value={value||undefined} placeholder="Select the responsible team" options={options} onChange={v=>{setKnown(options.find(r=>r.value===v));onChange(v);}}/>
  <Pagination size="small" current={page} total={total} pageSize={25} showSizeChanger={false} onChange={setPage} disabled={disabled}/>
  {error&&<Alert type="error" message={error} action={<Button size="small" onClick={()=>setAttempt(x=>x+1)}>Retry</Button>}/>}</div>;
}
