import {useState} from 'react';
import {Alert,Button,Card,Input,Select,Space,Tag,Typography} from 'antd';
import {ArrowLeft,ClipboardList,Eye,RotateCcw,Search} from 'lucide-react';
import {Link} from 'react-router-dom';
import {TaskTable} from './TaskWorkspaceUi';
import {demoDirectoryUrl} from '../utils/workflowDemoCatalog.mjs';
import {workflowDemo} from '../utils/workflowDemoFixtures.mjs';
import './taskDetailModal.css';
import './workflowDemo.css';

const colors={Checked:'green','Needs action':'orange',Waiting:'blue',Escalated:'red'};
const stateTag=status=><Tag color={colors[status]||'default'}>{status}</Tag>;

function DemoArea({area}){
 const [search,setSearch]=useState(''),[status,setStatus]=useState('ALL'),[selected,setSelected]=useState(null);
 const options=['ALL',...new Set(area.rows.map(r=>r.status))];
 const filtered=area.rows.filter(r=>(status==='ALL'||r.status===status)&&
   [r.status,...r.cells,r.action,r.evidence].some(value=>String(value).toLowerCase().includes(search.trim().toLowerCase())));
 const record=filtered.find(r=>r.id===selected)||null;
 const columns=area.columns.map((label,i)=>({title:label,key:'field-'+i,width:i===0?175:155,render:(_,r)=>r.cells[i]}));
 columns.push({title:'Status',key:'status',width:135,render:(_,r)=>stateTag(r.status)},
   {title:'Details',key:'details',width:125,render:(_,r)=><Button size="small" onClick={()=>setSelected(r.id)} aria-pressed={selected===r.id} aria-label={'Inspect sample '+(area.rows.indexOf(r)+1)}>Inspect sample</Button>});
 const checked=area.rows.filter(r=>r.status==='Checked').length;
 return <div className="workflow-demo-area">
   <Card size="small" title={area.title}>
     <p className="workflow-demo-description">{area.instructions}</p>
     <div className="workflow-demo-metrics" aria-label="Sample work area counts">
       {[['Sample records',area.rows.length],['Checked',checked],['Needs action',area.rows.filter(r=>r.status==='Needs action').length],
         ['Waiting / escalated',area.rows.filter(r=>['Waiting','Escalated'].includes(r.status)).length]].map(([label,n])=><div key={label}><small>{label}</small><strong>{n}</strong></div>)}
     </div>
     <div className="workflow-demo-filters">
       <label>Search sample records<Input aria-label="Search sample records" prefix={<Search size={14}/>} allowClear value={search} onChange={e=>setSearch(e.target.value)} placeholder="Seller, reference or finding"/></label>
       <label>Sample status<Select aria-label="Sample status" value={status} onChange={setStatus} options={options.map(value=>({value,label:value==='ALL'?'All statuses':value}))}/></label>
       <Button icon={<RotateCcw size={14}/>} onClick={()=>{setSearch('');setStatus('ALL');setSelected(null);}}>Reset preview filters</Button>
     </div>
     <TaskTable aria-label={area.title+' sample records'} size="small" rowKey="id" columns={columns} dataSource={filtered} pagination={false} scroll={{x:columns.reduce((n,col)=>n+col.width,0)}}/>
     <Typography.Text type="secondary">{filtered.length} of {area.rows.length} synthetic records</Typography.Text>
   </Card>
   {record&&<Card size="small" title="Sample record details" extra={<Button size="small" onClick={()=>setSelected(null)}>Close details</Button>}>
     <dl className="workflow-demo-fields">{area.columns.map((label,i)=><div key={label}><dt>{label}</dt><dd>{record.cells[i]}</dd></div>)}</dl>
     <Space wrap>{stateTag(record.status)}<Tag>Example only</Tag></Space>
     <h4>Example next action</h4><p>{record.action}</p>
     <h4>Example evidence</h4><p>{record.evidence}</p>
     <Typography.Text type="secondary">This record is illustrative. No action or evidence can be saved to a live task here.</Typography.Text>
   </Card>}
 </div>;
}

export default function WorkflowDemoPreview({profile,liveUrl}){
 const demo=workflowDemo(profile.key);
 const [active,setActive]=useState(0);
 if(!demo)return <Alert type="error" showIcon message="Sample work area not available"/>;
 const area=demo.areas[active];
 return <main className="workflow-demo" data-testid="workflow-demo-preview">
   <div className="workflow-demo-top"><Link to={demoDirectoryUrl}><ArrowLeft size={16} aria-hidden="true"/> Workflow directory</Link><Space wrap>
     <Tag color="gold">DEMO DATA</Tag><Link className="workflow-demo-link" to={liveUrl}>Open live workspace</Link>
   </Space></div>
   <Alert showIcon type="info" message="Work area preview with synthetic data" description="Explore how this workflow is organized. All sample sellers, products, amounts and evidence are invented. This preview does not create tasks, call marketplace services, save records or verify real outcomes."/>
   <header className="td-header workflow-demo-header">
     <div className="td-task-title"><Typography.Text type="secondary">{profile.sourceTaskId} · Sample task · {profile.key}</Typography.Text><h1>{profile.title}</h1><p>{demo.brief}</p></div>
     <Tag color="blue">Illustrative layout</Tag>
     <div className="td-meta">
       {[['Priority',profile.priority],['Due','Example: today, 17:00 IST'],['Employee','Demo Brand Manager'],['Reviewer','Demo Supervisor']].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}
     </div>
   </header>
   <div className="td-layout workflow-demo-layout">
     <aside className="td-activities" aria-label="Sample workflow activities">
       <div><h2>Work areas ({demo.areas.length})</h2><Typography.Text type="secondary">Select an area to inspect its sample records.</Typography.Text></div>
       <nav className="td-activity-list" aria-label="Preview work areas">{demo.areas.map((item,i)=><button key={item.title} type="button" className={i===active?'active':''} aria-pressed={i===active} onClick={()=>setActive(i)}>
         <span className="td-step">{i+1}</span><span><strong>{item.title}</strong><small>{item.rows.length} sample records</small></span>
       </button>)}</nav>
     </aside>
     <section className="td-main" aria-label="Demo work area">
       <div className="td-work-heading"><ClipboardList size={20} aria-hidden="true"/><div><h2>Work area</h2><p>Preview of the workflow-specific records and evidence.</p></div></div>
       <DemoArea key={active} area={area}/>
       <Card size="small" title="Independent review preview">
         <p>{demo.review}</p><Space wrap><Tag>Sample evidence review</Tag><Tag>Approval or rework in live workspace only</Tag></Space>
       </Card>
       <div className="workflow-demo-foot"><Eye size={15} aria-hidden="true"/> Read-only preview. Search, filters and record selection are local to this browser session.</div>
     </section>
   </div>
 </main>;
}
