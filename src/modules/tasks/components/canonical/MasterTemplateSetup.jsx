import {useEffect,useRef,useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {Button} from '@/components/ui/button';
import {ArrowLeft,CheckCircle2,RefreshCw} from 'lucide-react';
import {Loading,Notice,Pill,SectionHeader} from './StudioUi';
import tasksApi from '../../services/tasksApi';
import useUnsavedTemplate from '../../hooks/useUnsavedTemplate';
import {canonicalLocation,requestId,isAccessLoss,isUncertain,profileName} from '../../utils/canonicalStudio';
export default function MasterTemplateSetup({onClose}){
 const navigate=useNavigate(),[preview,setPreview]=useState(null),[result,setResult]=useState(null),[busy,setBusy]=useState(true),[error,setError]=useState(''),[denied,setDenied]=useState(false),[pending,setPending]=useState(null),[attempt,setAttempt]=useState(0);
 const active=useRef(true),lock=useRef(false);
 const allowNavigation=useUnsavedTemplate(Boolean(pending),Boolean(pending));
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 useEffect(()=>{let live=true;const controller=new AbortController();
  tasksApi.masterTemplatePreview({signal:controller.signal}).then(r=>{if(live)setPreview(r.data);}).catch(e=>{if(live&&!controller.signal.aborted){setError(e.message);if(isAccessLoss(e))setDenied(true);}}).finally(()=>{if(live)setBusy(false);});
  return()=>{live=false;controller.abort();};
 },[attempt]);
 async function prepare(){
  if(lock.current||!preview||denied)return;
  const command=pending||{requestId:requestId('master'),expectedRevision:0,previewHash:preview.previewHash};
  lock.current=true;setPending(command);setBusy(true);setError('');
  try{const r=await tasksApi.prepareMasterTemplates(command);
   if(!active.current)return;
   setResult(r.data);setPending(null);
  }catch(e){if(!active.current)return;
   setError(e.message||'Could not confirm the save.');
   if(isAccessLoss(e)){setDenied(true);setPreview(null);setResult(null);setPending(null);}
   else if(!isUncertain(e)){setPending(null);setPreview(null);}
  }finally{lock.current=false;if(active.current)setBusy(false);}
 }
 if(denied)return <Notice title="You no longer have access" tone="error">{error}</Notice>;
 return <section data-testid="master-template-setup" className="r19-stack">
  <div className="cts-breadcrumb"><Button variant="ghost" disabled={busy||Boolean(pending)} onClick={onClose}><ArrowLeft size={15}/>Saved templates</Button></div>
  <SectionHeader title={result?'Templates saved':'Prepare all 14 templates'}>Use the reviewed Daily Operations Master sheet. No need to enter each activity or upload the file again.</SectionHeader>
  {error&&<Notice title={pending?'Save not confirmed':'Could not prepare templates'} tone="error" action={pending?<Button variant="outline" disabled={busy} onClick={prepare}>Retry the same save</Button>:<Button variant="outline" disabled={busy} onClick={()=>{setBusy(true);setPreview(null);setError('');setAttempt(v=>v+1);}}><RefreshCw size={14}/>Try again</Button>}>{error}</Notice>}
  {result?<><Notice title={result.createdCount+' created, '+result.unchangedCount+' already saved'} tone="success">Saved in the database. Existing tasks and versions have not been changed. These templates need work settings and approval before assignment.</Notice>
   {result.profiles.map(p=><div key={p.profileKey} className="cts-import-result"><CheckCircle2 size={19}/><div><h3>{profileName(p)}</h3><p>{p.activityCount} saved activities · {p.sourceRowCount} sheet rows{p.editedSinceImport?' · Existing edits kept':''}</p></div><Button variant="outline" onClick={()=>allowNavigation(()=>navigate(canonicalLocation(p.templateId,p.versionId)))}>Open template</Button></div>)}
   <Button variant="outline" onClick={onClose}>Back to saved templates</Button></>:preview?<><div className="cts-summary"><div className="cts-summary-item"><strong>{preview.summary.profileCount}</strong><span>templates</span></div><div className="cts-summary-item"><strong>{preview.summary.activityCount}</strong><span>activities</span></div><div className="cts-summary-item"><strong>{preview.summary.rowCount}</strong><span>sheet rows</span></div></div>
   <Notice title="Check the activities before saving">Original instructions are kept. The two rows of the merged activity are combined. Blank instructions stay blank. Staff, deadlines and approvals are set separately.</Notice>
   {preview.profiles.map(p=><details className="cts-master-profile" key={p.profileKey}><summary><span><strong>{profileName(p)}</strong><small>{p.sourceTaskId} · {p.definition.activities.length} activities</small></span><Pill tone={p.action==='UNCHANGED'?'green':'blue'}>{p.action==='UNCHANGED'?'Already saved':p.action==='NEW_DRAFT'?'New version':'New template'}</Pill></summary><ol>{p.definition.activities.map(a=><li key={a.key}><strong>{a.title}</strong><p>{a.instructions||'No instructions in the sheet.'}</p></li>)}</ol></details>)}
   <div className="cts-editor-footer"><p className="cts-help">All 14 templates are saved together. The original sheet and any earlier versions are retained.</p><Button disabled={busy||!preview.canCommit} onClick={prepare}>{pending?'Retry same save':busy?'Saving...':'Save all 14 templates'}</Button></div></>:busy?<Loading>Loading the master sheet and saved templates</Loading>:null}
 </section>;
}
