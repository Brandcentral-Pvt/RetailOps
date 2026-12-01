import React,{useEffect,useState,useRef} from 'react';
import {Alert,Button,Card,Checkbox,Col,Drawer,Empty,Form,Input,InputNumber,Pagination,Progress,Row,Select,Space,Spin,Steps,Tag,Typography} from 'antd';
import {ReloadOutlined} from '@ant-design/icons';
import tasksApi from '../services/tasksApi';
const {Text,Title}=Typography;
function InputPreview({field,output}){
  const value=output?.[field.key];
  return <Form.Item label={field.label} required={field.required}>
    {field.type==='boolean'?<Checkbox disabled checked={value===true}>Confirmed</Checkbox>:field.type==='number'?<InputNumber disabled value={value} style={{width:'100%'}}/>:field.type==='select'?<Select disabled value={value} options={(field.options||[]).map(v=>({label:v,value:v}))}/>:<Input disabled value={value??''} type={field.type==='date'?'date':'text'}/>}
  </Form.Item>;
}
function StepCard({activity}){
  const a=activity;
  return <Card size="small" title={a.title} extra={<Space wrap><Tag>{a.visibility}</Tag>{a.completed&&<Tag color="green">Completed</Tag>}{a.requiresReopen&&<Tag color="orange">Reopen required</Tag>}</Space>} style={{marginBottom:10}}>
    <Text type="secondary">{a.instructions}</Text>
    {a.visibility==='VISIBLE'&&<Form layout="vertical" style={{marginTop:10}}>{a.fields.map(f=><InputPreview key={f.key} field={f} output={a.output}/>)}</Form>}
    {a.visibility==='WAITING'&&<div>Complete the prerequisite first.</div>}
    {a.visibility==='SKIPPED'&&<div>Not applicable under the current completed condition.</div>}
    {a.evidenceRequired&&<Tag color="gold">{a.evidenceCount} linked evidence · required</Tag>}
  </Card>;
}
function WorkspaceDetail({detail}){
  const p=detail.plan.progress;
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <Alert showIcon type="warning" message="Read-only staging workspace" description="This occurrence is frozen. Accept, save, complete and submit will be available only after transaction and authorization gates are verified."/>
    <Card size="small" title={detail.task.title} extra={<Tag>{detail.task.status}</Tag>}><Text>{detail.task.description}</Text><div style={{marginTop:12}}><Tag>Template v{detail.plan.definitionVersion}</Tag><Tag>{detail.portfolioCount} portfolios</Tag><Tag>{detail.plan.viewKey}</Tag></div><Progress percent={p.percent}/><Row gutter={[8,8]}>{[['Required',p.required],['Completed',p.completed],['Skipped',p.skipped],['Waiting',p.waiting]].map(([label,value])=><Col key={label} span={12} sm={6}><Text type="secondary">{label}</Text><Title level={4}>{value}</Title></Col>)}</Row></Card>
    {detail.plan.viewKey==='GUIDED_V1'&&<Steps size="small" direction="vertical" items={detail.plan.phases.map(x=>({title:x.title,status:x.ready?'finish':'wait'}))}/>}
    {detail.plan.phases.map(phase=><Card size="small" key={phase.key} title={phase.title} extra={<Tag>{phase.ready?'Ready':'Pending'}</Tag>}>{phase.activities.map(a=><StepCard key={a.key} activity={a}/>)}</Card>)}
  </Space>;
}
export default function ReplacementEmployeeWorkspace(){
  const [enabled,setEnabled]=useState(false),[items,setItems]=useState([]),[page,setPage]=useState(1),[total,setTotal]=useState(0),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [detail,setDetail]=useState(null),[detailId,setDetailId]=useState(null),[detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState('');
  const generation=useRef(0),detailGeneration=useRef(0);
  async function load(p=1){
    const g=++generation.current;setLoading(true);setError('');
    try{const r=await tasksApi.employeeWorkspaceTasks(p,25);if(g!==generation.current)return;setItems(r.data.tasks);setPage(p);setTotal(r.data.pagination.total);}
    catch(e){if(g===generation.current){setItems([]);setTotal(0);setError(e.message);}}
    finally{if(g===generation.current)setLoading(false);}
  }
  useEffect(()=>{let active=true;tasksApi.employeeWorkspaceStatus().then(r=>{if(active&&r.data.enabled){setEnabled(true);load(1);}}).catch(()=>{});return()=>{active=false;generation.current++;detailGeneration.current++;};},[]);
  async function open(id){
    const g=++detailGeneration.current;setDetailId(id);setDetail(null);setDetailLoading(true);setDetailError('');
    try{const r=await tasksApi.employeeWorkspaceTask(id);if(g===detailGeneration.current)setDetail(r.data);}
    catch(e){if(g===detailGeneration.current)setDetailError(e.message);}
    finally{if(g===detailGeneration.current)setDetailLoading(false);}
  }
  function close(){detailGeneration.current++;setDetailId(null);setDetail(null);setDetailError('');setDetailLoading(false);}
  if(!enabled)return null;
  return <Card title="Assigned replacement tasks" size="small" style={{marginBottom:16}} extra={<Space><Tag>Staging only</Tag><Button size="small" icon={<ReloadOutlined/>} onClick={()=>load(page)} loading={loading}>Refresh</Button></Space>}>
    <Text type="secondary">Only tasks in your currently authorized complete portfolio are shown. Drafts are not released work.</Text>
    {error&&<Alert showIcon type="error" message={error} style={{marginTop:12}}/>}
    <Spin spinning={loading}>
      {!items.length?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No assigned replacement tasks"/>:items.map(t=><Button block key={t.id} onClick={()=>open(t.id)} style={{height:'auto',whiteSpace:'normal',textAlign:'left',marginTop:8}}><Space wrap><Text strong>{t.title}</Text><Tag>{t.status}</Tag><Tag>{t.portfolioCount} portfolios</Tag></Space></Button>)}
      {total>25&&<Pagination simple current={page} pageSize={25} total={total} onChange={load} style={{marginTop:12}}/>}
    </Spin>
    <Drawer title="Assigned task workspace" width="min(840px, 100vw)" open={Boolean(detailId)} onClose={close}>
      {detailError?<Alert type="error" showIcon message={detailError} action={<Button onClick={()=>open(detailId)}>Retry</Button>}/>:detailLoading?<Spin/>:detail?<WorkspaceDetail detail={detail}/>:<Empty/>}
    </Drawer>
  </Card>;
}
