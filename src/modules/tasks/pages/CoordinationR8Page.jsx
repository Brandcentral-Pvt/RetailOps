import {TaskDetailEntry} from '../components/TaskDetailModal';
import {useTaskDetail,useTaskDetailLock} from '../components/taskDetailContext';
import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Empty,Input,Select,Spin,Tag,Typography} from 'antd';
import {TaskTable as Table,TaskDrawer as Drawer,TaskCard as Card,TaskSellerSelect} from '../components/TaskWorkspaceUi';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {ArrowLeft,RefreshCw,MessagesSquare,ClipboardList} from 'lucide-react';
import {useWorkflowApi} from '../components/workflowApiContext';
import './coordinationR8.css';
const {TextArea}=Input;
const PROFILE={
  SUPPORT_CASES:{name:'Support cases and follow-ups',short:'DLY-007',kind:'CASE',label:'Provider case'},
  SELLER_COMMUNICATION:{name:'Seller communication and query resolution',
    short:'DLY-008',kind:'CONVERSATION',label:'Seller conversation'}
};
const CATEGORIES=['BUY_BOX','OOS','PRICING','PO','PAYMENT','ADVERTISING','ORDER','LISTING','OTHER'];
const PROVIDERS=['AMAZON','FLIPKART','MYNTRA','AJIO','OTHER'];
const SOURCES=['MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT'];
const CHANNELS=['WHATSAPP','PHONE','EMAIL','MEETING'];
const CASE_EVENTS=['REPLY_LOGGED','FOLLOWUP_UPDATED','ESCALATED',
  'REOPEN_REQUESTED','PROVIDER_CLOSED_REPORTED','FINAL_DISPOSITION'];
const THREAD_EVENTS=['RESPONSE_RECORDED','SELLER_ACKNOWLEDGED','CALL_SUMMARY',
  'COMMITMENT','MEETING_SCHEDULED','FOLLOWUP_UPDATED','ESCALATED','CLOSED_WITH_REASON'];
const opts=x=>x.map(value=>({value,label:value.replaceAll('_',' ')}));
const pretty=x=>x?String(x).replaceAll('_',' '):'Not recorded';
const stamp=x=>x?new Date(x).toLocaleString():'Not supplied';
const toUTC=x=>{
 const date=new Date(x);
 return Number.isFinite(date.getTime())?date.toISOString():null;
};
const reqId=()=>globalThis.crypto?.randomUUID?.().replaceAll('-','').slice(0,24)||
  'r8'+Date.now()+Math.random().toString(36).slice(2);
const status=x=><Tag color={
 ['APPROVED','RESPONDED_ON_TIME'].includes(x)?'green':
 ['ESCALATED','OVERDUE_UNANSWERED','RESPONDED_LATE'].includes(x)?'orange':
 x==='PROVIDER_CLOSED_UNVERIFIED'?'red':'blue'}>{pretty(x)}</Tag>;
const twoModes=['employee','review','management'];
function useAction(done,denied){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState(null);
 const taskDetail=useTaskDetail();useTaskDetailLock(busy||Boolean(pending));
 const execute=async(name,body,fn)=>{
   if(busy)return false;
   const input=pending?.name===name?pending.body:{requestId:reqId(),...body};
   setBusy(true);setError('');
   try{
     const response=await fn(input);
     setPending(null);await done?.(response.data);taskDetail?.changed();
     return true;
   }catch(e){
     setError(e?.message||'Task coordination operation failed.');
     if([401,403].includes(e?.status)){setPending(null);denied?.();}
     else if(!e?.status||e.status>=500)setPending({name,body:input});
     else setPending(null);
     return false;
   }finally{setBusy(false);}
 };
 return {busy,error,pending,execute};
}
const Field=({label,value,onChange,rows=0,type='text',placeholder='',maxLength=2000})=>
 <label className="r8-field">{label}
   {rows?<TextArea rows={rows} value={value} onChange={e=>onChange(e.target.value)}
     maxLength={maxLength} placeholder={placeholder}/>:
     <Input value={value} type={type} maxLength={maxLength}
       onChange={e=>onChange(e.target.value)} placeholder={placeholder}/>}
 </label>;
