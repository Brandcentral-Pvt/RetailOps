import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Drawer,Empty,Input,Select,Spin,Table,Tag,Typography} from 'antd';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {ArrowLeft,RefreshCw,Scale} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import './aspR7.css';
const {TextArea}=Input;
const uid=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r7'+Date.now()+Math.random().toString(36).slice(2);
const local=x=>x?new Date(x).toLocaleString():'Not supplied';
const iso=x=>{const d=new Date(x);return Number.isFinite(d.getTime())?d.toISOString():null;};
const label=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const status=x=><Tag color={x==='APPROVED'||x==='IN_TOLERANCE'?'green':
  x==='EXCEPTION'||x==='REWORK'?'orange':x==='UNAVAILABLE'?'red':'blue'}>{label(x)}</Tag>;
const scopes=['employee','review','management'];
function useCommand(refresh,denied){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(null);
 const run=async(key,body,call)=>{
   if(busy)return;
   const payload=retry?.key===key?retry.payload:{requestId:uid(),...body};
   setBusy(true);setError('');
   try{const res=await call(payload);setRetry(null);await refresh?.(res.data);}
   catch(e){setError(e?.message||'The ASP operation failed.');
     if([401,403].includes(e?.status)){setRetry(null);denied?.();}
     else if(!e?.status||e.status>=500)setRetry({key,payload});
     else setRetry(null);
   }finally{setBusy(false);}
 };
 return {busy,error,retry,run};
}
const TextField=({name,value,onChange,rows=0,type='text',placeholder=''})=>
 <label className="r7-field">{name}
  {rows?<TextArea value={value} rows={rows} maxLength={2000} placeholder={placeholder}
     onChange={e=>onChange(e.target.value)}/>:
   <Input type={type} value={value} placeholder={placeholder}
     onChange={e=>onChange(e.target.value)}/>}
 </label>;
