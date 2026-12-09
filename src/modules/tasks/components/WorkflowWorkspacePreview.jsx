import {lazy,Suspense} from 'react';
import {Alert,Space,Spin} from 'antd';
import {Eye} from 'lucide-react';
import {Link,useLocation,useSearchParams} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {demoDirectoryUrl,demoMode,workflowDemoUrl,workspaceDemoSelection} from '../utils/workflowDemoCatalog.mjs';
import './workflowDemo.css';

const WorkflowDemoPreview=lazy(()=>import('./WorkflowDemoPreview'));

// The preview branch never mounts the specialist live workspace. Even a
// bookmarked preview with a live task ID cannot send that ID to the renderer.
export default function WorkflowWorkspacePreview({children}){
 const {hasPermission}=useAuth();
 const location=useLocation(),[params]=useSearchParams();
 const path=location.pathname.replace(/\/$/,'');
 const {available,selected,invalid}=workspaceDemoSelection(path,params,hasPermission);
 if(invalid)return <section className="workflow-demo-entry" aria-label="Preview unavailable">
   <Alert showIcon type="warning" message="Workflow preview unavailable" description="Select an authorized workflow and its exact demo variant."/>
   <Link to={demoDirectoryUrl}>Back to workflow directory</Link>
 </section>;
 if(selected){
   const mode=demoMode(selected,params.get('mode'),hasPermission);
   const liveUrl=selected.path+'?'+new URLSearchParams({mode}).toString();
   return <Suspense fallback={<p role="status"><Spin size="small"/> Loading demo work area…</p>}>
     <WorkflowDemoPreview key={selected.key} profile={selected} liveUrl={liveUrl}/>
   </Suspense>;
 }
 // Never insert preview controls into a live task detail or its unsaved work.
 if(!available.length||params.has('task')||params.has('taskId'))return children;
 return <>
   <section className="workflow-demo-entry" aria-label="Workflow previews">
     <div><strong>Work area preview</strong><p>Explore sample work before opening an assigned task.</p></div>
     <Space wrap>{available.map(p=><Link key={p.key} className="workflow-demo-link" to={workflowDemoUrl(p.key,demoMode(p,params.get('mode'),hasPermission))}>
       <Eye size={15} aria-hidden="true"/>{available.length===1?'Preview work area':'Preview '+p.title}
     </Link>)}</Space>
   </section>
   {children}
 </>;
}
