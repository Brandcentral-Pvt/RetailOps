import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {ClipboardList,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';
export default function PoR10Entry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let alive=true;const controller=new AbortController();
   tasksApi.r10Status({signal:controller.signal}).then(r=>{
     if(alive)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(alive)setEnabled(false);});
   return()=>{alive=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const desc=mode==='review'?
   'Review reconciled PO lines or owned follow-ups':
   mode==='management'?
   'Publish reviewed PO policy and assign seller purchase orders':
   'Validate PO lines, record seller acceptance, disputes and Accounts handoff';
 return <div className="r5-entry">
   <span className="r5-entry-icon"><ClipboardList size={17}/></span>
   <div><strong>Purchase order lifecycle</strong><p>{desc}</p></div>
   <Link to={'/tasks/purchase-orders?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
 </div>;
}
