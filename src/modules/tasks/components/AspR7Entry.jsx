import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {Scale,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';

// Only a subordinate link. There are still five canonical Tasks main tabs.
export default function AspR7Entry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let live=true;const controller=new AbortController();
   tasksApi.r7Status({signal:controller.signal}).then(r=>{
     if(live)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(live)setEnabled(false);});
   return()=>{live=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const desc=mode==='employee'?
   'Compare source ASP against effective approved INR prices, prepare disputes and recheck corrections':
   mode==='review'?'Independently approve or return source-backed price dispute rows':
   'Publish price policy, import approved Accounting Central snapshots and assign sellers';
 return <div className="r5-entry"><span className="r5-entry-icon"><Scale size={17}/></span>
   <div><strong>ASP price reconciliation</strong><p>{desc}</p></div>
   <Link to={'/tasks/asp?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
 </div>;
}