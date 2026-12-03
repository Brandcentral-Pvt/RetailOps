import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {ClipboardList,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';
export default function ListingR11Entry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let alive=true;const controller=new AbortController();
   tasksApi.r11Status({signal:controller.signal}).then(r=>{
     if(alive)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(alive)setEnabled(false);});
   return()=>{alive=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const desc=mode==='review'?
   'Approve exact content diffs and review observed listing outcomes':
   mode==='management'?
   'Publish listing policy and assign manual or bulk optimization':
   'Compare current and proposed content, record processing and later verification';
 return <div className="r5-entry">
   <span className="r5-entry-icon"><ClipboardList size={17}/></span>
   <div><strong>Catalogue & listing optimization</strong><p>{desc}</p></div>
   <Link to={'/tasks/listing-optimization?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
 </div>;
}