function NewRecordDrawer({task,profile,sellers,onDone,onClose,denied}){
 const tasksApi=useWorkflowApi();
 const blank=()=>({
   sellerId:'',provider:'AMAZON',providerAccountId:'',externalCaseId:'',
   category:'OTHER',subject:'',description:'',externalReceipt:'',
   reportedAt:'',nextAction:'',nextFollowup:'',
   sourceAccountId:'',externalThreadId:'',contactLabel:'',channel:'EMAIL',
   receivedAt:'',meetingAt:'',sourceReceipt:'',sourceKey:'MANUAL_CONTACT',
   linkedProfile:'',linkedTaskId:'',linkedItemId:''
 });
 const [form,setForm]=useState(blank),[existing,setExisting]=useState(null),
   [lookupBusy,setLookupBusy]=useState(false),[lookupError,setLookupError]=useState('');
 const command=useAction(async()=>{await onDone();onClose();},denied);
 const isCase=profile==='SUPPORT_CASES';
 const seller=sellers.find(x=>x.id===form.sellerId);
 const edit=(key,value)=>{setForm(x=>({...x,[key]:value}));setExisting(null);};
 const identity=()=>{
   if(!seller)return null;
   return isCase?{kind:'CASE',sellerId:seller.id,marketplace:seller.marketplace,
     provider:form.provider,providerAccountId:form.providerAccountId,
     externalCaseId:form.externalCaseId}:
     {kind:'CONVERSATION',sellerId:seller.id,marketplace:seller.marketplace,
       sourceAccountId:form.sourceAccountId,externalThreadId:form.externalThreadId};
 };
 const findExisting=async()=>{
   const query=identity();
   if(!query)return;
   setLookupBusy(true);setLookupError('');
   try{const res=await tasksApi.r8FindExisting(task.id,query);
     setExisting(res.data);
   }catch(e){setLookupError(e?.message||'External identity lookup unavailable.');
     if([401,403].includes(e?.status))denied?.();}
   finally{setLookupBusy(false);}
 };
 const linked=form.linkedProfile?{
   linkedProfile:form.linkedProfile,linkedTaskId:form.linkedTaskId,
   linkedItemId:form.linkedItemId}:{};
 const create=()=>{
   if(!seller)return;
   const data=isCase?{
     sellerId:seller.id,marketplace:seller.marketplace,
     provider:form.provider,providerAccountId:form.providerAccountId,
     externalCaseId:form.externalCaseId,category:form.category,
     subject:form.subject,description:form.description,ownerId:task.assignedTo,
     externalReceipt:form.externalReceipt,reportedAtUtc:toUTC(form.reportedAt),
     nextAction:form.nextAction,nextFollowUpAtUtc:toUTC(form.nextFollowup),...linked
   }:{
     sellerId:seller.id,marketplace:seller.marketplace,
     sourceAccountId:form.sourceAccountId,externalThreadId:form.externalThreadId,
     contactLabel:form.contactLabel,channel:form.channel,
     category:form.category,ownerId:task.assignedTo,subject:form.subject,
     receivedAtUtc:toUTC(form.receivedAt),
     ...(form.meetingAt?{meetingAtUtc:toUTC(form.meetingAt)}:{}),
     nextAction:form.nextAction,nextFollowUpAtUtc:toUTC(form.nextFollowup),
     sourceReceipt:form.sourceReceipt,sourceKey:form.sourceKey,...linked
   };
   return command.execute('create',{expectedRevision:task.revision,
     [isCase?'caseData':'conversation']:data},
     payload=>isCase?tasksApi.r8CreateCase(task.id,payload):
       tasksApi.r8CreateConversation(task.id,payload));
 };
 const minimum=!!seller&&form.subject.trim().length>=5&&
   form.nextAction.trim().length>=5&&form.nextFollowup&&
   (isCase?form.providerAccountId&&form.externalCaseId&&
     form.externalReceipt&&form.reportedAt&&form.description.trim().length>=12:
     form.sourceAccountId&&form.externalThreadId&&form.contactLabel&&
     form.sourceReceipt&&form.sourceKey&&form.receivedAt&&
     (form.channel!=='MEETING'||form.meetingAt))&&
   (!form.linkedProfile||(form.linkedTaskId&&form.linkedItemId));
 return <Drawer locked={Boolean(command.busy||command.pending)} open onClose={onClose} title={'Document '+(isCase?'external provider case':'incoming seller query')}
   width="min(96vw,560px)" destroyOnHidden>
   <div className="r8-stack" data-testid="r8-new-record">
     <Alert type="warning" showIcon message="External activity is recorded, not performed"
       description="RetailOps does not open a portal ticket, send a message or verify resolution automatically."/>
     <label className="r8-field">Authorized seller
       <Select showSearch optionFilterProp="label" value={form.sellerId||undefined}
         onChange={v=>edit('sellerId',v)}
         options={sellers.map(s=>({value:s.id,label:s.id+' | '+s.marketplace}))}/></label>
     {isCase?<div className="r8-two">
       <label className="r8-field">Case provider
         <Select value={form.provider} options={opts(PROVIDERS)}
           onChange={v=>edit('provider',v)}/></label>
       <Field label="Provider account" value={form.providerAccountId}
         onChange={v=>edit('providerAccountId',v)}/>
       <Field label="External case ID" value={form.externalCaseId}
         onChange={v=>edit('externalCaseId',v)}/>
       <Field label="External portal receipt" value={form.externalReceipt}
         onChange={v=>edit('externalReceipt',v)}/>
       <Field label="Case reported at" type="datetime-local" value={form.reportedAt}
         onChange={v=>edit('reportedAt',v)}/>
     </div>:<div className="r8-two">
       <Field label="Seller contact label (no credentials)" value={form.contactLabel}
         onChange={v=>edit('contactLabel',v)}/>
       <Field label="Communication account" value={form.sourceAccountId}
         onChange={v=>edit('sourceAccountId',v)}/>
       <Field label="External conversation reference" value={form.externalThreadId}
         onChange={v=>edit('externalThreadId',v)}/>
       <label className="r8-field">Communication channel
         <Select value={form.channel} options={opts(CHANNELS)}
           onChange={v=>edit('channel',v)}/></label>
       <label className="r8-field">Received evidence source
         <Select value={form.sourceKey} options={opts(
           ['MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT'])}
           onChange={v=>edit('sourceKey',v)}/></label>
       <Field label="Incoming source receipt" value={form.sourceReceipt}
         onChange={v=>edit('sourceReceipt',v)}/>
       <Field label="Incoming request time" type="datetime-local" value={form.receivedAt}
         onChange={v=>edit('receivedAt',v)}/>
       {form.channel==='MEETING'&&<Field label="Explicit meeting schedule" type="datetime-local"
         value={form.meetingAt} onChange={v=>edit('meetingAt',v)}/>}
     </div>}
     <Button onClick={findExisting} loading={lookupBusy} disabled={!seller||
       (isCase?!(form.providerAccountId&&form.externalCaseId):
         !(form.sourceAccountId&&form.externalThreadId))}>
       Check exact existing {isCase?'provider case':'seller thread'}
     </Button>
     {existing&&<Alert showIcon type={existing.found?'info':'success'}
       message={existing.found?'Existing exact record found':'No exact record in authorized scope'}
       description={existing.found?
         'ID '+existing.record?.externalId+
           ', owner '+existing.record?.ownerId+', status '+existing.record?.status+
           '. Same-owner work is linked instead of opening a duplicate.':
         'Continue only if the external case or seller conversation was actually recorded.'}/>}
     {lookupError&&<Alert showIcon type="error" message={lookupError}/>}
     <label className="r8-field">Issue or query category
       <Select value={form.category} options={opts(CATEGORIES)}
         onChange={v=>edit('category',v)}/></label>
     <Field label={isCase?'Case subject':'Seller query subject'} value={form.subject}
       onChange={v=>edit('subject',v)}/>
     {isCase&&<Field label="Provider case description" value={form.description} rows={3}
       onChange={v=>edit('description',v)}/>}
     <Field label="Current responsible next action" value={form.nextAction} rows={2}
       onChange={v=>edit('nextAction',v)}/>
     <Field label="Next scheduled follow-up" type="datetime-local"
       value={form.nextFollowup} onChange={v=>edit('nextFollowup',v)}/>
     <label className="r8-field">Link an existing business issue (optional)
       <Select allowClear placeholder="No cross-workspace link"
         value={form.linkedProfile||undefined}
         options={opts(['BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION'])}
         onChange={v=>edit('linkedProfile',v||'')}/></label>
     {form.linkedProfile&&<div className="r8-two">
       <Field label="Existing task ID" value={form.linkedTaskId}
         onChange={v=>edit('linkedTaskId',v)}/>
       <Field label="Existing catalog item ID" value={form.linkedItemId}
         onChange={v=>edit('linkedItemId',v)}/>
     </div>}
     {command.error&&<Alert type="error" showIcon message={command.error}/>}
     <Button type="primary" block onClick={create} loading={command.busy}
       disabled={!minimum}>
       {command.pending?'Retry original recorded command':
         isCase?'Register or link provider case':'Register incoming seller request'}
     </Button>
   </div>
 </Drawer>;
}

