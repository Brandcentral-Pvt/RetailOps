import {cleanTasksWorkspace} from '../../utils/cleanWorkspace';
import {specialistManagerLocation} from '../../utils/workflowWorkspace.mjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, ClipboardList, Copy, FileCheck2, History, LockKeyhole, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import tasksApi from '../../services/tasksApi';
import useUnsavedTemplate from '../../hooks/useUnsavedTemplate';
import { canonicalLocation, definitionDiff, displayValue, gapLabel, humanize, isAccessLoss, isUncertain, newActivity, newDefinition, OUTPUT_KINDS, patchPolicy, profileName, removeActivity, requestId, sectionForGap, stableJson, STUDIO_SECTIONS } from '../../utils/canonicalStudio';
import { CheckGroup, EmptyState, Loading, Notice, Pill, SectionHeader, SelectField, TextAreaField, TextField } from './StudioUi';
import PolicyEditor, {SimpleWorkSettings} from './PolicyEditor';
import {groupTemplateGaps} from '../../utils/simpleTemplateSettings.mjs';
import {useAuth} from '../../../../contexts/AuthContext';
import CreateTaskModal from '../CreateTaskModal';
import TaskDetailModal from '../TaskDetailModal';
import {dailyOperationsStarter,reusableTemplate,scheduleLocation} from '../../utils/r4WorkflowStarter.mjs';
import SourceReview from './SourceReview';
import './canonicalStudio.css';

function sourceProfile(ledger, profileKey) {
  return ledger?.profile || ledger?.source || ledger?.profiles?.find(profile => profile.profileKey === profileKey)
    || (ledger?.sourceRowsDetail || ledger?.importedFields ? ledger : null);
}
const BASIC_SECTIONS=[{key:'identity',title:'Task details'},{key:'activities',title:'Activities'},{key:'assignment',title:'Work settings'},{key:'readiness',title:'Review & history'}];
const WORK_SECTIONS=[['assignment','People'],['schedule','Time limit'],['sources','Data sources'],['evidence','Proof of work'],['review','Approval']];
const simpleLabels={identity:['Task details','Choose a name, priority and short description.'],activities:['Activities','Add the steps and instructions for this task.'],assignment:['People','Choose who is responsible and who does the work.'],schedule:['Time limit','Choose working hours and the time allowed to finish.'],sources:['Data sources','Choose where the team gets its information.'],evidence:['Proof of work','Choose what staff must submit before a task is complete.'],review:['Approval','Choose who checks work and who handles delays.'],readiness:['Review & history','Check missing settings and see saved versions.']};
const dateLabel = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Saved version';

