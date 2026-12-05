import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Empty,Spin,Table,Tag,Typography} from 'antd';
import {ReloadOutlined} from '@ant-design/icons';
import tasksApi from '../../../services/retainedTasksApi';

const {Text}=Typography;
const instant=v=>v?new Date(v).toLocaleString():'Unknown';
const badge=v=>v==='OPEN'?'orange':v==='CLOSED'?'green':'default';

// Deliberately read-only: the legacy OOS incident remains the authoritative
// business object. Rendering an ETA is not a verified recovery outcome.
export default function R6OosContinuity({taskId}){
  const [page,setPage]=useState(1);
  const [data,setData]=useState(null);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const refresh=useCallback(async(signal)=>{
    if(!taskId)return;
    setBusy(true);
    try {
      const response=await tasksApi.r6OosContinuity(taskId,{page,limit:20},{signal});
      if(signal?.aborted)return;
      setData(response.data);setError('');
    }catch(e){
      if(signal?.aborted)return;
      if([401,403,404,409].includes(e.status))setData(null);
      setError(e?.message||'The OOS continuity view is unavailable.');
    }finally{if(!signal?.aborted)setBusy(false);}
  },[page,taskId]);
  useEffect(()=>{
    const controller=new AbortController();
    void refresh(controller.signal);
    return()=>controller.abort();
  },[refresh]);
  const overview=data?.overview;
  return <section style={{display:'grid',gap:16,minWidth:0}} data-testid="r6-oos-continuity">
    <div style={{display:'flex',justifyContent:'space-between',gap:12,alignItems:'center'}}>
      <div>
        <Typography.Title level={5} style={{marginBottom:3}}>OOS continuity and replenishment evidence</Typography.Title>
        <Text type="secondary">Existing task bindings and unresolved incidents, with their original identities retained</Text>
      </div>
      <Button icon={<ReloadOutlined/>} loading={busy} onClick={()=>refresh()}>Refresh</Button>
    </div>
    <Alert type="warning" showIcon message="Historical evidence, not certified stock recovery"
      description="Manual inspection, seller replenishment promises, closed daily reports and old review approvals do not certify marketplace sellability or restored physical stock."/>
    {error&&<Alert type="error" showIcon message={error}/>}
    {busy&&!data?<Spin/>:data&&<>
      <div style={{display:'grid',gap:12,gridTemplateColumns:'repeat(auto-fit,minmax(155px,1fr))'}}>
        <Card size="small"><Text type="secondary">Authorized sellers</Text>
          <Typography.Title level={4}>{data.sellers?.length??0}</Typography.Title></Card>
        <Card size="small"><Text type="secondary">Bound OOS runs</Text>
          <Typography.Title level={4}>{data.bindings?.filter(b=>b.linked).length??0}</Typography.Title></Card>
        <Card size="small"><Text type="secondary">Open incidents</Text>
          <Typography.Title level={4}>{data.pagination?.total??0}</Typography.Title></Card>
        <Card size="small"><Text type="secondary">Binding exceptions</Text>
          <Typography.Title level={4}>{overview?.problems?.length??0}</Typography.Title></Card>
      </div>
      {overview?.problems?.length>0&&<Alert type="warning" showIcon message="Legacy binding reconciliation needs attention"
        description={overview.problems.map(p=><div key={(p.bindingId||p.sellerId)+p.reason}>
          {p.bindingId||p.sellerId}: {p.reason.replaceAll('_',' ').toLowerCase()}
        </div>)}/>}
      <Card size="small" title="Existing run bindings">
        <Table rowKey="id" size="small" pagination={false} scroll={{x:680}}
          locale={{emptyText:'No authorized legacy run bindings'}}
          dataSource={data.bindings||[]} columns={[
            {title:'Seller',dataIndex:'sellerId',width:150},
            {title:'Marketplace',dataIndex:'marketplace',width:110},
            {title:'Legacy run',dataIndex:'legacyRunId',width:150},
            {title:'Run date',dataIndex:'runDate',width:120,
              render:v=>v?new Date(v).toLocaleDateString():'Not linked'},
            {title:'Status',dataIndex:'runStatus',width:130,
              render:(v,row)=>row.linked?<Tag color={badge(v)}>{v||'UNKNOWN'}</Tag>
                :<Tag color="warning">Missing or mismatched</Tag>}
          ]}/>
      </Card>
      <Card size="small" title="Observed source coverage">
        <Table rowKey="source" size="small" pagination={false}
          locale={{emptyText:'No linked observations; no stock conclusion can be drawn'}}
          dataSource={data.sources||[]} scroll={{x:520}} columns={[
            {title:'Source',dataIndex:'source',width:165},
            {title:'Rows',dataIndex:'records',width:100},
            {title:'Without observation time',dataIndex:'withoutObservationTime',width:195},
            {title:'Last source observation',dataIndex:'latestObservedAtUtc',render:instant}
          ]}/>
      </Card>
      <Card size="small" title="Open replenishment incidents">
        <Table rowKey="id" size="small" loading={busy} scroll={{x:980}}
          dataSource={data.incidents||[]} locale={{emptyText:<Empty description="No open incidents in the bound seller scope"/>}}
          pagination={{pageSize:20,current:page,total:data.pagination?.total||0,
            showSizeChanger:false,onChange:setPage}}
          columns={[
            {title:'ASIN',dataIndex:'asin',fixed:'left',width:140},
            {title:'Seller',dataIndex:'sellerId',width:160},
            {title:'Status',dataIndex:'status',width:100,render:v=><Tag color={badge(v)}>{v}</Tag>},
            {title:'Owner ID',dataIndex:'ownerId',width:130,render:v=>v||'Unassigned'},
            {title:'Seller communication',dataIndex:'communicationStatus',width:165,render:v=>v||'Not recorded'},
            {title:'Replenishment ETA',dataIndex:'etaDate',width:140,render:v=>v?new Date(v).toLocaleDateString():'Unknown'},
            {title:'Next follow-up',dataIndex:'followUpDate',width:140,render:v=>v?new Date(v).toLocaleDateString():'Not recorded'},
            {title:'Next action',dataIndex:'nextAction',width:260,render:v=>v||'Not recorded'}
          ]}/>
      </Card>
    </>}
  </section>;
}