function EventDrawer({item,task,profile,approvedSources,canWrite,onClose,onDone,denied}){
 const tasksApi=useWorkflowApi();
 const isCase=profile==='SUPPORT_CASES',sourceId=isCase?item.caseId:item.conversationId;
 const [timeline,setTimeline]=useState(null),[loading,setLoading]=useState(true),
   [error,setError]=useState(''),[f,setF]=useState({
     eventType:isCase?'FOLLOWUP_UPDATED':'FOLLOWUP_UPDATED',eventAt:'',
     note:'',sourceKey:approvedSources[0]||'',externalReceipt:'',
     nextAction:item.caseNextAction||item.threadNextAction||'',nextFollowup:''
   });
 const change=(key,value)=>setF(prev=>({...prev,[key]:value}));
 const loadTimeline=useCallback(async()=>{
   setLoading(true);
   try{
     const result=isCase?await tasksApi.r8CaseTimeline(task.id,sourceId):
       await tasksApi.r8ConversationTimeline(task.id,sourceId);
     setTimeline(result.data);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'Could not load source event history.');}
   finally{setLoading(false);}
 },[isCase,sourceId,task.id,denied]);
 const command=useAction(async()=>{await onDone();await loadTimeline();},denied);
 useEffect(()=>{void loadTimeline();},[loadTimeline]);
 const record=()=>command.execute('event',{
   expectedRevision:task.revision,
   event:{eventType:f.eventType,eventAtUtc:toUTC(f.eventAt),
     note:f.note,sourceKey:f.sourceKey,
     ...(f.externalReceipt?{externalReceipt:f.externalReceipt}:{}),
     nextAction:f.nextAction,nextFollowUpAtUtc:toUTC(f.nextFollowup),
     businessVerified:false}
 },payload=>isCase?tasksApi.r8CaseEvent(task.id,sourceId,payload):
   tasksApi.r8ConversationEvent(task.id,sourceId,payload));
 const events=timeline?.events||[];
 const scope=isCase?timeline?.case:timeline?.conversation;
 return <Drawer locked={Boolean(command.busy||command.pending)} open width="min(96vw,600px)" destroyOnHidden onClose={onClose}
   title={(isCase?'Provider case':'Seller conversation')+' event timeline'}>
   <div className="r8-stack" data-testid="r8-event-timeline">
     {error&&<Alert type="error" showIcon message={error}/>}
     {loading&&!timeline?<Spin/>:timeline&&<>
       <div><strong>{scope?.subject}</strong>
         <div className="r8-muted">Current state {pretty(scope?.status)}</div></div>
       {!isCase&&<Alert showIcon type={
         scope?.response?.state==='OVERDUE_UNANSWERED'?'warning':'info'}
         message={'Response clock: '+pretty(scope?.response?.state)}
         description={'Response due '+stamp(scope?.responseDueAtUtc)+
           '. A response recorded manually does not confirm delivery or resolve the linked issue.'}/>}
       {isCase&&<Alert showIcon type="warning"
         message="A provider closed case is not a verified business recovery"
         description="Keep the next verification, reopening or escalation action visible until the related issue has independent evidence."/>}
       {canWrite&&<Card size="small" title="Document an externally performed action">
         <div className="r8-stack">
           <label className="r8-field">Action
             <Select value={f.eventType} onChange={v=>change('eventType',v)}
               options={opts(isCase?CASE_EVENTS:THREAD_EVENTS)}/></label>
           <label className="r8-field">Evidence source
             <Select value={f.sourceKey} onChange={v=>change('sourceKey',v)}
               options={opts(approvedSources)}/></label>
           <Field label="External event occurred at" type="datetime-local"
             value={f.eventAt} onChange={v=>change('eventAt',v)}/>
           <Field label="Event summary and evidence" value={f.note} rows={3}
             onChange={v=>change('note',v)}/>
           <Field label="External portal or message receipt, if available" value={f.externalReceipt}
             onChange={v=>change('externalReceipt',v)}/>
           <Field label="Accountable next action" value={f.nextAction} rows={2}
             onChange={v=>change('nextAction',v)}/>
           <Field label="Next follow-up date and time" type="datetime-local"
             value={f.nextFollowup} onChange={v=>change('nextFollowup',v)}/>
           {command.error&&<Alert type="error" showIcon message={command.error}/>}
           <Button block type="primary" loading={command.busy} onClick={record}
             disabled={!f.sourceKey||!f.eventAt||f.note.trim().length<8||
               f.nextAction.trim().length<5||!f.nextFollowup}>
             {command.pending?'Retry identical event record':'Record action without sending a message'}
           </Button>
         </div>
       </Card>}
       <Typography.Title level={5}>Attributed event history</Typography.Title>
       {events.length?events.map(e=><div key={e.id} className="r8-event">
         <div className="r8-heading"><strong>{pretty(e.type)}</strong>
           {status(e.sourceKey)}</div>
         <p>{e.note}</p>
         <div className="r8-muted">Occurred {stamp(e.eventAtUtc)}</div>
         <div className="r8-muted">Recorded {stamp(e.recordedAtUtc)} by {e.actorId}</div>
         <div className="r8-muted">External receipt: {e.externalReceipt||'Not provided'}</div>
       </div>):<Empty description="No source timeline events"/>}
       {isCase&&!!timeline.linkedIssues?.length&&<Card size="small"
         title="Linked business issues">
         {timeline.linkedIssues.map(x=><p key={x.taskId+x.itemId}>
           {pretty(x.profileKey)} | Task {x.taskId} | Item {x.itemId}</p>)}
       </Card>}
     </>}
   </div>
 </Drawer>;
}

