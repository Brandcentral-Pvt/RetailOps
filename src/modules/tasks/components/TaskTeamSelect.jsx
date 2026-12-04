import React,{useEffect,useState} from 'react';
import {Alert,Button,Input,Pagination,Select,Space} from 'antd';
import tasksApi from '../services/tasksApi';
export default function TaskTeamSelect({value,onChange,disabled,onDenied}){
 const [search,setSearch]=useState(''),[page,setPage]=useState(1),[rows,setRows]=useState([]),[total,setTotal]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[known,setKnown]=useState(null);
 useEffect(()=>{let live=true;const c=new AbortController();setLoading(true);setRows([]);setError('');
  tasksApi.r25Teams({page,limit:25,search},{signal:c.signal}).then(r=>{if(live){setRows(r.data.teams||[]);setTotal(r.data.pagination?.total||0);}}).catch(e=>{if(live&&!c.signal.aborted){setError(e.message);if([401,403].includes(e.status))onDenied?.();}}).finally(()=>{if(live)setLoading(false);});
  return()=>{live=false;c.abort();};
 },[search,page,attempt,onDenied]);
 const options=rows.map(r=>({value:r.id,label:r.name}));
 if(value&&known?.value===value&&!options.some(r=>r.value===value))options.unshift(known);
 return <div style={{display:'grid',gap:8}}><Input.Search disabled={disabled} placeholder="Search teams or departments" maxLength={100} onSearch={v=>{setPage(1);setSearch(v);}}/>
  <Select aria-label="Internal team" disabled={disabled||loading} loading={loading} value={value||undefined} placeholder="Select the responsible team" options={options} onChange={v=>{setKnown(options.find(r=>r.value===v));onChange(v);}}/>
  <Pagination size="small" current={page} total={total} pageSize={25} showSizeChanger={false} onChange={setPage} disabled={disabled}/>
  {error&&<Alert type="error" message={error} action={<Button size="small" onClick={()=>setAttempt(x=>x+1)}>Retry</Button>}/>}</div>;
}
