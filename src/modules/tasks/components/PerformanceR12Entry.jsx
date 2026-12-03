import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {ClipboardList,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';
export default function PerformanceR12Entry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let alive=true;const controller=new AbortController();
   tasksApi.r12Status({signal:controller.signal}).then(r=>{
     if(alive)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(alive)setEnabled(false);});
   return()=>{alive=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const desc=mode==='review'?
   'Review sealed source periods, coverage and accountable performance findings':
   mode==='management'?
   'Review source policies and assign seller portfolio monitoring':
   'Monitor contribution cohorts, sales, advertising, targets and existing issues';
 return <div className="r5-entry">
   <span className="r5-entry-icon"><ClipboardList size={17}/></span>
   <div><strong>GMS analysis & Top ASIN monitoring</strong><p>{desc}</p></div>
   <Link to={'/tasks/performance-monitoring?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
 </div>;
}
