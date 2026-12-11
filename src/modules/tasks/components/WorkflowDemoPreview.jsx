import {Suspense,useCallback,useMemo,useState} from 'react';
import {Alert,Button,Card,Space,Spin,Tag,Typography} from 'antd';
import {ArrowLeft,Eye,RotateCcw} from 'lucide-react';
import {Link,useNavigate} from 'react-router-dom';
import {demoDirectoryUrl} from '../utils/workflowDemoCatalog.mjs';
import {workflowDemo} from '../utils/workflowDemoFixtures.mjs';
import {demoTaskId} from '../utils/workflowDemoData.mjs';
import {makeWorkflowDemoApi} from '../utils/workflowDemoApi.mjs';
import {WorkflowApiContext} from './workflowApiContext';
import {TASK_WORK_RENDERERS} from './taskWorkRenderers';
import './workflowDemo.css';

function DemoSession({profile,onBack}){
 const [api]=useState(()=>makeWorkflowDemoApi(profile.key));
 const context=useMemo(()=>({api}),[api]);
 const [denied,setDenied]=useState(false);
 const onDenied=useCallback(()=>setDenied(true),[]);
 const Work=TASK_WORK_RENDERERS[profile.key];
 if(denied||!Work)return <Alert type="error" showIcon message="Demo work area unavailable"/>;
 return <WorkflowApiContext.Provider value={context}>
   <Suspense fallback={<div role="status"><Spin size="small"/> Loading actual workflow work area…</div>}>
     <div className="workflow-demo-live-renderer" data-testid="workflow-real-work-area">
       <Work taskId={demoTaskId(profile.key)} mode="employee" profileKey={profile.key} onBack={onBack} onDenied={onDenied}/>
     </div>
   </Suspense>
 </WorkflowApiContext.Provider>;
}
export default function WorkflowDemoPreview({profile,liveUrl}){
 const demo=workflowDemo(profile.key);
 const [session,setSession]=useState(0);
 const navigate=useNavigate();
 const back=useCallback(()=>navigate(demoDirectoryUrl),[navigate]);
 if(!demo)return <Alert type="error" showIcon message="Sample work area not available"/>;
 return <main className="workflow-demo" data-testid="workflow-demo-preview">
   <div className="workflow-demo-top"><Link to={demoDirectoryUrl}><ArrowLeft size={16} aria-hidden="true"/> Workflow directory</Link>
     <Space wrap><Tag color="gold">DEMO DATA</Tag><Button size="small" icon={<RotateCcw size={14}/>} onClick={()=>setSession(n=>n+1)}>Reset demo</Button><Link className="workflow-demo-link" to={liveUrl}>Open live workspace</Link></Space>
   </div>
   <Alert showIcon type="info" message="Actual work area preview · synthetic data"
     description="This is the same employee work area used by assigned tasks. Practice filters, record inspection and supported work updates using sample data only. Updates stay in memory and reset when leaving or resetting. Live submissions, approvals, provider checks, uploads and deliveries are not performed. Do not enter real customer or seller data."/>
   <Card size="small" className="workflow-demo-header">
     <Typography.Text type="secondary">{profile.sourceTaskId} · {profile.priority} · Sample task</Typography.Text>
     <h1>{profile.title}</h1><p>{demo.brief}</p>
     <details className="workflow-demo-practice"><summary>How to work through this sample</summary><ol>{demo.areas.map(area=><li key={area.title}><strong>{area.title}:</strong> {area.instructions}</li>)}</ol></details>
     <div className="workflow-demo-session-meta"><span>Employee: <strong>Demo Brand Manager</strong></span><span>Reviewer: <strong>Demo Supervisor</strong></span><Tag>Employee work preview</Tag></div>
   </Card>
   <DemoSession key={profile.key+':'+session} profile={profile} onBack={back}/>
   <Card size="small" title="What the reviewer checks"><p>{demo.review}</p></Card>
   <div className="workflow-demo-foot"><Eye size={15} aria-hidden="true"/> Demo session only. No changes reach production records.</div>
 </main>;
}