function RawTaskFrame({taskId,profile,mode,onBack,denied}){
 const tasksApi=useWorkflowApi();
 const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),
   [page,setPage]=useState(1),[seller,setSeller]=useState(''),
   [adding,setAdding]=useState(false),[eventItem,setEventItem]=useState(null),
   [reviewNote,setReviewNote]=useState(''),[sealed,setSealed]=useState(null),
   [sealedError,setSealedError]=useState('');
 const reload=useCallback(async()=>{
   setLoading(true);
   try{
     const response=await tasksApi.r8Task(taskId,{page,limit:50,sellerId:seller});
     setData(response.data);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'Coordination task unavailable.');}
   finally{setLoading(false);}
 },[taskId,page,seller,denied]);
 useEffect(()=>{void reload();},[reload]);
 const task=data?.task,canWrite=mode==='employee'&&task?.status==='IN_PROGRESS';
 const isReview=mode==='review'&&task?.status==='SUBMITTED';
 useEffect(()=>{
   if(!isReview){setSealed(null);return undefined;}
   let live=true;setSealedError('');
   tasksApi.r8Submission(taskId).then(r=>{
     if(!live)return;
     if(!r.data?.complete||r.data?.submission?.id!==data.submission?.id)
       throw new Error('The latest immutable report differs from the review queue.');
     setSealed(r.data);
   }).catch(e=>{
     if(!live)return;
     setSealed(null);setSealedError(e?.message||'Immutable case report unavailable.');
     if([401,403].includes(e?.status))denied();
   });
   return()=>{live=false;};
 },[taskId,isReview,data?.submission?.id,denied]);
 const command=useAction(reload,denied);
 const transition=action=>command.execute('command:'+action,
   {expectedRevision:task.revision,action},
   body=>tasksApi.r8Command(taskId,body));
 const acceptReview=decision=>command.execute('review:'+decision,
   {expectedRevision:task.revision,submissionId:sealed.submission.id,
     decision,feedback:reviewNote.trim()||null},
   body=>tasksApi.r8Review(taskId,body));
 const columns=[
   {title:'Seller',dataIndex:'sellerId',width:150,fixed:'left'},
   {title:profile==='SUPPORT_CASES'?'Provider case ID':'Seller thread ID',
     key:'external',width:180,render:(_,r)=><strong>{
       profile==='SUPPORT_CASES'?r.externalCaseId:r.externalThreadId}</strong>},
   {title:'Source or channel',width:165,key:'source',
     render:(_,r)=>profile==='SUPPORT_CASES'?r.provider:pretty(r.channel)},
   {title:'Case or query subject',width:235,key:'subject',
     render:(_,r)=>r.caseSubject||r.threadSubject},
   {title:'Category',width:130,key:'category',
     render:(_,r)=>pretty(r.caseCategory||r.threadCategory)},
   {title:'Current status',width:190,key:'status',
     render:(_,r)=>status(r.caseStatus||r.threadStatus)},
   ...(profile==='SELLER_COMMUNICATION'?[
     {title:'Response due',dataIndex:'responseDueAtUtc',width:195,
       render:stamp},
     {title:'Response clock',key:'response',width:195,
       render:(_,r)=>status(r.response?.state)}
   ]:[{title:'Last provider reply',dataIndex:'lastProviderReplyAtUtc',
     width:185,render:stamp}]),
   {title:'Next follow-up',width:190,key:'followup',
     render:(_,r)=>stamp(r.caseNextFollowUpAtUtc||r.threadNextFollowUpAtUtc)},
   {title:'Next accountable action',width:280,key:'next',
     render:(_,r)=>r.caseNextAction||r.threadNextAction},
   {title:'Timeline',key:'timeline',width:145,fixed:'right',
     render:(_,r)=><Button size="small" onClick={()=>setEventItem(r)}>
       {canWrite?'View / record':'View history'}</Button>}
 ];
 return <section className="r8-panel" data-testid="r8-task-frame">
   <div className="r8-heading">
     <Button onClick={onBack} icon={<ArrowLeft size={15}/>}>Assignments</Button>
     <Button onClick={reload} loading={loading} icon={<RefreshCw size={15}/>}>Refresh</Button>
   </div>
   {error&&<Alert showIcon type="error" message={error}/>}
   {loading&&!data?<Spin/>:data&&<>
     <div className="r8-heading">
       <div><div className="r8-muted">{PROFILE[profile].short} | Version {task.versionId}</div>
         <Typography.Title level={4}>{task.title}</Typography.Title>
         <span className="r8-muted">Due {stamp(task.dueAtUtc)} | Revision {task.revision}</span>
       </div>{status(task.status)}
     </div>
     <Alert showIcon type="warning"
       message={profile==='SUPPORT_CASES'?
         'Daily case review is not the same as fixing the linked issue':
         'A timely recorded response is not delivery confirmation or query resolution'}
       description={profile==='SUPPORT_CASES'?
         'Provider account and case ID are verified by exact recorded identity. A provider closed status is tracked as unverified until its underlying business issue is independently checked.':
         'Response deadlines follow approved numeric channel targets. All phone, email and WhatsApp delivery remains unverified without an integrated delivery provider.'}/>
     <div className="r8-heading">
       <Typography.Text type="secondary">
         {data.pagination?.total||0} registered items in this task
       </Typography.Text>
       <div data-task-section="actions" className="r8-actions">
         {mode==='employee'&&task.status==='ASSIGNED'&&
           <Button type="primary" onClick={()=>transition('ACCEPT')}>Accept work</Button>}
         {mode==='employee'&&task.status==='ACCEPTED'&&
           <Button type="primary" onClick={()=>transition('START')}>Start monitoring</Button>}
         {mode==='employee'&&task.status==='REWORK'&&
           <Button onClick={()=>transition('RESTART_REWORK')}>Start rework</Button>}
         {canWrite&&<Button onClick={()=>setAdding(true)}>
           {profile==='SUPPORT_CASES'?'Register / link provider case':'Record incoming seller query'}
         </Button>}
         {canWrite&&<Button type="primary" onClick={()=>transition('SUBMIT')}>
           Submit daily reviewed work</Button>}
       </div>
     </div>
     {command.error&&<Alert showIcon type="error" message={command.error}/>}
     {isReview&&<Card size="small" title="Independent daily follow-up review"
       data-testid="r8-independent-review">
       <Alert showIcon type="info" message="Accept work, not external case resolution or message delivery"
         description="Review the exact sealed case or seller thread snapshot. Return incomplete follow-ups for current employee action."/>
       {sealedError&&<Alert showIcon type="error" message={sealedError}/>}
       {!sealed?<Spin/>:<>
         <Typography.Text type="secondary">
           {sealed.rows.length} original submitted records, hash {sealed.submission.snapshotHash}
         </Typography.Text>
         <div className="r8-sealed">
           {sealed.rows.map((r,i)=><div key={r.bindingId||i}>
             <strong>{r.externalCaseId||r.externalThreadId}</strong> | {r.sellerId}
             <span className="r8-muted"> {pretty(r.caseStatus||r.threadStatus)} </span>
             <span className="r8-muted">Next: {r.caseNextAction||r.threadNextAction}</span>
           </div>)}
         </div>
         <Field label="Reviewer feedback (required for rework)" rows={2}
           value={reviewNote} onChange={setReviewNote}/>
         <div className="r8-actions">
           <Button type="primary" onClick={()=>acceptReview('APPROVE_WORK')}>
             Accept documented work</Button>
           <Button onClick={()=>acceptReview('RETURN_REWORK')}
             disabled={reviewNote.trim().length<8}>Return for rework</Button>
         </div>
       </>}
     </Card>}
     <div className="r8-heading">
       <Typography.Title data-task-section="items" level={5}>
         {profile==='SUPPORT_CASES'?'Account-qualified support case queue':
           'Seller conversations, response clocks and follow-ups'}
       </Typography.Title>
       <Select style={{minWidth:175}} value={seller} onChange={v=>{
         setSeller(v);setPage(1);
       }} options={[{value:'',label:'All assigned sellers'},
         ...data.sellers.map(s=>({value:s.id,label:s.id}))]}/>
     </div>
     <Table size="small" dataSource={data.items} rowKey="bindingId" columns={columns}
       scroll={{x:profile==='SUPPORT_CASES'?1600:1800}}
       pagination={{current:page,pageSize:50,total:data.pagination?.total||0,
         showSizeChanger:false,onChange:setPage}}/>
     {data.reviews?.length>0&&<Card size="small" title="Independent review history">
       {data.reviews.map(x=><p key={x.id}>{status(x.decision)}
         {' '} {stamp(x.createdAtUtc)} | {x.feedback||'No feedback'}</p>)}
     </Card>}
     {adding&&<NewRecordDrawer task={task} profile={profile}
       sellers={data.sellers} onDone={reload} onClose={()=>setAdding(false)} denied={denied}/>}
     {eventItem&&<EventDrawer item={eventItem} task={task} profile={profile}
       approvedSources={data.policy?.approvedSourceKeys||[]}
       canWrite={canWrite} onClose={()=>setEventItem(null)}
       onDone={reload} denied={denied}/>}
   </>}
 </section>;
}

