import React,{useEffect, useLayoutEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Col,Drawer,Empty,Form,Input,Modal,Pagination,Row,Select,Space,Spin,Statistic,Table,Tag,Typography} from 'antd';
import {ReloadOutlined,SearchOutlined} from '@ant-design/icons';
import tasksApi from '../services/retainedTasksApi';
const {Text}=Typography;
const outcomes=['WON','LOST','NO_FEATURED_OFFER','UNKNOWN','EXCLUDED'];
const reasons=[['UNKNOWN','Not established'],['INVENTORY','Inventory (suspected)'],['PRICE','Price (suspected)'],['LISTING','Listing (suspected)'],['ELIGIBILITY','Eligibility (suspected)'],['FULFILLMENT','Fulfillment or delivery (suspected)'],['OTHER','Other (suspected)']];
const dispositions=[['INVESTIGATING','Investigating'],['ACTION_TAKEN','Corrective action recorded'],['WAITING_SELLER','Waiting for seller'],['WAITING_MANAGER','Waiting for manager']];
const opts=values=>values.map(([value,label])=>({value,label}));
const label=v=>String(v||'').replaceAll('_',' ');
const fmt=v=>v?new Date(v).toLocaleString():'Not established';
function Outcome({value}){return <Tag color={value==='WON'?'green':value==='LOST'?'red':value==='NO_FEATURED_OFFER'?'orange':undefined}>{label(value)}</Tag>;}
export default function ReplacementBuyBoxWorkspace({detail,busy,onCommand,onReady,onAccessLost,onDirtyChange,resetToken}){
  const id=detail.task.id,revision=detail.task.revision;
  const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[refresh,setRefresh]=useState(0);
  const [query,setQuery]=useState({page:1,limit:25,search:'',sellerId:'',brand:'',outcome:''}),[search,setSearch]=useState(''),[brand,setBrand]=useState('');
  const [selected,setSelected]=useState(null),[action,setAction]=useState({reason:'UNKNOWN',disposition:'INVESTIGATING',note:'',evidenceId:null});
  const [history,setHistory]=useState(null),[historyError,setHistoryError]=useState(''),[historyLoading,setHistoryLoading]=useState(false),[historyItem,setHistoryItem]=useState(null);
  const gen=useRef(0),hgen=useRef(0),readyRef=useRef(onReady),accessRef=useRef(onAccessLost),dirtyRef=useRef(onDirtyChange);
  useLayoutEffect(()=>{readyRef.current=onReady;accessRef.current=onAccessLost;dirtyRef.current=onDirtyChange;},[onReady,onAccessLost,onDirtyChange]);
  function denied(e){
    if(![401,403,404].includes(e.status))return false;
    gen.current++;hgen.current++;setData(null);setSelected(null);setHistory(null);setHistoryItem(null);
    setLoading(false);setHistoryLoading(false);dirtyRef.current?.(false);accessRef.current?.(e);return true;
  }
  useEffect(()=>{
    setSelected(null);hgen.current++;setHistory(null);setHistoryItem(null);setHistoryLoading(false);dirtyRef.current?.(false);
  },[id,revision,resetToken]);
  useEffect(()=>()=>{gen.current++;hgen.current++;},[]);
  useEffect(()=>{
    const g=++gen.current;setLoading(true);setError('');readyRef.current?.(false);
    tasksApi.employeeBuyBox(id,query).then(r=>{if(g!==gen.current)return;setData(r.data);readyRef.current?.(Number(r.data.summary.eligible)>0&&Number(r.data.summary.pendingActions)===0);})
      .catch(e=>{if(g===gen.current){setData(null);setError(e.message);readyRef.current?.(false);denied(e);}})
      .finally(()=>{if(g===gen.current)setLoading(false);});
    return()=>{gen.current++;};
  },[id,revision,query,refresh]);
  const active=detail.executionEnabled&&detail.task.status==='IN_PROGRESS';
  const update=q=>setQuery(old=>({...old,...q,page:1}));
  function openAction(row){setSelected(row);dirtyRef.current?.(true);setAction({reason:row.reason||'UNKNOWN',disposition:row.disposition||'INVESTIGATING',note:row.note||'',evidenceId:null});}
  async function saveAction(){
    if(!selected||busy)return;
    const ok=await onCommand('BBX_ACTION',null,{buyBoxAction:{itemId:selected.id,observationId:selected.observationId||null,...action}});
    if(ok){setSelected(null);dirtyRef.current?.(false);setRefresh(x=>x+1);}
  }
  async function openHistory(row){
    const g=++hgen.current;setHistoryItem(row);setHistory(null);setHistoryError('');setHistoryLoading(true);
    try{const r=await tasksApi.employeeBuyBoxHistory(id,row.id);if(g===hgen.current)setHistory(r.data);}
    catch(e){if(g===hgen.current){setHistoryError(e.message);denied(e);}}
    finally{if(g===hgen.current)setHistoryLoading(false);}
  }
  const columns=[
    {title:'ASIN / portfolio',key:'identity',width:210,fixed:'left',render:(_,r)=><><Text strong>{r.asin}</Text><div><Text type="secondary">{r.sellerName}</Text></div><div><Text type="secondary">{r.brand||'Unspecified brand'}</Text></div></>},
    {title:'Monitoring result',dataIndex:'outcome',width:170,render:v=><Outcome value={v}/>},
    {title:'Provider winner',key:'winner',width:200,render:(_,r)=><><Text>{r.winnerName||'Not established'}</Text><div><Text type="secondary">{r.winnerMerchantId||'No merchant ID'}</Text></div>{r.candidateKind==='MARKED_WINNER'&&!r.observedAt&&<Tag>Unverified capture</Tag>}</>},
    {title:'Observed / received',key:'time',width:190,render:(_,r)=><><div>{fmt(r.observedAt)}</div><Text type="secondary">Receipt: {fmt(r.receivedAt)}</Text></>},
    {title:'Winner price',key:'price',width:130,render:(_,r)=>r.price!=null&&r.currency? r.currency+' '+Number(r.price).toLocaleString('en-IN'): 'Unavailable'},
    {title:'Root cause / action',key:'action',width:190,render:(_,r)=><><div>{r.reason?label(r.reason)+' (unconfirmed)':'Not recorded'}</div><Text type="secondary">{r.disposition?label(r.disposition):'No action'}</Text>{r.actionId&&!r.actionCurrent&&<div><Tag color="orange">Needs update</Tag></div>}</>},
    {title:'Actions',key:'buttons',width:155,render:(_,r)=><Space wrap><Button size="small" onClick={()=>openHistory(r)}>History</Button>{active&&!['WON','EXCLUDED'].includes(r.outcome)&&<Button size="small" type="primary" disabled={busy||loading} onClick={()=>openAction(r)}>Record action</Button>}</Space>}
  ];
  return <Card title="Buy Box monitoring and recovery" extra={<Button size="small" icon={<ReloadOutlined/>} loading={loading} disabled={busy} onClick={()=>setRefresh(x=>x+1)}>Refresh evidence</Button>}>
    <Alert showIcon type="warning" message="Evidence before outcome" description="A provider capture is not proof of fresh offer ownership. Unknown offers remain unknown. Inventory, price and other employee reasons are suspected conditions until evidence establishes the cause. No automated recovery or escalation is active." style={{marginBottom:12}}/>
    {error&&<Alert showIcon type="error" message={error} style={{marginBottom:12}}/>}
    <Spin spinning={loading}>
      {data&&<>
        <Row gutter={[10,10]} style={{marginBottom:12}}>
          {[['Eligible','eligible'],['Won','won'],['Lost','lost'],['No featured offer','noFeaturedOffer'],['Unknown','unknown'],['Excluded','excluded'],['Actions recorded','actionsRecorded'],['Pending actions','pendingActions']].map(([title,key])=><Col key={key} xs={12} sm={8} lg={6}><Card size="small"><Statistic title={title} value={Number(data.summary[key])}/></Card></Col>)}
        </Row>
        <Text type="secondary">Scope: all pinned eligible seller portfolios. Evidence evaluated at {fmt(data.asOf)}; max age {data.maxObservationAgeMinutes} minutes. Refresh reads stored evidence, not a new marketplace request.</Text>
        <Row gutter={[8,8]} style={{margin:'12px 0'}}>
          <Col xs={24} md={8}><Input.Search value={search} onChange={e=>setSearch(e.target.value)} onSearch={value=>update({search:value})} placeholder="Search ASIN or brand" allowClear maxLength={150}/></Col>
          <Col xs={24} sm={12} md={6}><Select style={{width:'100%'}} value={query.sellerId||undefined} allowClear placeholder="All assigned sellers" options={data.sellerGroups.map(s=>({value:s.sellerId,label:s.sellerName+' ('+s.total+')'}))} onChange={sellerId=>update({sellerId:sellerId||''})}/></Col>
          <Col xs={12} md={5}><Select style={{width:'100%'}} value={query.outcome||undefined} allowClear placeholder="All outcomes" options={outcomes.map(value=>({value,label:label(value)}))} onChange={outcome=>update({outcome:outcome||''})}/></Col>
          <Col xs={12} md={5}><Input.Search value={brand} onChange={e=>setBrand(e.target.value)} onSearch={value=>update({brand:value})} placeholder="Exact brand" allowClear maxLength={150}/></Col>
        </Row>
        <Table size="small" rowKey="id" columns={columns} dataSource={data.items} pagination={false} scroll={{x:1200}} locale={{emptyText:'No matching portfolio items'}}/>
        <Pagination style={{marginTop:12}} current={query.page} pageSize={query.limit} total={data.pagination.total} pageSizeOptions={[25,50,100]} showSizeChanger onChange={(page,limit)=>setQuery(old=>({...old,page:limit===old.limit?page:1,limit}))}/>
      </>}
      {!data&&!error&&!loading&&<Empty description="No Buy Box data available"/>}
    </Spin>
    <Modal title={selected?'Record action · '+selected.asin:'Record action'} open={Boolean(selected)} onCancel={()=>{if(!busy){setSelected(null);dirtyRef.current?.(false);}}} onOk={saveAction} confirmLoading={busy} okText="Save action" okButtonProps={{disabled:action.note.trim().length<5||!active||busy}} destroyOnHidden>
      {selected&&<Form layout="vertical">
        <Text type="secondary">{selected.sellerName} · {selected.brand||'Unspecified brand'}</Text><div style={{marginBottom:12}}><Outcome value={selected.outcome}/></div>
        <Form.Item label="Suspected reason"><Select value={action.reason} options={opts(reasons)} onChange={reason=>setAction(old=>({...old,reason}))}/></Form.Item>
        <Form.Item label="Action disposition"><Select value={action.disposition} options={opts(dispositions)} onChange={disposition=>setAction(old=>({...old,disposition}))}/></Form.Item>
        <Form.Item label="Findings, action taken or blocked dependency" required><Input.TextArea rows={4} maxLength={2000} value={action.note} onChange={e=>setAction(old=>({...old,note:e.target.value}))}/></Form.Item>
        <Form.Item label="Link previously attached task evidence (optional)"><Select allowClear value={action.evidenceId||undefined} options={detail.evidence.filter(e=>e.currentEpoch).map(e=>({value:e.id,label:e.name}))} onChange={evidenceId=>setAction(old=>({...old,evidenceId:evidenceId||null}))}/></Form.Item>
      </Form>}
    </Modal>
    <Drawer title={historyItem?'Item history · '+historyItem.asin:'Item history'} open={Boolean(historyItem)} width="min(640px, 100vw)" onClose={()=>{hgen.current++;setHistoryItem(null);setHistory(null);}}>
      {historyError&&<Alert type="error" showIcon message={historyError}/>}
      {historyLoading?<Spin/>:history&&<Space direction="vertical" style={{width:'100%'}}>
        <Card size="small" title="Latest provider observations (up to 50)">{history.observations.length?history.observations.map(o=><div key={o.id} style={{borderBottom:'1px solid var(--bc-border-default)',padding:'10px 0'}}><Text strong>{label(o.kind)}</Text><div>{o.winnerMerchantId||'No merchant ID'}</div><Text type="secondary">Observed: {fmt(o.observedAt)} · Received: {fmt(o.receivedAt)}</Text><div><Tag>{label(o.diagnostic)}</Tag></div></div>):<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No observations"/>}</Card>
        <Card size="small" title="Latest recorded actions (up to 50)">{history.actions.length?history.actions.map(a=><div key={a.id} style={{borderBottom:'1px solid var(--bc-border-default)',padding:'10px 0'}}><Text strong>{label(a.disposition)}</Text><div><Outcome value={a.observedState}/> <Tag>{label(a.reason)} (unconfirmed)</Tag></div><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{a.note}</p><Text type="secondary">{fmt(a.createdAt)}</Text></div>):<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No recorded actions"/>}</Card>
      </Space>}
    </Drawer>
  </Card>;
}
