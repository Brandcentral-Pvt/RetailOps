import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {ShieldCheck,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';

// A subordinate destination under the existing five Tasks navigation tabs.
// Never show a disabled R5 workflow or data from another user's portfolio.
export default function BuyBoxR5Entry({mode='employee'}){
  const [enabled,setEnabled]=useState(false);
  useEffect(()=>{
    let live=true;const controller=new AbortController();
    tasksApi.r5Status({signal:controller.signal}).then(r=>{
      if(live)setEnabled(r.data?.enabled===true);
    }).catch(()=>{if(live)setEnabled(false);});
    return()=>{live=false;controller.abort();};
  },[]);
  if(!enabled)return null;
  return <div className="r5-entry">
    <span className="r5-entry-icon"><ShieldCheck size={17}/></span>
    <div><strong>Buy Box recovery</strong><p>{mode==='employee'?
      'Investigate seller-specific Featured Offer losses and submit for system verification':
      mode==='review'?'Review submitted investigations and unresolved verification escalations':
      'Publish approved merchant policy and assign monitoring portfolios'}</p></div>
    <Link to={`/tasks/buy-box?mode=${mode}`}>Open <ArrowUpRight size={14}/></Link>
  </div>;
}