function ManagerSetup({profile,onOpen,denied}){
 const tasksApi=useWorkflowApi();
 const [versions,setVersions]=useState([]),[chosen,setChosen]=useState(''),
   [people,setPeople]=useState([]),[sellers,setSellers]=useState([]),
   [tasks,setTasks]=useState([]),[definition,setDefinition]=useState(null),
   [pinned,setPinned]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const [config,setConfig]=useState({
   sources:[],fallbackQueue:'',whatsapp:'',phone:'',email:''
 });
 const [assignment,setAssignment]=useState({
   assigneeId:'',reviewerId:'',sellerIds:[],dueAt:''
 });
 const refresh=useCallback(async()=>{
   setLoading(true);
   try{
     const [vs,users,ss,work]=await Promise.all([
       tasksApi.canonicalVersions({limit:100}),tasksApi.canonicalOptions({limit:100}),
       tasksApi.taskSellerSeed(),tasksApi.r8Tasks(profile,'management')
     ]);
     setVersions((vs.data?.versions||[]).filter(x=>x.profileKey===profile));
     setPeople(users.data?.users||[]);
     const raw=ss.data?.sellers||ss.data?.items||ss.data||[];
     setSellers(Array.isArray(raw)?raw.map(x=>({
       id:x.Id||x.id,name:x.Name||x.name,
       marketplace:x.Marketplace||x.marketplace
     })):[]);
     setTasks(work.data?.tasks||[]);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'R8 management data unavailable.');}
   finally{setLoading(false);}
 },[profile,denied]);
 useEffect(()=>{void refresh();},[refresh]);
 const selected=versions.find(x=>x.id===chosen);
 useEffect(()=>{
   if(!selected){setDefinition(null);setPinned(null);return undefined;}
   let alive=true;
   Promise.all([tasksApi.canonicalVersion(selected.templateId,selected.id),
     selected.status==='PUBLISHED'?tasksApi.r8Policy(selected.id):Promise.resolve(null)])
     .then(([d,p])=>{
       if(!alive)return;
       const def=d.data?.definition||null;
       setDefinition(def);setPinned(p?.data?.config||null);
       setAssignment(x=>({...x,reviewerId:def?.policy?.review?.reviewerId||'',
         assigneeId:'',sellerIds:[]}));
     }).catch(e=>{if(alive){if([401,403].includes(e?.status))denied();
       else setError(e?.message||'Approved template unavailable.');}});
   return()=>{alive=false;};
 },[selected?.id,selected?.status,denied]);
 const cmd=useAction(async result=>{
   if(result?.id)onOpen(result.id);
   await refresh();
 },denied);
 const set=(key,value)=>setConfig(x=>({...x,[key]:value}));
 const setAssign=(key,value)=>setAssignment(x=>({...x,[key]:value}));
 const publish=()=>cmd.execute('publish',{
   expectedRevision:selected.revision,
   configuration:{
     clockMode:'ELAPSED_UTC',
     responseTargetsMinutes:profile==='SUPPORT_CASES'?null:{
       WHATSAPP:Number(config.whatsapp),PHONE:Number(config.phone),EMAIL:Number(config.email)
     },
     meetingMode:'EXPLICIT_MEETING_TIME',
     approvedSourceKeys:config.sources,requiresNextAction:true,
     fallbackQueue:config.fallbackQueue
   }
 },body=>tasksApi.r8Publish(chosen,body));
 const assign=()=>cmd.execute('assign',{
   expectedRevision:0,versionId:chosen,assigneeId:assignment.assigneeId,
   reviewerId:assignment.reviewerId,sellerIds:assignment.sellerIds,
   dueAtUtc:toUTC(assignment.dueAt)
 },tasksApi.r8Assign);
 return <div className="r8-stack" data-testid="r8-manager">
   <Card size="small" title={'Reviewed '+PROFILE[profile].short+' policy and assignments'}
     extra={<Button size="small" onClick={refresh} loading={loading}>Refresh</Button>}>
     <div className="r8-stack">
       <Alert showIcon type="warning"
         message="Channel response clocks and authorized recipients require reviewed values"
         description={profile==='SELLER_COMMUNICATION'?
           'The workbook describes WhatsApp within 1 to 2 hours, phone immediate or same day, meetings as scheduled and email within 24 hours. Confirm explicit numeric elapsed-time targets rather than assuming business hours.':
           'The workbook has no universal support-case response SLA. Each case needs its own next follow-up time, action and accountable owner.'}/>
       <label className="r8-field">Canonical profile template version
         <Select showSearch optionFilterProp="label" value={chosen||undefined}
           placeholder={'Select '+PROFILE[profile].short+' version'} onChange={setChosen}
           options={versions.map(v=>({value:v.id,
             label:v.name+' v'+v.version+' ('+v.status+')'}))}/></label>
       {selected&&<div className="r8-muted">
         {pretty(selected.status)} | Version {selected.id} | No automatic messaging
       </div>}
       {selected?.status==='DRAFT'&&<>
         <label className="r8-field">Approved external evidence types
           <Select mode="multiple" value={config.sources} options={opts(SOURCES)}
             onChange={v=>set('sources',v)}/></label>
         <Field label="Escalation fallback queue" value={config.fallbackQueue}
           onChange={v=>set('fallbackQueue',v)}/>
         {profile==='SELLER_COMMUNICATION'&&<div className="r8-two">
           <Field label="WhatsApp target (elapsed minutes)" type="number"
             value={config.whatsapp} onChange={v=>set('whatsapp',v)}/>
           <Field label="Phone target (elapsed minutes)" type="number"
             value={config.phone} onChange={v=>set('phone',v)}/>
           <Field label="Email target (elapsed minutes)" type="number"
             value={config.email} onChange={v=>set('email',v)}/>
         </div>}
         <Button type="primary" onClick={publish} loading={cmd.busy}
           disabled={!selected.readiness?.policyComplete||!config.sources.length||
             !config.fallbackQueue||
             (profile==='SUPPORT_CASES'&&!config.sources.includes('MANUAL_PORTAL'))||
             (profile==='SELLER_COMMUNICATION'&&
               (!config.whatsapp||!config.phone||!config.email))}>
           Publish reviewed response and evidence policy</Button>
       </>}
       {selected?.status==='PUBLISHED'&&pinned&&<>
         {pinned.responseTargetsMinutes&&<Alert showIcon type="info"
           message="Published channel response targets"
           description={Object.entries(pinned.responseTargetsMinutes)
             .map(([key,value])=>pretty(key)+': '+value+' minutes').join(' | ')}/>}
         <Typography.Title level={5}>Assign current seller portfolio</Typography.Title>
         <div className="r8-two">
           <label className="r8-field">Assigned employee
             <Select showSearch optionFilterProp="label"
               value={assignment.assigneeId||undefined}
               options={people.filter(u=>u.canExecute&&
                 definition?.policy?.assignment?.assigneeIds?.includes(u.id))
                 .map(u=>({value:u.id,label:u.name}))}
               onChange={v=>setAssign('assigneeId',v)}/></label>
           <label className="r8-field">Independent reviewer
             <Select disabled value={assignment.reviewerId||undefined}
               options={people.filter(u=>u.canReview).map(u=>({value:u.id,label:u.name}))}/></label>
           <label className="r8-field">Authorized seller assignments
             <TaskSellerSelect onDenied={denied} aria-label="Assigned seller scope" mode="multiple" value={assignment.sellerIds}
               options={sellers.map(s=>({value:s.id,
                 label:s.name+' ('+s.marketplace+')'}))}
               onChange={v=>setAssign('sellerIds',v)}/></label>
           <Field label="Task review due date and time" type="datetime-local"
             value={assignment.dueAt} onChange={v=>setAssign('dueAt',v)}/>
         </div>
         <Button type="primary" onClick={assign} loading={cmd.busy}
           disabled={!assignment.assigneeId||!assignment.reviewerId||
             !assignment.sellerIds.length||!assignment.dueAt}>
           Assign source-linked seller coordination</Button>
       </>}
     </div>
   </Card>
   {cmd.error&&<Alert type="error" showIcon message={cmd.error}/>}
   {error&&<Alert type="error" showIcon message={error}/>}
   <Card size="small" title="Existing authorized tasks">
     {tasks.length?tasks.map(t=><Button key={t.id} block
       onClick={()=>onOpen(t.id)}>{t.title} | {pretty(t.status)} | {t.id.slice(0,8)}</Button>):
       <Empty description="No authorized case or seller coordination assignments"/>}
   </Card>
 </div>;
}
function TaskFrame(props){
 return <TaskDetailEntry taskId={props.taskId} mode={props.mode} onBack={props.onBack} onDenied={props.denied} render={(onBack,onDenied)=><RawTaskFrame {...props} onBack={onBack} denied={onDenied}/>}/>;
}
export function TaskDetailWork({taskId,mode,onBack,onDenied,profileKey}){
 return <RawTaskFrame taskId={taskId} mode={mode} onBack={onBack} denied={onDenied} profile={profileKey}/>;
}

