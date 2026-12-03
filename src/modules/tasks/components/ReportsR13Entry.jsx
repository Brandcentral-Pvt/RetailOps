import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {ClipboardList,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';
export default function ReportsR13Entry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let alive=true;const controller=new AbortController();
   tasksApi.r13Status({signal:controller.signal}).then(r=>{
     if(alive)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(alive)setEnabled(false);});
   return()=>{alive=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const desc=mode==='review'?
   'Review exact sealed report evidence and seller share packages':
   mode==='management'?
   'Publish variant policies and review brand distribution destinations':
   'Compose daily sales and advertising reports, record wallet and delivery evidence';
 return <div className="r5-entry">
   <span className="r5-entry-icon"><ClipboardList size={17}/></span>
   <div><strong>Daily business reports & Ads wallet</strong><p>{desc}</p></div>
   <Link to={'/tasks/daily-business-reports?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
 </div>;
}
