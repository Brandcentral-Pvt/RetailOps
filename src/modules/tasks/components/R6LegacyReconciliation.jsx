import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskDrawer as Drawer,TaskTable as Table} from './TaskWorkspaceUi';
import {ClipboardCheck,RefreshCw} from 'lucide-react';
import {useWorkflowApi} from './workflowApiContext';

const {TextArea}=Input;
const captions={
  ACKNOWLEDGED:'Evidence reviewed, legacy case remains open',
  HOLD:'Hold for investigation',
  REQUEST_REFRESH:'Request new source observation'
};
const formatted=value=>value?String(value).replaceAll('_',' '):'Not recorded';
const time=value=>value?new Date(value).toLocaleString():'Unknown';
const requestId=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r6recon'+Date.now()+Math.random().toString(36).slice(2);

export default function R6LegacyReconciliation({taskId,taskRevision,canReview=false,onDenied}){
 const tasksApi=useWorkflowApi();
  const [active,setActive]=useState(false),[ready,setReady]=useState(false),
    [loading,setLoading]=useState(true),[error,setError]=useState(''),
    [result,setResult]=useState(null),[page,setPage]=useState(1),
    [item,setItem]=useState(null),[decision,setDecision]=useState('HOLD'),
    [reason,setReason]=useState(''),[saving,setSaving]=useState(false),
    [pending,setPending]=useState(null),[report,setReport]=useState(null),
    [reportBusy,setReportBusy]=useState(false),[showReport,setShowReport]=useState(false);
  useEffect(()=>{
    let alive=true;const controller=new AbortController();
    tasksApi.r6ReconciliationStatus({signal:controller.signal}).then(r=>{
      if(alive){setActive(r.data?.enabled===true);setReady(true);}
    }).catch(e=>{
      if(alive){setReady(true);setActive(false);
        if([401,403].includes(e?.status))onDenied?.();}
    }).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;controller.abort();};
  },[onDenied]);
  const reload=useCallback(async(signal)=>{
    if(!active||!taskId)return;
    setLoading(true);
    try{
      const response=await tasksApi.r6ReconciliationPreview(taskId,{page,limit:20},{signal});
      if(signal?.aborted)return;
      setResult(response.data);setError('');
    }catch(e){
      if(signal?.aborted)return;
      if([401,403].includes(e?.status)){setResult(null);onDenied?.();}
      else setError(e?.message||'Could not reconcile OOS source evidence.');
    }finally{if(!signal?.aborted)setLoading(false);}
  },[active,taskId,page,onDenied]);
  useEffect(()=>{
    const controller=new AbortController();
    void reload(controller.signal);
    return()=>controller.abort();
  },[reload]);
  const loadReport=async()=>{
    setReportBusy(true);setError('');
    try{
      const response=await tasksApi.r6ReconciliationPreflight(taskId);
      setReport(response.data);setShowReport(true);
    }catch(e){
      if([401,403].includes(e?.status))onDenied?.();
      else setError(e?.message||'Cutover dry run was not available.');
    }finally{setReportBusy(false);}
  };
  const openReview=row=>{
    setItem(row);setDecision(row.evidenceMatched?'ACKNOWLEDGED':'HOLD');
    setReason('');setPending(null);
  };
  const submit=async()=>{
    if(saving||!item)return;
    const body=pending||{
      requestId:requestId(),expectedRevision:taskRevision,
      review:{itemId:item.itemId,snapshotHash:item.snapshotHash,
        decision,reason:reason.trim()}
    };
    setSaving(true);setError('');
    try{
      const response=await tasksApi.r6ReconciliationReview(taskId,body);
      if(response.data?.legacyClosed!==false)
        throw new Error('Unexpected legacy closeout acknowledgement. Review requires investigation.');
      setItem(null);setReason('');setPending(null);
      await reload();
    }catch(e){
      setError(e?.message||'Reconciliation decision was not recorded.');
      if(e?.status===409){setItem(null);setPending(null);await reload();}
      else if([401,403].includes(e?.status)){setPending(null);onDenied?.();}
      else if(!e?.status||e.status>=500)setPending(body);
      else setPending(null);
    }finally{setSaving(false);}
  };
  if(!ready||!active)return null;
  const summary=result?.pageSummary;
  const columns=[
    {title:'ASIN',dataIndex:'asin',key:'asin',fixed:'left',width:135},
    {title:'Seller',dataIndex:'sellerId',width:145},
    {title:'Legacy incident',dataIndex:'incidentId',width:155},
    {title:'Source comparison',dataIndex:'status',width:168,
      render:v=><Tag color={v==='EVIDENCE_MATCHED'?'blue':'orange'}>
        {formatted(v)}</Tag>},
    {title:'Legacy OOS signal',dataIndex:['legacySignal','category'],width:160,
      render:v=>formatted(v)},
    {title:'Provider observation',dataIndex:'proofObservedAtUtc',width:200,render:time},
    {title:'Blockers',dataIndex:'blockers',width:280,
      render:v=><div className="r6-recon-blockers">{v?.map(t=>
        <div key={t}>{formatted(t)}</div>)}</div>},
    {title:'Last review',dataIndex:'latestReview',width:155,
      render:v=>v?<Tag>{formatted(v.decision)}</Tag>:'Not reviewed'},
    {title:'Action',key:'action',fixed:'right',width:104,
      render:(_,row)=><Button size="small" onClick={()=>openReview(row)}
        disabled={!canReview}>Review</Button>}
  ];
  return <Card data-testid="r6-reconciliation" title={
    <span style={{display:'flex',gap:8,alignItems:'center'}}>
      <ClipboardCheck size={17}/> Legacy OOS source reconciliation
    </span>}
    extra={<div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <Button onClick={loadReport} loading={reportBusy}>Cutover dry run</Button>
      <Button icon={<RefreshCw size={14}/>} onClick={()=>reload()}
        loading={loading}>Refresh</Button>
    </div>}>
    <div className="r6-recon-layout">
      <Alert type="warning" showIcon
        message="This is an evidence review, not live stock certification or legacy incident closure"
        description="The independent live stock provider has not been certified in this repository. Even matching R6 proof and legacy history require a separate approved cutover before any existing incident can be closed."/>
      {error&&<Alert type="error" showIcon message={error}/>}
      {summary&&<div className="r6-verification">
        <div><strong>{summary.evidenceMatched}</strong><span>Evidence matched (this page)</span></div>
        <div><strong>{summary.conflictingHistory}</strong><span>Newer legacy signals</span></div>
        <div><strong>{summary.missingR6Proof}</strong><span>Missing R6 proof</span></div>
        <div><strong>{summary.held}</strong><span>Held for review</span></div>
      </div>}
      {loading&&!result?<Spin/>:result&&<>
        <Typography.Text type="secondary">
          {result.pagination?.total??0} task incidents. Source evidence and missing timestamps are never treated as recovered inventory.
        </Typography.Text>
        <Table size="small" scroll={{x:1600}} rowKey="itemId"
          dataSource={result.items||[]} columns={columns} loading={loading}
          locale={{emptyText:<Empty description="No authorized legacy reconciliation items"/>}}
          pagination={{pageSize:20,current:page,total:result.pagination?.total||0,
            showSizeChanger:false,onChange:setPage}}/>
      </>}
      <Drawer open={showReport} onClose={()=>setShowReport(false)}
        title="OOS cutover preflight, no legacy closure" width="min(96vw,620px)"
        destroyOnHidden>
        {report&&<div className="r6-recon-layout" data-testid="r6-cutover-report">
          <Alert showIcon type="warning" message="Not authorized for live cutover"
            description={report.advice||'A certified stock provider and legacy closure authority are not installed.'}/>
          <div className="r6-verification">
            {[
              ['Matched evidence',report.summary?.evidenceMatched],
              ['Held incidents',report.summary?.held],
              ['Reviewed current evidence',report.summary?.acknowledged],
              ['Original open cases',report.summary?.legacyOpen]
            ].map(([label,value])=><div key={label}><strong>{value??0}</strong>
              <span>{label}</span></div>)}
          </div>
          <Typography.Text type="secondary">Report signature: {report.reportHash}</Typography.Text>
          <Typography.Title level={5}>Evidence and source blockers</Typography.Title>
          <Table size="small" rowKey="reason" pagination={false}
            dataSource={Object.entries(report.blockerCounts||{}).map(([reason,count])=>({reason,count}))}
            columns={[
              {title:'Reason',dataIndex:'reason',render:formatted},
              {title:'Items',dataIndex:'count',width:88}
            ]}/>
          <Typography.Title level={5}>Authorized seller coverage</Typography.Title>
          <Table size="small" rowKey="sellerId" pagination={false}
            dataSource={report.sellerSummary||[]} scroll={{x:450}} columns={[
              {title:'Seller',dataIndex:'sellerId'},
              {title:'Total',dataIndex:'total',width:75},
              {title:'Matched',dataIndex:'matched',width:90},
              {title:'Held',dataIndex:'held',width:75}
            ]}/>
        </div>}
      </Drawer>
      <Drawer locked={Boolean(saving||pending)} open={!!item} onClose={()=>{setItem(null);setPending(null);}}
        title="Independent reconciliation review" width="min(96vw,510px)"
        destroyOnHidden>
        {item&&<div className="r6-recon-layout">
          <div><strong>{item.asin}</strong><Typography.Text type="secondary">
            {'  '}Incident {item.incidentId} | Seller {item.sellerId}
          </Typography.Text></div>
          <Alert type={item.evidenceMatched?'info':'warning'} showIcon
            message={item.evidenceMatched?'Recorded evidence matched':'Current source evidence has unresolved blockers'}
            description={item.blockers?.map(formatted).join('; ')}/>
          <label className="r6-field">Review decision
            <Select value={decision} onChange={v=>{setDecision(v);setPending(null);}}
              options={Object.entries(captions).filter(([v])=>
                v!=='ACKNOWLEDGED'||item.evidenceMatched).map(([value,label])=>({value,label}))}/>
          </label>
          <label className="r6-field">Independent reviewer reason
            <TextArea rows={4} maxLength={1200} value={reason}
              onChange={e=>{setReason(e.target.value);setPending(null);}}
              placeholder="Record exactly why this evidence is acceptable or requires rechecking"/>
          </label>
          <Typography.Text type="secondary">
            Legacy case remains unchanged after every review decision.
          </Typography.Text>
          <Button type="primary" onClick={submit} loading={saving}
            disabled={!pending&&reason.trim().length<12}>
            {pending?'Retry identical review command':'Record review without closing incident'}
          </Button>
        </div>}
      </Drawer>
    </div>
  </Card>;
}
