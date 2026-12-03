import React,{useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Drawer,Empty,Input,Select,Spin,Table,Tag,Typography} from 'antd';
import {useSearchParams,useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import {ArrowLeft,RefreshCw,MessagesSquare,ClipboardList} from 'lucide-react';
import tasksApi from '../services/tasksApi';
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
 const execute=async(name,body,fn)=>{
   if(busy)return false;
   const input=pending?.name===name?pending.body:{requestId:reqId(),...body};
   setBusy(true);setError('');
   try{
     const response=await fn(input);
     setPending(null);await done?.(response.data);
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
 return <Drawer open onClose={onClose} title={'Document '+(isCase?'external provider case':'incoming seller query')}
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
