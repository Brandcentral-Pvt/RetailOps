import React,{useEffect} from 'react';
import {Navigate,useSearchParams} from 'react-router-dom';
import {useHeader} from '../../../contexts/HeaderContext';
import OperationalR14Console from '../components/OperationalR14Console';
import CanonicalTemplateLibrary from '../components/canonical/CanonicalTemplateLibrary';
import CanonicalTemplateEditor from '../components/canonical/CanonicalTemplateEditor';
const meta={employee:['My Tasks','Work assigned to your seller portfolio'],management:['Operations Center','Operational workload and exceptions'],review:['Review Queue','Independent review and corrective actions'],reports:['Task Reports','Operational performance and completion'],templates:['Task Templates','Amazon workflow definitions and policy']};
function Workspace({mode}){
 const [params]=useSearchParams();const {setPageMeta}=useHeader();
 useEffect(()=>{const [title,subtitle]=meta[mode];setPageMeta({title,subtitle,breadcrumbs:[{label:'Workspace'},{label:'Tasks'},{label:title}]});if(mode==='employee')try{sessionStorage.setItem('landing.myday','1');}catch{}},[mode,setPageMeta]);
 const taskId=params.get('task')||params.get('taskId')||params.get('id');
 if(params.get('taskSystem')==='existing'&&taskId&&mode!=='templates')return <Navigate replace to={'/tasks/archive?task='+encodeURIComponent(taskId)}/>;
 if(mode==='templates')return params.get('new')==='1'&&params.get('profile')?<CanonicalTemplateEditor key={params.get('profile')} initialProfileKey={params.get('profile')}/>:<CanonicalTemplateLibrary clean/>;
 return <OperationalR14Console mode={mode==='reports'?'management':mode} compact={mode==='employee'} clean/>;
}
export function CleanMyDay(){return <Workspace mode="employee"/>;}
export function CleanOperations(){return <Workspace mode="management"/>;}
export function CleanReviews(){return <Workspace mode="review"/>;}
export function CleanReports(){return <Workspace mode="reports"/>;}
export function CleanTemplates(){return <Workspace mode="templates"/>;}
