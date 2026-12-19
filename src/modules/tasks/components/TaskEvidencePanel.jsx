import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card,Empty,Progress,Select,Space,Tag,Typography,Upload} from 'antd';
import {Download,Eye,File,Paperclip,RefreshCw,Trash2,UploadCloud,X} from 'lucide-react';
import tasksApi from '../services/tasksApi';
import {requestId,isUncertain} from '../utils/canonicalStudio';
import {useTaskDetailLock} from './taskDetailContext';
import {taskStamp} from './TaskWorkspaceUi';
import './taskEvidencePanel.css';
const denied=e=>[401,403].includes(e?.status);
const uncertain=e=>isUncertain(e)||e?.status===408;
const sizeLabel=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(0)+' KB':n+' B';
const isImage=m=>['image/jpeg','image/png','image/webp'].includes(m);
const stage={queued:'Ready to upload',uploading:'Uploading',scanning:'Checking file security and saving',done:'Uploaded',error:'Upload failed',uncertain:'Not confirmed'};
export default function TaskEvidencePanel({model,selectedActivityKey,stale,locked,onDenied,onChanged,onAvailability}){
 const {task,mode,activities}=model;
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[selectedScope,setScope]=useState(null),[queue,setQueue]=useState([]);
 const [pending,setPending]=useState(null),[busy,setBusy]=useState(false),[download,setDownload]=useState(null),[preview,setPreview]=useState(null);
 const alive=useRef(true),generation=useRef(0),request=useRef(null),transfer=useRef(null),downloadRequest=useRef(null),lock=useRef(false);
 const scope=activities.some(a=>a.key===selectedScope)?selectedScope:null;
 if(selectedScope!==scope)setScope(scope);
 const current=data?.taskId===task.id&&data.mode===mode&&data.taskRevision===task.revision?data:null;
 const canMutate=Boolean(current&&!stale&&!locked&&!loading);
 const canUpload=Boolean(current?.canUpload&&canMutate);
 const waiting=busy||!!pending;
 useTaskDetailLock(waiting,'evidence-command');
 useTaskDetailLock(queue.some(q=>q.state==='queued'||q.state==='error'),'draft');
 const clearPreview=useCallback(()=>setPreview(null),[]);
 useEffect(()=>()=>{if(preview?.url)URL.revokeObjectURL(preview.url);},[preview]);
 const deny=useCallback(()=>{
  generation.current++;request.current?.abort();transfer.current?.abort();downloadRequest.current?.abort();
  setData(null);setQueue([]);setPending(null);setPreview(null);onAvailability?.(false);onDenied();
 },[onDenied,onAvailability]);
 const load=useCallback(()=>{
  const n=++generation.current;request.current?.abort();const c=new AbortController();request.current=c;
  return tasksApi.taskEvidence(task.id,mode,{signal:c.signal}).then(({data:r})=>{
   if(n!==generation.current||c.signal.aborted)return;
   if(r?.taskId!==task.id||r.mode!==mode||!Array.isArray(r.files)||!Array.isArray(r.formats)||!Number.isInteger(r.taskRevision))throw Error('Invalid evidence response.');
   setData(r);setError('');setPreview(old=>old&&r.files.some(f=>f.id===old.id)?old:null);onAvailability?.(true);
  }).catch(e=>{if(n!==generation.current||c.signal.aborted)return;
   if(denied(e)){deny();return;}setData(null);setError(e.message||'Evidence is unavailable.');onAvailability?.(false);
  }).finally(()=>{if(n===generation.current&&!c.signal.aborted)setLoading(false);});
 },[task.id,mode,deny,onAvailability]);
 const refresh=useCallback(()=>{setLoading(true);setError('');return load();},[load]);
 const cancelRead=useCallback(()=>{generation.current++;request.current?.abort();},[]);
 const cancelAll=useCallback(()=>{alive.current=false;cancelRead();transfer.current?.abort();downloadRequest.current?.abort();},[cancelRead]);
 useEffect(()=>{alive.current=true;return cancelAll;},[task.id,mode,cancelAll]);
 useEffect(()=>{
  void load();const visible=()=>{if(document.visibilityState==='visible'&&!lock.current)void refresh();};
  const timer=setInterval(visible,45000);document.addEventListener('visibilitychange',visible);
  return()=>{cancelRead();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[load,refresh,task.revision,cancelRead]);
 const changeItem=(id,patch)=>setQueue(old=>old.map(q=>q.id===id?{...q,...patch}:q));
 const accept=(current?.formats||[]).map(f=>'.'+f).join(',');
 const availableSlots=Math.max(0,Math.min(current?.maxRoundFiles-current?.roundFiles||0,current?.maxFiles-current?.totalFiles||0));
 const planned=queue.filter(q=>['queued','error','uncertain','uploading','scanning'].includes(q.state));
 function chooseFile(file){
  if(!canUpload||waiting)return Upload.LIST_IGNORE;
  const ext=file.name.split('.').pop()?.toLowerCase();
  if(!current.formats.includes(ext)||!file.size||file.size>current.maxFileBytes){setError('Unsupported file or file larger than 20 MB: '+file.name);return Upload.LIST_IGNORE;}
  setQueue(old=>{
   const local=old.filter(q=>q.state!=='done');
   if(local.length>=availableSlots||local.reduce((n,q)=>n+q.file.size,0)+file.size+current.totalBytes>current.maxTaskBytes){return old;}
   return [...old,{id:requestId('file'),file,activityKey:scope,state:'queued',progress:0}];
  });
  return Upload.LIST_IGNORE;
 }
 const eligible=useMemo(()=>activities.map(a=>({value:a.key,label:a.title})),[activities]);
 async function sendItem(item,command=null){
  if(!alive.current)return false;
  const body=command||{requestId:requestId('evidence'),expectedRevision:task.revision,activityKey:item.activityKey};
  const c=new AbortController();transfer.current=c;
  setPending({kind:'upload',item,body});changeItem(item.id,{state:'uploading',progress:0,error:null});setError('');
  try{
   const result=await tasksApi.uploadTaskEvidence(task.id,item.file,body,{signal:c.signal,onProgress:p=>{if(alive.current&&!c.signal.aborted)changeItem(item.id,{progress:p,state:p===100?'scanning':'uploading'});}});
   if(!alive.current||c.signal.aborted)return false;
   if(!result.data?.id)throw Object.assign(Error('Upload result not confirmed.'),{status:502});
   changeItem(item.id,{state:'done',progress:100,error:null});setPending(null);return true;
  }catch(e){
   if(!alive.current||c.signal.aborted)return false;
   if(denied(e)){deny();return false;}
   const unknown=uncertain(e);changeItem(item.id,{state:unknown?'uncertain':'error',error:e.message||'Upload failed.'});
   if(!unknown)setPending(null);
   setError(unknown?'Upload result not confirmed. Retry the exact file before continuing.':e.message||'Upload failed.');
   return false;
  }
 }
 async function uploadAll(){
  if(lock.current||(!pending&&!canUpload)||(!pending&&!planned.length))return;
  lock.current=true;setBusy(true);let updated=false;
  try{
   if(pending?.kind==='upload'){updated=await sendItem(pending.item,pending.body);}
   else for(const item of queue.filter(q=>q.state==='queued'||q.state==='error')){
    const ok=await sendItem(item);
    if(ok)updated=true;else break;
   }
   if(alive.current&&updated){await refresh();onChanged?.();}
  }finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function withdraw(file,body=null){
  if(lock.current||(!body&&(!file.canWithdraw||!canMutate)))return;
  const command=body||{requestId:requestId('withdraw'),expectedRevision:task.revision};
  if(!body&&!window.confirm('Withdraw this unsubmitted file? The audit record will be retained.'))return;
  lock.current=true;setBusy(true);setPending({kind:'withdraw',file,body:command});setError('');
  try{await tasksApi.withdrawTaskEvidence(task.id,file.id,command);if(alive.current){setPending(null);if(preview?.id===file.id)clearPreview();await refresh();onChanged?.();}}
  catch(e){if(!alive.current)return;if(denied(e)){deny();return;}if(!uncertain(e))setPending(null);setError(uncertain(e)?'Withdrawal not confirmed. Retry the same request.':e.message||'Withdrawal failed.');}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function getFile(file,show=false){
  if(download||waiting||stale||loading||!current)return;
  const c=new AbortController();downloadRequest.current=c;setDownload(file.id);setError('');
  try{
   const blob=await tasksApi.downloadTaskEvidence(task.id,file.id,mode,{signal:c.signal});
   if(!alive.current||c.signal.aborted)return;
   if(blob.size!==file.size)throw Error('Downloaded file size does not match the stored attachment.');
   if(show&&isImage(file.mime)){setPreview({id:file.id,name:file.name,url:URL.createObjectURL(new Blob([blob],{type:file.mime}))});return;}
   const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=file.name;
   document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }catch(e){if(!alive.current||c.signal.aborted)return;if(denied(e)){deny();return;}setError(e.message||'Download failed.');}
  finally{if(alive.current&&!c.signal.aborted)setDownload(null);}
 }
 const files=current?.files||[],req=current?.requirements;
 const required=req&&(req.sharedMinimum>0||req.requiredFiles>0);
 const needsProof=required&&(req.sharedCount<req.sharedMinimum||req.combinedCount<req.requiredFiles);
 return <Card size="small" data-testid="task-evidence-panel" className="te-card">
  <div className="te-header"><div><div className="te-title"><Paperclip size={18}/><h3>Supporting evidence</h3></div>
   <Typography.Text type="secondary">{mode==='review'?'Submitted files for this review.':mode==='management'?'Files included in submitted work.':'Attach screenshots, reports and documents to this task or a specific activity.'}</Typography.Text></div>
   <Button size="small" icon={<RefreshCw size={14}/>} loading={loading} disabled={waiting} onClick={refresh}>Refresh files</Button></div>
  {error&&<Alert type="error" showIcon message={error} action={!waiting&&<Button size="small" onClick={refresh}>Reload</Button>}/>}
  {loading&&!current&&<Progress percent={0} status="active" showInfo={false}/>}
  {current&&<>
   {required&&task.status==='IN_PROGRESS'&&<Alert type={needsProof?'warning':'success'} showIcon message={needsProof?'Proof files still required':'Required proof files attached'}
    description={[req.requiredFiles?'General proof: '+req.combinedCount+' / '+req.requiredFiles:null,req.sharedMinimum?'Shared attachments: '+req.sharedCount+' / '+req.sharedMinimum:null].filter(Boolean).join(' · ')}/>}
   {mode==='employee'&&task.status==='IN_PROGRESS'&&!current.scannerConfigured&&<Alert type="warning" showIcon message="File security screening is not configured" description="Ask an administrator to configure the malware scanner. Uploads cannot bypass screening."/>}
   {mode==='employee'&&task.status==='IN_PROGRESS'&&<>
    <div className="te-upload-options"><label>Attach to<Select aria-label="Evidence attachment scope" value={scope??''} disabled={!canUpload||waiting}
      options={[{value:'',label:'Entire task'},...eligible]} onChange={v=>setScope(v===''?null:v)}/></label>
     {selectedActivityKey&&scope!==selectedActivityKey&&<Button size="small" disabled={!canUpload||waiting} onClick={()=>setScope(selectedActivityKey)}>Use selected activity</Button>}</div>
    <Upload.Dragger multiple accept={accept} disabled={!canUpload||waiting||availableSlots<=0} beforeUpload={chooseFile} showUploadList={false}>
     <div className="te-drop"><UploadCloud size={26}/><strong>Drag and drop files or browse</strong><span>Up to {sizeLabel(current.maxFileBytes)} per file · {availableSlots} slots available</span><span>{current.formats.map(f=>f.toUpperCase()).join(', ')}</span></div>
    </Upload.Dragger>
    <Typography.Text type="secondary">Total retained storage: {sizeLabel(current.totalBytes)} / {sizeLabel(current.maxTaskBytes)}. Removed and previously submitted files remain in the audit history.</Typography.Text>
   </>}
   {queue.length>0&&<div className="te-queue" aria-label="Upload queue">{queue.map(q=><div key={q.id} className="te-file">
    <File size={18}/><div className="te-file-info"><strong>{q.file.name}</strong><small>{sizeLabel(q.file.size)} · {stage[q.state]}</small>
     {['uploading','scanning','done'].includes(q.state)&&<Progress percent={q.progress} size="small" status={q.state==='scanning'?'active':undefined}/>}
     {q.error&&<small className="te-error">{q.error}</small>}</div>
    {['queued','error','done'].includes(q.state)&&<Button type="text" size="small" icon={<X size={15}/>} aria-label={'Clear '+q.file.name+' from queue'} disabled={waiting} onClick={()=>setQueue(old=>old.filter(x=>x.id!==q.id))}/>}
   </div>)}
    <Space wrap>{pending?.kind==='upload'?<Button type="primary" loading={busy} onClick={uploadAll}>Retry same upload</Button>:pending?.kind==='withdraw'?<Button type="primary" loading={busy} onClick={()=>withdraw(pending.file,pending.body)}>Retry same withdrawal</Button>:
     <Button type="primary" loading={busy} disabled={!canUpload||!planned.length} onClick={uploadAll} icon={<UploadCloud size={15}/>}>Upload files</Button>}</Space>
   </div>}
   {!queue.length&&pending?.kind==='withdraw'&&<Button type="primary" loading={busy} onClick={()=>withdraw(pending.file,pending.body)}>Retry same withdrawal</Button>}
   {files.length?<div className="te-files">{files.map(f=><div className="te-file" key={f.id}>
     <File size={20}/><div className="te-file-info"><strong>{f.name}</strong>
      <small>{sizeLabel(f.size)} · {f.activityKey?(activities.find(a=>a.key===f.activityKey)?.title||'Activity'):'Entire task'} · {taskStamp(f.createdAtUtc)}</small>
      <div><Tag color={f.sealedRevision!=null?'green':'default'}>{f.sealedRevision!=null?'Submitted · rev '+f.sealedRevision:'Not submitted'}</Tag></div></div>
     <Space size={4} wrap>{isImage(f.mime)&&<Button size="small" icon={<Eye size={14}/>} disabled={waiting||!!download||stale||loading} onClick={()=>getFile(f,true)}>Preview</Button>}
      <Button size="small" icon={<Download size={14}/>} loading={download===f.id} disabled={waiting||!!download||stale||loading} onClick={()=>getFile(f)}>Download</Button>
      {f.canWithdraw&&<Button size="small" danger icon={<Trash2 size={14}/>} disabled={waiting||!canMutate} onClick={()=>withdraw(f)}>Remove</Button>}</Space>
    </div>)}</div>:<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={mode==='employee'?'No attached evidence files':'No submitted shared evidence files'}/>}
   {preview&&<div className="te-preview"><div className="te-header"><strong>{preview.name}</strong><Button size="small" onClick={clearPreview}>Close preview</Button></div><img src={preview.url} alt={preview.name}/></div>}
   <Typography.Text type="secondary">Documents, spreadsheets, videos and archives download as attachments. Review them in your trusted local viewer. Attached files do not establish marketplace recovery.</Typography.Text>
  </>}
 </Card>;
}
