import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {PackageSearch,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';

// Subordinate route under existing five Tasks tabs. Never advertise
// unapproved R6 execution or leak current seller portfolios in this entry.
export default function OosR6Entry({mode='employee'}){
  const [enabled,setEnabled]=useState(false);
  useEffect(()=>{
    let active=true;const controller=new AbortController();
    tasksApi.r6Status({signal:controller.signal}).then(r=>{
      if(active)setEnabled(r.data?.enabled===true);
    }).catch(()=>{if(active)setEnabled(false);});
    return()=>{active=false;controller.abort();};
  },[]);
  if(!enabled)return null;
  const description=mode==='employee'?
    'Investigate assigned out-of-stock incidents and record replenishment follow-ups':
    mode==='review'?'Independently review submitted OOS investigations without certifying stock':
      'Publish reviewed OOS policy and assign existing open incidents';
  return <div className="r5-entry">
    <span className="r5-entry-icon"><PackageSearch size={17}/></span>
    <div><strong>OOS replenishment</strong><p>{description}</p></div>
    <Link to={'/tasks/oos-replenishment?mode='+mode}>Open <ArrowUpRight size={14}/></Link>
  </div>;
}