export default function CanonicalTemplateEditor({ templateId = null, versionId = null, initialProfileKey = null, retiredAt = null }) {
  const navigate = useNavigate();
  const {user,hasPermission}=useAuth();
  const ownerId=user?.Id||user?.id||user?._id;
  const [assignOpen,setAssignOpen]=useState(false),[createdTask,setCreatedTask]=useState(null);
  const [definition, setDefinition] = useState(null), [base, setBase] = useState(null), [selected, setSelected] = useState(null);
  const [profiles, setProfiles] = useState([]), [users, setUsers] = useState([]), [versions, setVersions] = useState([]), [ledger, setLedger] = useState(null);
  const [advanced,setAdvanced]=useState(false);
  const [section, setSection] = useState('identity'), [readiness, setReadiness] = useState(null), [validatedHash, setValidatedHash] = useState(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(null), [notice, setNotice] = useState(null);
  const [pending, setPending] = useState(null), [conflict, setConflict] = useState(false), [latest, setLatest] = useState(null);
  const [denied, setDenied] = useState(false), [enabled, setEnabled] = useState(false), [attempt, setAttempt] = useState(0);
  const alive = useRef(true), generation = useRef(0), lock = useRef(false);
  const dirty = Boolean(definition && base !== stableJson(definition));
  const allowNavigation = useUnsavedTemplate(dirty || Boolean(pending), Boolean(pending));
  const deny = useCallback((failure={}) => {
    setAssignOpen(false);setCreatedTask(null);
    generation.current++; lock.current = false; setDefinition(null); setBase(null); setSelected(null); setProfiles([]); setUsers([]); setVersions([]); setLedger(null);
    setPending(null); setLatest(null); setReadiness(null); setValidatedHash(null); setDenied(true); setBusy(false); setLoading(false); setNotice(null);
    setError(failure.message || 'Your access to this template is no longer available.');
  }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController(), ticket = ++generation.current;
    const current = () => alive.current && ticket === generation.current;
    async function load() {
      setLoading(true); setError(null); setDefinition(null); setSelected(null); setLedger(null); setPending(null); setConflict(false); setLatest(null); setNotice(null);
      try {
        const status = await tasksApi.canonicalStatus({ signal: controller.signal });
        if (!current()) return;
        setEnabled(status.data.enabled === true);
        if (!status.data.enabled) return;
        const [profileResponse, people, history, version] = await Promise.all([
          tasksApi.canonicalProfiles({ signal: controller.signal }), tasksApi.canonicalOptions({ page: 1, limit: 100 }, { signal: controller.signal }),
          templateId ? tasksApi.canonicalVersions({ templateId, page: 1, limit: 100 }, { signal: controller.signal }) : Promise.resolve({ data: { versions: [] } }),
          templateId && versionId ? tasksApi.canonicalVersion(templateId, versionId, { signal: controller.signal }) : Promise.resolve(null),
        ]);
        if (!current()) return;
        const registered = profileResponse.data.profiles, found = registered.find(profile => profile.profileKey === (version?.data.definition.profileKey || initialProfileKey));
        if (!found) throw new Error('This workflow profile is unavailable. Return to the template library.');
        const value = version?.data.definition || newDefinition(found);
        setProfiles(registered); setUsers(people.data.users || []); setVersions(history.data.versions || []); setDefinition(value); setBase(stableJson(value));
        setSelected(version?.data || null); setReadiness(version?.data.readiness || null); setValidatedHash(version?.data.hash || null);
        if (templateId && versionId && status.data.importReady !== false) {
          try { const source = await tasksApi.canonicalSource(templateId, versionId, { signal: controller.signal }); if (current()) setLedger(source.data); }
          catch (failure) { if (failure.status !== 404) throw failure; }
        }
      } catch (failure) {
        if (!current() || failure.name === 'AbortError') return;
        if (isAccessLoss(failure)) deny(failure); else setError(failure.message || 'The template could not be loaded.');
      } finally { if (current()) setLoading(false); }
    }
    load();
    return () => { controller.abort(); };
  }, [templateId, versionId, initialProfileKey, attempt, deny]);

  const frozen = Boolean(retiredAt || (selected && (selected.status !== 'DRAFT' || selected.retiredAt)));
  const disabled = busy || frozen || Boolean(pending);
  const profile = profiles.find(item => item.profileKey === definition?.profileKey);
  const managerLocation=specialistManagerLocation(definition?.profileKey);
  const canOpenSpecialist=Boolean(selected&&managerLocation&&!dirty&&!pending&&!busy&&!retiredAt&&!selected.retiredAt);
  const isR4=cleanTasksWorkspace&&definition?.profileKey==='MANAGEMENT_REQUEST';
  const isR5=cleanTasksWorkspace&&definition?.profileKey==='BUY_BOX_RECOVERY';
  const directPublication=isR4||isR5;
  const mayManage=hasPermission('tasks_manage');
  const published=canOpenSpecialist?reusableTemplate({...selected,definition,readiness}):null;
  const canPublish=Boolean(directPublication&&mayManage&&canOpenSpecialist&&selected?.status==='DRAFT'&&readiness?.policyComplete&&!conflict);
  function starter(scope){
    if(!isR4||disabled||!mayManage||!ownerId||selected)return;
    if(dirty&&!window.confirm('Replace the unsaved draft with the editable daily operations starter?'))return;
    edit(dailyOperationsStarter(ownerId,{scope,calendarId:definition.policy.schedule?.calendarId||null,timeZone:definition.policy.schedule?.timeZone||null}));
    setSection('assignment');
    setNotice('Starter settings prepared. Choose the working calendar and review the settings before saving.');
  }
  const currentSection = STUDIO_SECTIONS.find(item => item.key === section), sectionIndex = STUDIO_SECTIONS.findIndex(item => item.key === section);
  const work=WORK_SECTIONS.some(([key])=>key===section),basicKey=work?'assignment':section;
  const basicIndex=BASIC_SECTIONS.findIndex(item=>item.key===basicKey);
  const sections=cleanTasksWorkspace?BASIC_SECTIONS:STUDIO_SECTIONS;
  const moveSection=key=>{setAdvanced(false);setSection(key);};
  function edit(value) { if (disabled) return; setDefinition(value); setReadiness(null); setValidatedHash(null); setNotice(null); setError(null); }
  function policy(sectionKey, patch) { edit(patchPolicy(definition, sectionKey, patch)); }
  function patchActivity(key, patch) { edit({ ...definition, activities: definition.activities.map(activity => activity.key === key ? { ...activity, ...patch } : activity) }); }
  async function validate() {
    if (!definition || lock.current || pending) return;
    lock.current = true; setBusy(true); setError(null); setNotice(null);
    const ticket = ++generation.current, location = window.location.pathname + window.location.search;
    const current = () => alive.current && ticket === generation.current && location === window.location.pathname + window.location.search;
    try {
      const response = await tasksApi.canonicalValidate(definition);
      if (current()) { setReadiness(response.data.readiness); setValidatedHash(response.data.hash); setSection('readiness'); }
    } catch (failure) {
      if (current()) { if (isAccessLoss(failure)) deny(failure); else setError(failure.message || 'The definition could not be validated.'); }
    } finally { lock.current = false; if (current()) setBusy(false); }
  }
  async function save({ retry = false, asNew = false } = {}) {
    if (!definition || lock.current || (pending && !retry)) return;
    const update = selected && !asNew;
    const command = retry ? pending : {
      operation: update ? 'update' : 'create', templateId: templateId || selected?.templateId || null, versionId: update ? selected.id : null,
      body: { requestId: requestId('draft'), expectedRevision: update ? selected.revision : 0,
        ...(!update && (templateId || selected?.templateId) ? { templateId: templateId || selected.templateId } : {}), definition: JSON.parse(JSON.stringify(definition)) },
    };
    if (!command) return;
    lock.current = true; setBusy(true); setError(null); setNotice(null); setPending(command);
    const ticket = ++generation.current, location = window.location.pathname + window.location.search;
    const current = () => alive.current && ticket === generation.current && location === window.location.pathname + window.location.search;
    try {
      const response = command.operation === 'update'
        ? await tasksApi.canonicalUpdateDraft(command.templateId, command.versionId, command.body)
        : await tasksApi.canonicalCreateDraft(command.body);
      if (!current()) return;
      const record = response.data;
      setPending(null); setConflict(false); setLatest(null); setDefinition(command.body.definition); setBase(stableJson(command.body.definition));
      setSelected({ ...record, definition: command.body.definition }); setReadiness(record.readiness); setValidatedHash(record.hash);
      setVersions(history => [record, ...history.filter(version => version.id !== record.id)]);
      setNotice(record.replayed ? 'The original save was confirmed. No duplicate version was created.' : 'Draft saved. No tasks or schedules were started.');
      if (command.operation === 'create') allowNavigation(() => navigate(canonicalLocation(record.templateId, record.id), { replace: true }));
    } catch (failure) {
      if (!current()) return;
      if (isAccessLoss(failure)) deny(failure);
      else {
        if (!isUncertain(failure)) setPending(null);
        if (failure.status === 409) setConflict(true);
        setError(failure.message || 'The save outcome could not be confirmed. Retry the same save to recover its result.');
      }
    } finally { lock.current = false; if (current()) setBusy(false); }
  }

  async function publishTemplate(retry=false){
    if(lock.current||(!retry&&!canPublish))return;
    const command=retry?pending:{operation:'publish',profileKey:definition.profileKey,templateId:selected.templateId,versionId:selected.id,body:{requestId:requestId('publish'),expectedRevision:selected.revision}};
    if(command?.operation!=='publish')return;
    lock.current=true;setBusy(true);setError(null);setNotice(null);setPending(command);
    const ticket=++generation.current,location=window.location.pathname+window.location.search;
    const current=()=>alive.current&&ticket===generation.current&&location===window.location.pathname+window.location.search;
    try{
      const {data}=await (command.profileKey==='BUY_BOX_RECOVERY'?tasksApi.r5Publish(command.versionId,command.body):tasksApi.r4Publish(command.templateId,command.versionId,command.body));
      if(!current())return;
      if(data?.templateId!==command.templateId||data?.versionId!==command.versionId||data.status!=='PUBLISHED'||data.revision!==command.body.expectedRevision+1)throw Error('Publication result could not be confirmed.');
      setSelected(old=>({...old,status:'PUBLISHED',revision:data.revision}));
      setVersions(old=>old.map(v=>v.id===data.versionId?{...v,status:'PUBLISHED',revision:data.revision}:v));
      setPending(null);setConflict(false);setSection('readiness');setNotice('Template published. Assign it now or set up automatic recurring work. No task has been created yet.');
    }catch(failure){
      if(!current())return;
      if(isAccessLoss(failure))deny(failure);
      else{if(!isUncertain(failure))setPending(null);if(failure.status===409)setConflict(true);setError(failure.message||'Publication could not be confirmed. Retry the same request.');}
    }finally{lock.current=false;if(current())setBusy(false);}
  }
  async function reviewLatest() {
    if (!selected || lock.current || pending) return;
    lock.current = true; setBusy(true);
    const ticket = ++generation.current, location = window.location.pathname + window.location.search;
    const current = () => alive.current && ticket === generation.current && location === window.location.pathname + window.location.search;
    try {
      const response = await tasksApi.canonicalVersion(selected.templateId, selected.id);
      if (current()) setLatest(response.data);
    } catch (failure) { if (current()) { if (isAccessLoss(failure)) deny(failure); else setError(failure.message); } }
    finally { lock.current = false; if (current()) setBusy(false); }
  }
  function useLatest() {
    if (!latest || !window.confirm('Replace your unsaved edits with the latest saved version?')) return;
    setSelected(latest); setDefinition(latest.definition); setBase(stableJson(latest.definition)); setReadiness(latest.readiness); setValidatedHash(latest.hash);
    setConflict(false); setError(null); setLatest(null);
  }
  const imported = sourceProfile(ledger, definition?.profileKey);
  const groupedGaps=groupTemplateGaps(readiness?.missingPolicy||[]);
  const gapCounts = (readiness?.missingPolicy || []).reduce((counts, gap) => { const key = sectionForGap(gap); counts[key] = (counts[key] || 0) + 1; return counts; }, {});

  if (denied) return <div className="cts"><div className="cts-shell"><Notice title="Your template access is no longer available" tone="error">{error} Private draft content and unconfirmed commands have been cleared.</Notice><Button variant="outline" onClick={() => navigate('/tasks/templates')}>Return to template library</Button></div></div>;
  if (loading) return <div className="cts"><div className="cts-shell"><Loading>Loading the saved definition and current directory</Loading></div></div>;
  if (!definition) return <div className="cts"><div className="cts-shell"><Notice title={error ? 'The template could not be loaded' : 'Template Studio is unavailable'} tone={error ? 'error' : 'locked'} action={<Button variant="outline" onClick={() => setAttempt(value => value + 1)}>Retry</Button>}>{error || 'Draft editing is not enabled in this environment.'}</Notice><Button variant="ghost" onClick={() => navigate('/tasks/templates')}><ArrowLeft size={14} />Template library</Button></div></div>;
  return <div className="cts" data-testid="canonical-editor"><div className="cts-shell">
    <div className="cts-breadcrumb"><Button variant="ghost" onClick={() => navigate('/tasks/templates')}><ArrowLeft size={14} />Template library</Button><ChevronRight size={12} /><span>{profileName(profile)}</span></div>
    <header className="cts-editor-header"><div><p className="cts-eyebrow">Template Studio</p><h1>{definition.name || 'Untitled draft'}</h1><div className="cts-editor-meta"><Pill tone="blue">{selected ? `Version ${selected.version} · ${humanize(selected.status)}` : 'New draft'}</Pill><span>{profile?.sourceTaskId}</span><span>{dirty ? 'Unsaved changes' : selected ? 'All changes saved' : 'Not yet saved'}</span>{frozen && <Pill>{retiredAt || selected?.retiredAt ? 'Retired' : 'Read only'}</Pill>}</div></div>
      <div className="cts-actions"><Button variant="outline" disabled={busy || Boolean(pending) || !enabled} onClick={validate}><FileCheck2 size={15} />{cleanTasksWorkspace?"Check template":"Validate definition"}</Button><Button disabled={disabled || conflict || Boolean(selected && !dirty)} onClick={() => save()}><Save size={15} />{busy && pending ? 'Saving...' : cleanTasksWorkspace?'Save template':'Save draft'}</Button></div>
    </header>
    {notice && <Notice title={notice} tone="success" />}
    {error && <Notice title={pending ? (pending.operation==='publish'?'Publication outcome is not confirmed':'Save outcome is not confirmed') : conflict ? 'This saved version changed' : 'The draft needs attention'} tone={pending || conflict ? 'warning' : 'error'} action={pending ? <Button variant="outline" disabled={busy} onClick={() => pending.operation==='publish'?publishTemplate(true):save({ retry: true })}><RefreshCw size={14} />{pending.operation==='publish'?'Retry the same publication':'Retry the same save'}</Button> : conflict && selected ? <Button variant="outline" disabled={busy} onClick={reviewLatest}><History size={14} />Review latest saved version</Button> : null}>{error}{pending && <p>Your exact command is retained. Inputs stay locked until the same save is confirmed or rejected.</p>}{conflict && <p>Your unsaved edits remain here. Review the latest version before deciding how to continue.</p>}</Notice>}
    {latest && <div className="cts-editor-card" style={{ marginBottom: 20 }}><SectionHeader title={`Latest saved revision ${latest.revision}`}>Compare these fields with your unsaved edits.</SectionHeader><div className="cts-table-wrap"><table className="cts-table"><thead><tr><th>Field</th><th>Latest saved value</th><th>Your draft</th></tr></thead><tbody>{definitionDiff(latest.definition, definition).map(change => <tr key={change.path}><td>{humanize(change.path)}</td><td>{displayValue(change.before)}</td><td>{displayValue(change.after)}</td></tr>)}</tbody></table></div><div className="cts-actions" style={{ marginTop: 15 }}><Button variant="outline" disabled={busy} onClick={useLatest}>Use latest saved version</Button><Button disabled={busy || frozen} onClick={() => save({ asNew: true })}><Copy size={14} />Save my edits as a new version</Button></div></div>}
    <div className="cts-editor-grid"><nav className="cts-section-nav" aria-label="Template sections">{sections.map((item, index) => {const active=cleanTasksWorkspace?basicKey===item.key:section===item.key;const count=cleanTasksWorkspace?0:gapCounts[item.key];return <button type="button" key={item.key} aria-current={active?'step':undefined} onClick={()=>moveSection(item.key)}><span className="cts-step-number">{index+1}</span><span>{item.title}</span>{count>0&&<span className="cts-step-gap">{count}</span>}</button>;})}</nav>
      <main className="cts-editor-card" aria-labelledby="studio-section-title"><SectionHeader eyebrow={cleanTasksWorkspace?undefined:`Section ${sectionIndex+1} of 8`} title={<span id="studio-section-title">{cleanTasksWorkspace?(work&&!advanced?'Work settings':simpleLabels[section][0]):currentSection.title}</span>}>{cleanTasksWorkspace?(work&&!advanced?'Choose your working calendar, time limit and proof requirements. RetailOps handles standard workflow settings.':simpleLabels[section][1]):currentSection.description}</SectionHeader>
        {cleanTasksWorkspace&&work&&advanced&&<div className="cts-simple-tabs" aria-label="Work settings">{WORK_SECTIONS.map(([key,label])=><button type="button" key={key} aria-pressed={key===section} onClick={()=>setSection(key)}>{label}{gapCounts[key]>0?' ('+gapCounts[key]+')':''}</button>)}</div>}
        {section === 'identity' && <>
          {isR4&&mayManage&&!selected&&<Notice title="Start with a complete daily work template" action={<div className="cts-actions"><Button variant="outline" disabled={disabled||!ownerId} onClick={()=>starter('SELLER')}>Use seller-work starter</Button><Button variant="outline" disabled={disabled||!ownerId} onClick={()=>starter('TEAM')}>Use internal-work starter</Button></div>}>An editable three-step workflow with a typed result, supporting file, current owner and independent supervisor. Choose your approved working calendar; nothing is saved automatically.</Notice>}
          {!cleanTasksWorkspace&&profile?.processGuide && <Notice title="Amazon process guidance"><p>{profile.processGuide.boundary}</p><p>Public source references ({profile.processGuide.revision}). Configure and approve account-specific policies before publication.</p><ul>{profile.processGuide.sources.map(source=><li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.label}</a></li>)}</ul></Notice>}
          <TextField label="Template name" required value={definition.name} onChange={name => edit({ ...definition, name: name || '' })} maxLength={180} disabled={disabled} />
          <TextAreaField label="Description" value={definition.description} onChange={description => edit({ ...definition, description })} maxLength={3000} disabled={disabled} rows={3} placeholder={cleanTasksWorkspace?'What is this task for?':'Describe the purpose and boundary of this workflow.'} />
          <div className="cts-field-grid"><SelectField label="Priority" value={definition.priority} onChange={priority => edit({ ...definition, priority: priority || '' })} options={[
            { value: 'P1', label: 'P1 · Highest priority' }, { value: 'P2', label: 'P2 · High priority' }, { value: 'P3', label: 'P3 · Standard priority' }, { value: 'P4', label: 'P4 · Lower priority' },
          ]} disabled={disabled} help="Priority remains separate from deadlines and escalation rules." /><div><p className="cts-help" style={{ marginBottom: 7 }}>{cleanTasksWorkspace?'Task type':'Workflow profile'}</p><h3>{profileName(profile)}</h3><p className="cts-help">{profile?.sourceTaskId}{profile?.variantKey ? ` · ${profileName(profile)}` : ''}</p></div></div>
          {!cleanTasksWorkspace&&<><hr className="cts-divider" />{cleanTasksWorkspace?<Notice title="Specialist workflow execution" action={managerLocation&&<Button variant="outline" disabled={!canOpenSpecialist} onClick={()=>navigate(managerLocation)}>Open specialist workspace<ArrowRight size={14}/></Button>}>Save and validate this definition, then review its version-specific processing policy in the specialist workspace. Publication and live source verification are separate approvals.</Notice>:<Notice title="The execution workspace is not available yet" tone="locked">Prepare and save the definition now. An executable preview and publication require the implemented workspace and its supported actions.</Notice>}
          <h3 className="cts-subheading">Supported business records</h3><div className="cts-actions">{(profile?.itemKinds || []).map(kind => <Pill key={kind}>{humanize(kind)}</Pill>)}</div>
          <hr className="cts-divider" /><h3 className="cts-subheading">Source identity</h3><dl className="cts-key-value"><dt>Original source name</dt><dd className="cts-source-name">{profile?.name}</dd><dt>Source task code</dt><dd>{profile?.sourceTaskId}</dd><dt>Source owner hints</dt><dd>{profile?.sourceOwnerHints?.join(', ') || 'Not supplied'}<p className="cts-help">Source hints do not assign users or grant permissions.</p></dd>{definition.source && <><dt>Workbook</dt><dd>{definition.source.fileName}</dd><dt>Sheet and rows</dt><dd>{definition.source.sheet} · {definition.source.rowStart} to {definition.source.rowEnd}</dd><dt>File hash</dt><dd className="cts-hash">{definition.source.sha256}</dd></>}</dl></>}
          {cleanTasksWorkspace&&<details className="cts-source-details"><summary>Original sheet and task details</summary><div><dl className="cts-key-value"><dt>Task code</dt><dd>{profile?.sourceTaskId}</dd><dt>Original name</dt><dd>{profile?.name}</dd><dt>Source file</dt><dd>{definition.source?.fileName||'Created manually'}</dd>{definition.source&&<><dt>Sheet rows</dt><dd>{definition.source.rowStart} to {definition.source.rowEnd}</dd></>}</dl>{imported&&<SourceReview compact profile={imported} file={definition.source}/>}</div></details>}
        </>}
        {section === 'activities' && <>
          {definition.profileKey==='MANAGEMENT_REQUEST'&&<label className="cts-check"><input type="checkbox" disabled={disabled} checked={definition.activityExecution==='GUIDED_V1'} onChange={event=>{const next={...definition};if(event.target.checked)next.activityExecution='GUIDED_V1';else delete next.activityExecution;edit(next);}}/>Require saved activity results before submission</label>}
          {definition.activityExecution==='GUIDED_V1'&&<p className="cts-help">Choose the type of answer for each activity. Required activities and prerequisites must be completed before the assigned employee can submit. Proof files and independent review still apply.</p>}
          {cleanTasksWorkspace?<p className="cts-help">Keep the steps in the order staff should read them. Optional or backup methods need not be marked required. Saving a template does not assign tasks.</p>:<Notice title="Typed definitions only" tone="info">Dependencies identify prerequisite outputs. Alternative groups retain separate valid paths. Saving activities does not execute them.</Notice>}
          {!definition.activities.length && <EmptyState icon={ClipboardList} title={cleanTasksWorkspace?'Add your first activity':'Define the first deliverable'}>Add activities from the reviewed source. Imported instructions remain available in the source ledger.</EmptyState>}
          {cleanTasksWorkspace&&<Button variant="outline" onClick={()=>setAdvanced(v=>!v)}>{advanced?'Hide extra activity settings':'Extra activity settings'}</Button>}
          {definition.activities.map((activity, index) => <section className="cts-activity" key={activity.key} aria-label={`Activity ${index + 1}`}><div className="cts-activity-heading"><span>ACTIVITY {String(index + 1).padStart(2, '0')}</span><Button variant="ghost" size="icon" disabled={disabled} aria-label={`Remove activity ${index + 1}`} onClick={() => { if (window.confirm('Remove this activity and its references from dependencies and required outputs?')) edit(removeActivity(definition, activity.key)); }}><Trash2 size={15} /></Button></div>
            <TextField label={`Activity ${index + 1} title`} value={activity.title} onChange={title => patchActivity(activity.key, { title: title || '' })} maxLength={180} disabled={disabled} required />
            <TextAreaField label={`Activity ${index + 1} instructions`} value={activity.instructions} onChange={instructions => patchActivity(activity.key, { instructions })} maxLength={5000} rows={3} disabled={disabled} />
            {(!cleanTasksWorkspace||advanced||definition.activityExecution==='GUIDED_V1')&&<><div className="cts-field-grid"><SelectField label={`Activity ${index + 1} output type`} value={activity.outputKind} onChange={outputKind => patchActivity(activity.key, { outputKind })} options={definition.activityExecution==='GUIDED_V1'?[{value:'TEXT',label:'Text answer'},{value:'DECIMAL',label:'Number'},{value:'BOOLEAN',label:'Yes or no'},{value:'DATE',label:'Date'},{value:'LINK',label:'Website link'}]:OUTPUT_KINDS.filter(k=>k!=='LINK')} disabled={disabled} /><TextField label={`Activity ${index + 1} alternative group`} value={activity.alternativeGroup} onChange={alternativeGroup => patchActivity(activity.key, { alternativeGroup })} maxLength={64} disabled={disabled} help="Use the same key for reviewed alternative paths, or leave blank." /></div>
            <CheckGroup label={`Activity ${index + 1} prerequisites`} values={activity.dependsOn} options={definition.activities.filter(candidate => candidate.key !== activity.key).map(candidate => ({ value: candidate.key, label: candidate.title || 'Untitled activity' }))} onChange={dependsOn => patchActivity(activity.key, { dependsOn })} disabled={disabled} /></>}
            <label className="cts-check"><input type="checkbox" disabled={disabled} checked={activity.required} onChange={event => patchActivity(activity.key, { required: event.target.checked })} />{cleanTasksWorkspace?'Must be done':'Required activity'}</label>{(!cleanTasksWorkspace||advanced)&&<p className="cts-activity-key">Stable activity reference: {activity.key}</p>}
          </section>)}
          <Button variant="outline" disabled={disabled || definition.activities.length >= 200} style={{ marginTop: 14 }} onClick={() => edit({ ...definition, activities: [...definition.activities, newActivity()] })}><Plus size={15} />Add activity</Button>
        </>}
        {cleanTasksWorkspace&&work&&!advanced&&<SimpleWorkSettings key={definition.profileKey+':'+(selected?.id||'new')} definition={definition} setDefinition={edit} setPolicy={policy} ownerId={ownerId} disabled={disabled} onDenied={deny} canManage={mayManage}/>}
        {cleanTasksWorkspace&&work&&<Button variant="outline" style={{marginTop:18}} onClick={()=>setAdvanced(v=>!v)}>{advanced?'Back to simple settings':'Extra settings'}</Button>}
        {work&&(!cleanTasksWorkspace||advanced) && <PolicyEditor advanced={advanced} section={section} definition={definition} setDefinition={edit} setPolicy={policy} users={users} disabled={disabled} onDenied={deny} />}
        {section === 'sources' && (!cleanTasksWorkspace||advanced) && imported && <details className="cts-source-details"><summary>Review workbook values, instructions and unresolved fields</summary><div><SourceReview compact profile={imported} file={ledger.file || ledger.import?.file || definition.source} /></div></details>}
        {section === 'readiness' && <>
          {cleanTasksWorkspace&&mayManage?<Notice title={selected?.status==='PUBLISHED'?'Assign or schedule this template':'Publish your template'} action={<div className="cts-actions">
            {selected?.status==='PUBLISHED'?<><Button disabled={!published} onClick={()=>setAssignOpen('TEMPLATE')}>Assign this template</Button><Button variant="outline" disabled={!published} onClick={()=>navigate(scheduleLocation(published))}>Set automatic schedule</Button>{isR4&&<Button variant="outline" disabled={busy||Boolean(pending)} onClick={()=>setAssignOpen('CUSTOM')}>Create custom task</Button>}</>:
              directPublication?<Button disabled={!canPublish} onClick={()=>publishTemplate()}>Publish template</Button>:
              <Button variant="outline" disabled={!canOpenSpecialist||!readiness?.policyComplete} onClick={()=>navigate(managerLocation)}>Finish workflow setup</Button>}
            </div>}>{selected?.status==='PUBLISHED'?'Assign this saved workflow to authorized sellers or set a separate recurring schedule. The current owner and supervisor are resolved when work is assigned.':directPublication?'Save your work settings and publish this version directly. Publication does not create tasks.':'Save your work settings, then complete the remaining business-specific rules for this workflow. No work is started by saving.'}</Notice>:<Notice title="Review saved template" tone="locked">Publication requires task management permission and the supported workflow configuration.</Notice>}
          {isR5&&<Notice title="Live Buy Box recovery is not connected" tone="warning">Publishing the template enables catalog monitoring and review. Only fresh verified offer evidence can confirm a recovery.</Notice>}
          {!readiness ? <EmptyState icon={FileCheck2} title="Validate the current draft">Validation checks the typed definition and identifies unresolved policy without creating work.<Button variant="outline" disabled={busy || Boolean(pending)} onClick={validate}>Validate definition</Button></EmptyState>
            : <><div className="cts-section-heading"><h3>{readiness.policyComplete ? 'Work settings ready' : 'Finish work settings'}</h3><Pill tone={readiness.policyComplete ? 'green' : 'amber'}>{readiness.policyComplete ? 'Settings saved' : 'Draft only'}</Pill></div>
              {!readiness.policyComplete&&<><ul className="cts-gap-list">{groupedGaps.map(group=><li key={group.label}><button type="button" onClick={()=>{setSection('assignment');setAdvanced(false);}}>{group.label}<ChevronRight size={14}/></button></li>)}</ul>
              <details className="cts-source-details"><summary>See remaining settings</summary><ul className="cts-gap-list">{(readiness.missingPolicy||[]).map(gap=><li key={gap}><button type="button" onClick={()=>{setSection(sectionForGap(gap));setAdvanced(true);}}>{gapLabel(gap)}<ChevronRight size={14}/></button></li>)}</ul></details></>}{validatedHash && <p className="cts-help" style={{ marginTop: 12 }}>Validation applies to the current definition. Editing any field requires validation again.</p>}</>}
          <hr className="cts-divider" /><h3 className="cts-subheading">Definition summary</h3><dl className="cts-key-value"><dt>Workflow</dt><dd>{profileName(profile)}</dd><dt>Priority</dt><dd>{definition.priority}</dd><dt>Activities</dt><dd>{definition.activities.length} typed activities</dd><dt>Source mode</dt><dd>{displayValue(definition.policy.sources?.mode)}</dd><dt>Cadence</dt><dd>{displayValue(definition.policy.schedule?.frequency)}</dd><dt>Completion rule</dt><dd>{displayValue(definition.policy.completion?.mode)}</dd></dl>
          {imported && <details className="cts-source-details"><summary>Review the original workbook source</summary><div><SourceReview compact profile={imported} file={ledger.file || ledger.import?.file || definition.source} /></div></details>}
          <hr className="cts-divider" /><SectionHeader title="Saved version history" action={selected && !retiredAt && !selected.retiredAt && <Button variant="outline" disabled={busy || Boolean(pending) || dirty} onClick={() => { setSelected(null); setBase(null); setNotice('Preparing a new draft version. The previous saved version remains unchanged.'); }}><Copy size={14} />New version</Button>}>Saved versions retain their own definition and policy. Existing work keeps its original pinned version.</SectionHeader>
          {versions.length ? <ul className="cts-history-list">{versions.map(version => <li key={version.id}><div><strong>Version {version.version}</strong> <Pill>{humanize(version.status)}</Pill><p className="cts-inline-label">{dateLabel(version.updatedAt || version.createdAt)} · Revision {version.revision}</p></div>{version.id === selected?.id ? <Pill tone="blue">Selected</Pill> : <Button variant="ghost" onClick={() => navigate(canonicalLocation(version.templateId, version.id))}>Open version</Button>}</li>)}</ul> : <p className="cts-help">The first saved draft will appear here.</p>}
        </>}
        <footer className="cts-editor-footer"><Button variant="ghost" disabled={(cleanTasksWorkspace?basicIndex:sectionIndex)===0} onClick={()=>moveSection(sections[(cleanTasksWorkspace?basicIndex:sectionIndex)-1].key)}><ArrowLeft size={14}/>{cleanTasksWorkspace?'Back':'Previous section'}</Button>{(cleanTasksWorkspace?basicIndex:sectionIndex)<sections.length-1?<Button variant="outline" onClick={()=>moveSection(sections[(cleanTasksWorkspace?basicIndex:sectionIndex)+1].key)}>{cleanTasksWorkspace?'Next':'Next section'}<ArrowRight size={14}/></Button> : <div className="cts-actions"><LockKeyhole size={14} /><span className="cts-help">{directPublication?'Publish this saved version above':cleanTasksWorkspace?'Finish the workflow setup above':'Publication is unavailable'}</span></div>}</footer>
      </main>
    </div>
    {assignOpen&&(assignOpen==='CUSTOM'||published)&&<CreateTaskModal initialMode={assignOpen} initialTemplate={assignOpen==='TEMPLATE'?published:null} onClose={()=>setAssignOpen(false)} onDenied={deny} onCreated={task=>{setAssignOpen(false);setCreatedTask(task.id);setNotice('Task assigned successfully. Open the task details to verify the assigned employee and reviewer.');}}/>}
    {createdTask&&<TaskDetailModal taskId={createdTask} mode="management" onClose={()=>setCreatedTask(null)}/>}
  </div></div>;
}
