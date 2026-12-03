import './buyBoxR5Entry.css';
import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {ClipboardList,MessagesSquare,ArrowUpRight} from 'lucide-react';
import tasksApi from '../services/tasksApi';

// Two specialized task views underneath the existing five Tasks destinations.
// Neither entry implies live platform messaging or provider-case closure.
export default function R8CoordinationEntry({mode='employee'}){
 const [enabled,setEnabled]=useState(false);
 useEffect(()=>{
   let active=true;const controller=new AbortController();
   tasksApi.r8Status({signal:controller.signal}).then(r=>{
     if(active)setEnabled(r.data?.enabled===true);
   }).catch(()=>{if(active)setEnabled(false);});
   return()=>{active=false;controller.abort();};
 },[]);
 if(!enabled)return null;
 const rows=[
   {url:'/tasks/support-cases?mode='+mode,Icon:ClipboardList,name:'Support cases and follow-ups',
     description:mode==='review'?'Review documented case follow-up without closing the business issue':
       mode==='management'?'Publish support policy and assign seller case review work':
       'Link real provider cases, capture replies, pending follow-ups and reopen requests'},
   {url:'/tasks/seller-communications?mode='+mode,Icon:MessagesSquare,
     name:'Seller communication inbox',
     description:mode==='review'?'Review actual response and commitment evidence, not delivery claims':
       mode==='management'?'Approve channel clocks and assign authorized seller query work':
       'Log seller queries, channel response targets, conversations and follow-ups'}
 ];
 return <div className="r8-entries" style={{display:'grid',gap:9}}>
   {rows.map(({url,Icon,name,description})=><div key={url} className="r5-entry">
     <span className="r5-entry-icon"><Icon size={17}/></span>
     <div><strong>{name}</strong><p>{description}</p></div>
     <Link to={url}>Open <ArrowUpRight size={14}/></Link>
   </div>)}
 </div>;
}