function SourceForm({item,task,handoff,onClose,onDone,denied}){
 const [f,setF]=useState({price:'',source:'BRAND_CENTRAL',provenance:'REPORT',
   observedAt:'',receiptId:'',note:''});
 const cmd=useCommand(async()=>{await onDone();onClose();},denied);
 const set=(k,v)=>setF(old=>({...old,[k]:v}));
 useEffect(()=>setF({price:'',source:'BRAND_CENTRAL',provenance:'REPORT',
   observedAt:'',receiptId:'',note:''}),[item?.id,handoff?.id]);
 const submit=()=>cmd.run(handoff?'recheck':'observe',{
   expectedRevision:task.revision,
   observation:{itemId:item.id,price:f.price,currency:'INR',
     taxBasis:item.taxBasis,unitBasis:item.unitBasis,source:f.source,
     provenance:f.provenance,observedAtUtc:iso(f.observedAt),
     receiptId:f.receiptId,note:f.note}
 },b=>handoff?tasksApi.r7Recheck(task.id,handoff.id,b):tasksApi.r7Observe(task.id,b));
 return <Drawer open={!!item} onClose={onClose} width="min(96vw,530px)"
   title={handoff?'Post-correction recheck':'Observed ASP evidence'} destroyOnHidden>
   {item&&<div className="r7-stack" data-testid="r7-source-form">
     <Alert showIcon type="info" message={'Approved ASP: ₹'+item.approvedPrice}
       description={'Accounting version '+item.approvedVersion+' | '+item.taxBasis+
         ' tax | '+item.unitBasis+' | effective '+local(item.effectiveAtUtc)}/>
     <strong>{item.asin} | Seller {item.sellerId}</strong>
     <TextField name="Observed ASP (INR)" value={f.price} placeholder="0.00"
       onChange={v=>set('price',v)}/>
     <label className="r7-field">Price source
       <Select value={f.source} onChange={v=>set('source',v)}
         options={['BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL'].map(v=>({value:v,label:label(v)}))}/>
     </label>
     <label className="r7-field">Evidence provenance
       <Select value={f.provenance} onChange={v=>set('provenance',v)}
         options={[{value:'REPORT',label:'Portal report'},
           {value:'MANUAL',label:'Manual inspection'}]}/></label>
     <TextField name="Observation date and time" type="datetime-local"
       value={f.observedAt} onChange={v=>set('observedAt',v)}/>
     <TextField name="Portal or report receipt" value={f.receiptId}
       onChange={v=>set('receiptId',v)}/>
     <TextField name="Source evidence notes" rows={3} value={f.note}
       onChange={v=>set('note',v)}/>
     <Alert type="warning" showIcon message="A manual or imported observation does not certify a corrected marketplace price"/>
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <Button type="primary" block loading={cmd.busy} onClick={submit}
       disabled={!f.price||!f.observedAt||!f.receiptId||f.note.trim().length<5}>
       {cmd.retry?'Retry same request':handoff?'Record unverified recheck':'Record ASP observation'}
     </Button>
   </div>}
 </Drawer>;
}
function Workbench({taskId,mode,onBack,denied}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),
   [page,setPage]=useState(1),[seller,setSeller]=useState(''),
   [selected,setSelected]=useState(null),[recheck,setRecheck]=useState(null),
   [decisions,setDecisions]=useState({}),[vendor,setVendor]=useState(null),
   [vendorForm,setVendorForm]=useState({recipientName:'',externalReference:'',
     proposedCorrection:'',dueAt:'',reason:''}),[vendorReceipts,setVendorReceipts]=useState({});
 const reload=useCallback(async()=>{
   setLoading(true);
   try{const res=await tasksApi.r7Task(taskId,{page,limit:50,sellerId:seller});
     setData(res.data);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'ASP workspace unavailable.');}
   finally{setLoading(false);}
 },[taskId,page,seller,denied]);
 useEffect(()=>{void reload();},[reload]);
 const cmd=useCommand(reload,denied),task=data?.task;
 const canEdit=mode==='employee'&&['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK'].includes(task?.status);
 const command=action=>cmd.run('command:'+action,{expectedRevision:task.revision,action},
   b=>tasksApi.r7Command(taskId,b));
 const reviewed=()=>cmd.run('review',{
   expectedRevision:task.revision,submissionId:data.submitted.id,
   decisions:data.items.filter(x=>['EXCEPTION','UNAVAILABLE'].includes(x.status))
     .map(x=>({itemId:x.id,decision:decisions[x.id]?.decision,
       feedback:decisions[x.id]?.feedback||null}))
 },b=>tasksApi.r7Review(taskId,b));
 const vendorRequest=()=>cmd.run('vendor',{
   expectedRevision:task.revision,itemId:vendor.id,
   ownerId:task.assignedTo,recipientName:vendorForm.recipientName,
   externalReference:vendorForm.externalReference,
   proposedCorrection:vendorForm.proposedCorrection,
   dueAtUtc:iso(vendorForm.dueAt),reason:vendorForm.reason
 },b=>tasksApi.r7Handoff(taskId,b)).then(()=>setVendor(null));
 const vendorReply=h=>cmd.run('vendorReply:'+h.id,{
   expectedRevision:task.revision,
   receiptId:vendorReceipts[h.id]?.receiptId,
   note:vendorReceipts[h.id]?.note
 },b=>tasksApi.r7VendorReport(taskId,h.id,b));
 const reviewRows=data?.items.filter(x=>['EXCEPTION','UNAVAILABLE'].includes(x.status))||[];
 const ready=reviewRows.every(x=>decisions[x.id]?.decision&&
   (decisions[x.id]?.decision!=='RETURN_REWORK'||
     (decisions[x.id]?.feedback||'').trim().length>=5));
 const columns=[
   {title:'ASIN',dataIndex:'asin',key:'asin',fixed:'left',width:140},
   {title:'Seller',dataIndex:'sellerId',width:140},
   {title:'Approved ASP',dataIndex:'approvedPrice',width:140,render:v=>'₹'+v},
   {title:'Observed ASP',dataIndex:'observedPrice',width:140,render:v=>v?'₹'+v:'Unavailable'},
   {title:'Signed variance',dataIndex:'delta',width:150,
     render:v=>v==null?'Unavailable':'₹'+v},
   {title:'Classification',dataIndex:'status',width:175,render:v=>status(v||'UNAVAILABLE')},
   {title:'Approved version',dataIndex:'approvedVersion',width:160},
   {title:'Effective',dataIndex:'effectiveAtUtc',width:170,render:local},
   {title:'Tax and unit',key:'basis',width:160,
     render:(_,r)=>r.taxBasis+' / '+r.unitBasis},
   {title:'Source receipt',dataIndex:'observedReceipt',width:170,
     render:v=>v||'Not recorded'},
   {title:'Work',key:'work',fixed:'right',width:115,render:(_,r)=><div className="r7-buttons">
     {canEdit&&task.status==='IN_PROGRESS'&&
       <Button size="small" onClick={()=>setSelected(r)}>Observe</Button>}
     {mode==='management'&&task.status==='APPROVED'&&r.caseId&&
       !data.handoffs?.some(h=>h.itemId===r.id)&&
       <Button size="small" onClick={()=>setVendor(r)}>Vendor</Button>}
   </div>}
 ];
 return <section className="r7-panel" data-testid="r7-asp-task">
   <div className="r7-heading">
     <Button icon={<ArrowLeft size={14}/>} onClick={onBack}>Assignments</Button>
     <Button icon={<RefreshCw size={14}/>} onClick={reload} loading={loading}>Refresh</Button>
   </div>
   {error&&<Alert type="error" showIcon message={error}/>}
   {loading&&!data?<Spin/>:data&&<>
     <div className="r7-heading"><div><div className="r7-muted">TASKS / DLY-003</div>
       <Typography.Title level={4}>{task.title}</Typography.Title>
       <span className="r7-muted">Due {local(task.dueAtUtc)} | Revision {task.revision}</span>
     </div>{status(task.status)}</div>
     <Alert showIcon type="info" message="Inclusive ₹5 ASP tolerance"
       description={'Approved INR, '+data.policy.taxBasis+' tax, '+data.policy.unitBasis+
         '. Comparison requires effective source dates, a matching price basis and attributable observations.'}/>
     <div className="r7-heading">
       <Typography.Text type="secondary">{data.pagination.total} approved ASINs in this task</Typography.Text>
       <div className="r7-buttons">
         {canEdit&&task.status==='ASSIGNED'&&<Button onClick={()=>command('ACCEPT')}>Accept work</Button>}
         {canEdit&&task.status==='ACCEPTED'&&<Button type="primary" onClick={()=>command('START')}>Start comparison</Button>}
         {canEdit&&task.status==='REWORK'&&<Button onClick={()=>command('RESTART_REWORK')}>Start rework</Button>}
         {canEdit&&task.status==='IN_PROGRESS'&&<Button type="primary" onClick={()=>command('SUBMIT')}>Submit sealed dispute sheet</Button>}
       </div>
     </div>
     {mode==='review'&&task.status==='SUBMITTED'&&data.submitted&&<Card size="small"
       title="Line manager: independent row review" data-testid="r7-review">
       <Alert type="warning" showIcon message="Approval accepts the dispute, not the price correction"
         description="Every unavailable row must be returned for new evidence."/>
       {reviewRows.map(r=><div key={r.id} className="r7-review-row">
         <strong>{r.asin}</strong>{status(r.status)}
         <Select placeholder="Select decision" style={{minWidth:175}}
           value={decisions[r.id]?.decision} options={[
             {value:'RETURN_REWORK',label:'Return for rework'},
             ...(r.status==='EXCEPTION'?[{value:'APPROVE_DISPUTE',label:'Approve dispute'}]:[])
           ]} onChange={v=>setDecisions(prev=>({...prev,[r.id]:{...prev[r.id],decision:v}}))}/>
         <Input placeholder="Reason if returned" value={decisions[r.id]?.feedback||''}
           onChange={e=>setDecisions(prev=>({...prev,
             [r.id]:{...prev[r.id],feedback:e.target.value}}))}/>
       </div>)}
       <Button type="primary" disabled={!ready} loading={cmd.busy} onClick={reviewed}>
         Record reviewed dispute rows</Button>
     </Card>}
     {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
     <div className="r7-heading"><Typography.Title level={5}>Approved vs observed prices</Typography.Title>
       <Select value={seller} style={{minWidth:170}} onChange={v=>{setSeller(v);setPage(1);}}
         options={[{value:'',label:'All assigned sellers'},
           ...data.sellers.map(s=>({value:s.id,label:s.id}))]}/></div>
     <Table dataSource={data.items} rowKey="id" columns={columns} size="small"
       scroll={{x:1700}} pagination={{current:page,pageSize:50,total:data.pagination.total,
         showSizeChanger:false,onChange:setPage}}/>
     {!!data.handoffs?.length&&<Card size="small" title="Approved vendor-manager handoffs">
       {data.handoffs.map(h=><div className="r7-handoff" key={h.id}>
         <div><strong>{h.recipientName}</strong> {status(h.state)}
           <div className="r7-muted">Case {h.caseId} | Vendor ref {h.externalReference}</div>
           <div className="r7-muted">Requested price ₹{(Number(h.expectedPaise)/100).toFixed(2)}, due {local(h.deadlineAtUtc)}</div>
         </div>
         {mode==='employee'&&h.state==='REQUESTED'&&<div className="r7-report">
           <Input placeholder="Vendor correction receipt" value={vendorReceipts[h.id]?.receiptId||''}
             onChange={e=>setVendorReceipts(p=>({...p,[h.id]:{...p[h.id],receiptId:e.target.value}}))}/>
           <Input placeholder="External response notes" value={vendorReceipts[h.id]?.note||''}
             onChange={e=>setVendorReceipts(p=>({...p,[h.id]:{...p[h.id],note:e.target.value}}))}/>
           <Button disabled={!vendorReceipts[h.id]?.receiptId||
             (vendorReceipts[h.id]?.note||'').trim().length<12}
             onClick={()=>vendorReply(h)}>Record reported correction</Button>
         </div>}
         {mode==='employee'&&h.state==='CORRECTION_REPORTED'&&
           <Button onClick={()=>setRecheck({handoff:h,row:data.items.find(x=>x.id===h.itemId)})}>
             Recheck observed ASP</Button>}
       </div>)}
     </Card>}
     {!!data.rechecks?.length&&<Card size="small" title="Post-correction evidence">
       {data.rechecks.map(r=><div className="r7-handoff" key={r.id}>
         {local(r.observedAtUtc)} {status(r.status)} | {r.receipt}</div>)}
       <Alert type="warning" showIcon message="Reported recheck evidence is not certified marketplace correction"/>
     </Card>}
     <SourceForm item={selected} task={task} onClose={()=>setSelected(null)}
       onDone={reload} denied={denied}/>
     <SourceForm item={recheck?.row} task={task} handoff={recheck?.handoff}
       onClose={()=>setRecheck(null)} onDone={reload} denied={denied}/>
     <Drawer open={!!vendor} onClose={()=>setVendor(null)} destroyOnHidden
       width="min(96vw,520px)" title="Approved dispute vendor handoff">
       {vendor&&<div className="r7-stack">
         <Alert type="warning" showIcon message="Manual external handoff only"
           description="No marketplace price edit or vendor message is sent by this screen."/>
         <strong>{vendor.asin} | Approved ₹{vendor.approvedPrice}</strong>
         {[
           ['recipientName','Vendor manager name'],['externalReference','External case/reference'],
           ['proposedCorrection','Proposed correction INR'],
           ['dueAt','Target correction due date'],['reason','Dispute correction reason']
         ].map(([key,title])=><TextField key={key} name={title}
           type={key==='dueAt'?'datetime-local':'text'} value={vendorForm[key]}
           onChange={v=>setVendorForm(old=>({...old,[key]:v}))}/>)}
         <Button type="primary" onClick={vendorRequest} loading={cmd.busy}
           disabled={!vendorForm.recipientName||!vendorForm.externalReference||
             !vendorForm.proposedCorrection||!vendorForm.dueAt||
             vendorForm.reason.trim().length<12}>Record vendor request</Button>
       </div>}
     </Drawer>
   </>}
 </section>;
}
