import React,{lazy,Suspense,useEffect} from 'react';
import {Navigate,useSearchParams} from 'react-router-dom';
import {useHeader} from '../../../contexts/HeaderContext';
import CleanTaskOperations from '../components/CleanTaskOperations';
import {historicalTaskLocation} from '../utils/retiredNavigation.mjs';
const CanonicalTemplateLibrary=lazy(()=>import('../components/canonical/CanonicalTemplateLibrary'));
const CanonicalTemplateEditor=lazy(()=>import('../components/canonical/CanonicalTemplateEditor'));
const meta={employee:['My Tasks','Work assigned to your seller portfolio'],management:['Operations Center','Operational workload and exceptions'],review:['Review Queue','Independent review and corrective actions'],reports:['Task Reports','Operational performance and completion'],templates:['Task Templates','Amazon workflow definitions and policy']};
function Workspace({mode}){
 const [params]=useSearchParams();const {setPageMeta}=useHeader();
 useEffect(()=>{const [title,subtitle]=meta[mode];setPageMeta({title,subtitle,breadcrumbs:[{label:'Workspace'},{label:'Tasks'},{label:title}]});if(mode==='employee')try{sessionStorage.setItem('landing.myday','1');}catch{/* Session storage can be unavailable; navigation still works. */}},[mode,setPageMeta]);
 const history=historicalTaskLocation(params);
 if(history&&mode!=='templates')return <Navigate replace to={history}/>;
 if(mode==='templates')return <Suspense fallback={<p role="status">Loading task templates…</p>}>{params.get('new')==='1'&&params.get('profile')?<CanonicalTemplateEditor key={params.get('profile')} initialProfileKey={params.get('profile')}/>:<CanonicalTemplateLibrary/>}</Suspense>;
 return <CleanTaskOperations key={mode} view={mode}/>;
}
export function CleanMyDay(){return <Workspace mode="employee"/>;}
export function CleanOperations(){return <Workspace mode="management"/>;}
export function CleanReviews(){return <Workspace mode="review"/>;}
export function CleanReports(){return <Workspace mode="reports"/>;}
export function CleanTemplates(){return <Workspace mode="templates"/>;}