export default function CoordinationR8Page({profileKey='SUPPORT_CASES'}){
 const tasksApi=useWorkflowApi();
 const profile=PROFILE[profileKey]?profileKey:'SUPPORT_CASES';
 const {user,hasPermission}=useAuth();
 const [params,setParams]=useSearchParams(),navigate=useNavigate();
 const [mode,setMode]=useState(twoModes.includes(params.get('mode'))?
   params.get('mode'):'employee');
 const [selected,setSelected]=useState(params.get('task')||'');
 const [state,setState]=useState('loading'),[error,setError]=useState(''),
   [tasks,setTasks]=useState([]),[loading,setLoading]=useState(false);
 const actorId=user?.Id||user?.id||user?._id;
 const denied=useCallback(()=>{setState('denied');setTasks([]);setSelected('');},[]);
 useEffect(()=>{
   if(!actorId)return undefined;
   let live=true;
   tasksApi.r8Status().then(r=>{if(live)setState(r.data?.enabled?'ready':'disabled');})
     .catch(e=>{if(live){setState([401,403].includes(e?.status)?'denied':'error');
       setError(e?.message||'Shared case and seller inbox status unavailable.');}});
   return()=>{live=false;};
 },[actorId]);
 const load=useCallback(async()=>{
   if(state!=='ready')return;
   setLoading(true);
   try{const r=await tasksApi.r8Tasks(profile,mode);
     setTasks(r.data?.tasks||[]);setError('');
   }catch(e){if([401,403].includes(e?.status))denied();
     else setError(e?.message||'Authorized coordination assignments unavailable.');}
   finally{setLoading(false);}
 },[state,profile,mode,denied]);
 useEffect(()=>{if(mode!=='management')void load();},[load,mode]);
 const open=id=>{
   setSelected(id);
   const next=new URLSearchParams(params);next.set('task',id);setParams(next);
 };
 const back=()=>{
   setSelected('');
   const next=new URLSearchParams(params);next.delete('task');setParams(next);
   void load();
 };
 const switchMode=value=>{
   setMode(value);setSelected('');
   const next=new URLSearchParams(params);
   next.set('mode',value);next.delete('task');setParams(next);
 };
 if(state==='loading')return <div className="r8-panel"><Spin/></div>;
 if(state==='disabled')return <Alert type="info" showIcon
   message="Canonical support and seller communication workspaces are disabled"
   description="Migration130 and reviewed response clocks must be accepted before enabling R8."/>;
 if(state==='denied')return <Alert type="error" showIcon
   message="Current case or seller task authorization has been revoked"/>;
 if(state==='error')return <Alert type="error" showIcon message={error}/>;
 return <main className="r8-workspace">
   <div className="r8-heading">
     <div><div className="r8-muted">TASKS / {PROFILE[profile].short}</div>
       <Typography.Title level={3}>{PROFILE[profile].name}</Typography.Title>
       <p className="r8-muted">External provider accounts, current seller permissions,
         explicit follow-ups and independent work review</p></div>
     <Button onClick={()=>navigate('/tasks/my-day')}>Back to Tasks</Button>
   </div>
   <div className="r8-actions r8-modes">
     {twoModes.filter(x=>x==='employee'||(x==='review'&&
       hasPermission('tasks_approve'))||(x==='management'&&
       hasPermission('tasks_manage'))).map(x=><Button key={x}
       type={mode===x?'primary':'default'} onClick={()=>switchMode(x)}>
       {x==='employee'?'My work':x==='review'?'Review work':'Operations'}
     </Button>)}
   </div>
   {selected?<TaskFrame taskId={selected} profile={profile} mode={mode}
     onBack={back} denied={denied}/>:
     mode==='management'?<ManagerSetup profile={profile} onOpen={open} denied={denied}/>:
     <section className="r8-panel" data-testid="r8-task-list">
       <div className="r8-heading">
         <Typography.Title level={5}>
           {mode==='review'?'Sealed daily source reports':'My assigned case and seller workflows'}
         </Typography.Title>
         <Button onClick={load} icon={<RefreshCw size={15}/>}
           loading={loading}>Refresh</Button>
       </div>
       {error&&<Alert type="error" showIcon message={error}/>}
       {loading?<Spin/>:tasks.length?tasks.map(t=><Card size="small" key={t.id}
         hoverable onClick={()=>open(t.id)}>
         <div className="r8-heading"><div><strong>{t.title}</strong>
           <div className="r8-muted">{t.id} | Due {stamp(t.dueAtUtc)}</div>
         </div>{status(t.status)}</div>
       </Card>):<Empty description="No authorized case or communication tasks"/>}
     </section>}
   <div className="r8-muted">
     {profile==='SUPPORT_CASES'?<ClipboardList size={15}/>:<MessagesSquare size={15}/>}
     {' '} Daily work acceptance never automatically closes a support case or confirms seller message delivery.
   </div>
 </main>;
}
