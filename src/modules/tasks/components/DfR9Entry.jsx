import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {Truck,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';
export default function DfR9Entry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let alive=true;const controller=new AbortController();
   tasksApi.r9Status({signal:controller.signal}).then(r=>{
     if(alive)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(alive)setEnabled(false);});
   return()=>{alive=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const desc=mode==='review'?
   'Review each DF shipment outcome or an accountable unresolved exception':
   mode==='management'?
   'Publish verified DF cutoff, manifest policy and assign seller order work':
   'Record order source, label batches, printing, packing, RTD, pickup and carrier handover';
 return <div className="r5-entry">
   <span className="r5-entry-icon"><Truck size={17}/></span>
   <div><strong>Direct Fulfilment order management</strong><p>{desc}</p></div>
   <Link to={'/tasks/df-orders?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
 </div>;
}
