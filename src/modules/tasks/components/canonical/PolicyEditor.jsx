import { useEffect, useState } from 'react';
import { Button as AntButton, Select as AntSelect, Space, Typography } from 'antd';
import { Link } from 'react-router-dom';
import {cleanTasksWorkspace} from '../../utils/cleanWorkspace';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import tasksApi from '../../services/tasksApi';
import { changeFrequency, EVIDENCE_KINDS, isAccessLoss, userOptions, WEEKDAYS } from '../../utils/canonicalStudio';
import { applyStandardSettings, suggestedSources, sourceLabel } from '../../utils/simpleTemplateSettings.mjs';
import { CheckGroup, Field, Notice, NumberField, SelectField, TextAreaField, TextField, TokenField } from './StudioUi';

function PersonField({ label, value, onChange, users, capability = 'canExecute', multiple, disabled, exclude = [], onDenied }) {
  const [search, setSearch] = useState('');
  const [result,setResult]=useState(null);
  const [page,setPage]=useState(1),[attempt,setAttempt]=useState(0);
  const key=JSON.stringify([search.trim(),page,attempt]),required=cleanTasksWorkspace||Boolean(search.trim());
  const current=result?.key===key?result:null;
  const matches=current?.rows||null,more=Boolean(current?.more),loading=required&&!current,error=current?.error||null;
  useEffect(() => {
    if (!required) return undefined;
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      tasksApi.canonicalOptions({ search: search.trim(), page:cleanTasksWorkspace?page:1, limit:cleanTasksWorkspace?50:100 }, { signal: controller.signal })
        .then(response => { if (active) setResult({key,rows:response.data.users||[],more:Boolean(response.data.pagination?.hasMore)}); })
        .catch(failure => { if (active&&!controller.signal.aborted) { setResult({key,error:'The current directory could not be searched. Try again.'});if(isAccessLoss(failure))onDenied(failure); } });
    }, 250);
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [search, onDenied, page, key, required]);
  const candidates = (cleanTasksWorkspace?matches||[]:search.trim() ? matches || [] : users).filter(user => capability === 'canOwn' ? user.canExecute || user.canManage : user[capability] === true);
  const selected = multiple ? value || [] : [value];
  const options = userOptions(candidates, selected).map(option => ({ ...option, disabled: exclude.includes(option.value) }));
  if(cleanTasksWorkspace)return <div className="r19-stack"><Field label={label} help="Current directory results only. Portfolio access is rechecked on assignment.">{id=><AntSelect id={id} mode={multiple?'multiple':undefined} disabled={disabled} value={multiple?value||[]:value||undefined} options={options} loading={loading} showSearch filterOption={false} searchValue={search} onSearch={v=>{setSearch(v.slice(0,100));setPage(1);setResult(null);}} onChange={v=>onChange(multiple?v:v||null)} allowClear maxTagCount="responsive" placeholder="Search active colleagues" style={{width:'100%'}}/>}</Field><Space wrap size={6}><AntButton size="small" disabled={disabled||loading||page===1} onClick={()=>setPage(p=>p-1)}>Previous people</AntButton><Typography.Text type="secondary">Page {page}</Typography.Text><AntButton size="small" disabled={disabled||loading||!more} onClick={()=>setPage(p=>p+1)}>Next people</AntButton>{error&&<AntButton size="small" onClick={()=>setAttempt(v=>v+1)}>Retry directory</AntButton>}</Space>{error&&<p role="alert" className="cts-help">{error}</p>}</div>;
  return <div><div className="cts-search" style={{ width: '100%', minWidth: 0, marginBottom: 7 }}><Search size={14} /><Input className="cts-input" value={search} onChange={event => { setSearch(event.target.value); setResult(null); }} disabled={disabled} placeholder="Find a colleague by name" aria-label={`Search ${label.toLowerCase()}`} /></div>
    <SelectField label={label} value={value} onChange={onChange} options={options} disabled={disabled} multiple={multiple} help={multiple ? 'Hold Ctrl or Command to select several people. Portfolio access is checked when work is assigned.' : 'Current active people with task permissions. Portfolio access is checked when work is assigned.'} />
    {error && <p className="cts-help" role="alert">{error}</p>}
  </div>;
}


function CalendarField({schedule,disabled,onSelect,onDenied}){
 const [page,setPage]=useState(1),[result,setResult]=useState(null),[attempt,setAttempt]=useState(0);
 const key=JSON.stringify([page,attempt]),current=result?.key===key?result:null;
 const rows=current?.rows||[],total=current?.total||0,loading=!current,error=current?.error||'';
 useEffect(()=>{let active=true;
  tasksApi.r4Calendars(page,25).then(r=>{if(active)setResult({key,rows:r.data.calendars||[],total:r.data.pagination?.total||0});}).catch(e=>{if(active){setResult({key,error:e.message||'Calendar directory unavailable.'});if(isAccessLoss(e))onDenied(e);}});
  return()=>{active=false;};
 },[page,key,onDenied]);
 const options=rows.map(row=>({value:row.id,label:row.name+' / '+row.timeZone+' / revision '+row.revision}));
 if(schedule.calendarId&&!options.some(o=>o.value===schedule.calendarId))options.unshift({value:schedule.calendarId,label:schedule.calendarId+' (saved reference)',disabled:true});
 return <div className="r19-stack"><Field label={cleanTasksWorkspace?'Working calendar':'Approved business calendar'} help="The selected calendar supplies the time zone. No business hours or holidays are inferred.">{id=><AntSelect id={id} disabled={disabled||loading||Boolean(error)} value={schedule.calendarId||undefined} options={options} loading={loading} onChange={id=>{const calendar=rows.find(row=>row.id===id);if(calendar)onSelect(calendar);}} showSearch optionFilterProp="label" placeholder="Choose an approved calendar" style={{width:'100%'}}/>}</Field><Space wrap size={6}><AntButton size="small" disabled={disabled||loading||page===1} onClick={()=>setPage(p=>p-1)}>Previous calendars</AntButton><Typography.Text type="secondary">Page {page}</Typography.Text><AntButton size="small" disabled={disabled||loading||page*25>=total} onClick={()=>setPage(p=>p+1)}>Next calendars</AntButton><Link to="/tasks/management?mode=calendar">Manage calendars</Link></Space>{error&&<Notice title="Calendar directory unavailable" tone="warning" action={<AntButton size="small" onClick={()=>setAttempt(v=>v+1)}>Retry</AntButton>}>{error}</Notice>}</div>;
}

// The standard view collects business choices once. Advanced settings remain
// available for existing custom contracts and genuinely unresolved exceptions.
export function SimpleWorkSettings({definition,setDefinition,setPolicy,ownerId,disabled,onDenied,canManage}){
 const p=definition.policy, profile=definition.profileKey;
 const savedSources=p.sources?.allowedSourceKeys||[];
 const [marketplace,setMarketplace]=useState(()=>profile==='OOS_REPLENISHMENT'&&savedSources.length?(savedSources.includes('VENDOR_CENTRAL')?'amazon.in':'ajio'):'');
 const [applyError,setApplyError]=useState('');
 const scope=p.assignment?.strategy==='MANAGER_ASSIGNMENT'?'TEAM':'SELLER';
 const sourceList=savedSources.length?savedSources:suggestedSources(profile,marketplace);
 const buyBox=profile==='BUY_BOX_RECOVERY';
 const managed=canManage&&!disabled;
 const workingMinutes=p.deadlines?.workingMinutes;
 function apply(){
  try{setDefinition(applyStandardSettings(definition,{ownerId,marketplace,scope}));setApplyError('');}
  catch(e){setApplyError(e.message);}
 }
 function route(strategy){
  const review={...(p.review||{}),mode:buyBox?'SYSTEM_FIRST':'HUMAN',reviewerId:null,routing:'SUPERVISOR'};
  setDefinition({...definition,policy:{...p,assignment:{...p.assignment,strategy,assigneeIds:null,ownerId:p.assignment?.ownerId||ownerId},review}});
 }
 return <div data-testid="simple-work-settings">
  <Notice title="Use standard work settings" tone="info" action={managed&&<AntButton type="primary" disabled={!ownerId||!p.schedule?.calendarId||!p.schedule?.timeZone||!Number.isInteger(workingMinutes)||workingMinutes<1||workingMinutes>525600||(profile==='OOS_REPLENISHMENT'&&!savedSources.length&&!marketplace)} onClick={apply}>Apply standard settings</AntButton>}>Choose the working calendar and time to finish below, then apply the missing standard settings. Existing choices are retained. Review and save the draft yourself; no task or schedule is started.</Notice>
  {applyError&&<Notice title="Check work settings" tone="error">{applyError}</Notice>}
  <div className="cts-field-grid" style={{marginTop:18}}>
   <CalendarField schedule={p.schedule||{}} disabled={!managed} onDenied={onDenied} onSelect={c=>setPolicy('schedule',{calendarId:c.id,timeZone:c.timeZone})}/>
   <NumberField label="Time to finish (minutes)" min={1} value={workingMinutes} disabled={!managed} onChange={value=>setPolicy('deadlines',{workingMinutes:value})} help="Choose the actual time allowed for this work. The workbook does not define it."/>
   <NumberField label="Required proof files" min={0} max={20} value={p.evidence?.sharedFileMinimum??0} disabled={!managed} onChange={sharedFileMinimum=>setPolicy('evidence',{sharedFileMinimum})} help="Additional files required before submission. Specialist evidence rules still apply."/>
   {profile==='OOS_REPLENISHMENT'&&!savedSources.length&&<SelectField label="Marketplace" value={marketplace} disabled={!managed} onChange={v=>setMarketplace(v||'')} options={[{value:'amazon.in',label:'Amazon India'},{value:'ajio',label:'AJIO'}]} help="Choose the market to suggest the correct inventory sources."/>}
   {profile==='MANAGEMENT_REQUEST'&&p.assignment?.strategy!=='EXPLICIT'&&<SelectField label="Work belongs to" value={scope} disabled={!managed} onChange={v=>v&&route(v==='TEAM'?'MANAGER_ASSIGNMENT':'SELLER_OWNER')} options={[{value:'SELLER',label:'Assigned sellers'},{value:'TEAM',label:'Internal team'}]}/>}
  </div>
  <hr className="cts-divider"/>
  <h3 className="cts-subheading">Assignment and review</h3>
  <p>{p.assignment?.strategy==='EXPLICIT'?'This draft uses selected employees.':scope==='TEAM'?'The selected team determines eligible employees.':'The selected sellers determine eligible employees.'} {p.review?.routing==='SUPERVISOR'?'The current supervisor reviews work.':p.review?.reviewerId?'The saved reviewer is retained.':'Standard settings use the current supervisor.'}</p>
  {managed&&p.assignment?.strategy==='EXPLICIT'&&<AntButton onClick={()=>route('SELLER_OWNER')}>Use seller owner and supervisor</AntButton>}
  <h3 className="cts-subheading" style={{marginTop:18}}>Data used for this task</h3>
  <p>{sourceList.length?sourceList.map(sourceLabel).join(', '):'Choose a marketplace to suggest data sources.'}</p>
  <p className="cts-help">These are intended sources, not confirmation of a live integration or account access. Standard settings use a zero additional coverage threshold and preserve existing evidence requirements.</p>
  <h3 className="cts-subheading" style={{marginTop:18}}>Completion</h3>
  <p>{p.completion?.criteria||(buyBox?'Check reported issues, record actions and submit for system review.':'Finish the required activities, record exceptions and submit for supervisor review.')}</p>
  {buyBox&&<Notice title="Buy Box recovery is separate from task approval" tone="warning">The existing catalog identifies reported issues. Live ownership verification is not connected; an unverified issue cannot be marked recovered.</Notice>}
  <p className="cts-help">Set recurring schedules after publication. Use extra settings only to review or change a non-standard workflow requirement.</p>
 </div>;
}

export default function PolicyEditor({ section, definition, setDefinition, setPolicy, users, disabled, onDenied, advanced=false }) {
  const policy = definition.policy;
  const extras=!cleanTasksWorkspace||advanced;
  const label=(old,simple)=>cleanTasksWorkspace?simple:old;
  if (section === 'sources') {
    const source = policy.sources || {};
    return <>
      <div className="cts-field-grid"><SelectField label={label('Operating mode','How staff get data')} value={source.mode} onChange={mode => setPolicy('sources', { mode })} options={[
        { value: 'INTEGRATED', label: 'Connected source' }, { value: 'IMPORTED', label: 'Validated file import' }, { value: 'MANUAL', label: 'Recorded manual source' },
      ]} disabled={disabled} help="Choosing a mode records the intended policy. It does not establish a live connection." />
      <NumberField label={label('Minimum coverage (%)','Required data (%)')} min={0} max={100} value={source.minimumCoveragePct} onChange={minimumCoveragePct => setPolicy('sources', { minimumCoveragePct })} disabled={disabled} help="Leave unresolved until the required population and threshold are approved." /></div>
      <hr className="cts-divider" /><TokenField label={label('Approved source keys','Approved data sources')} values={source.allowedSourceKeys} onChange={allowedSourceKeys => setPolicy('sources', { allowedSourceKeys })} disabled={disabled} help="Use reviewed source references. A portal address or an arbitrary fetch URL cannot act as a source contract." />
      <NumberField label={label('Maximum source age (minutes)','Data must be newer than (minutes)')} min={1} value={source.maxAgeMinutes} onChange={maxAgeMinutes => setPolicy('sources', { maxAgeMinutes })} disabled={disabled} help="A missing freshness rule remains unresolved." />
    </>;
  }
  if (section === 'assignment') {
    const assignment = policy.assignment || {};
    const isDynamic=policy.review?.routing==='SUPERVISOR';
    const changeStrategy=strategy=>{const review={...(policy.review||{}),reviewerId:null};if(strategy==='EXPLICIT'){delete review.routing;}else{review.routing='SUPERVISOR';if(!review.mode||review.mode==='NONE')review.mode=definition.profileKey==='BUY_BOX_RECOVERY'?'SYSTEM_FIRST':'HUMAN';}setDefinition({...definition,policy:{...policy,assignment:{...assignment,strategy,assigneeIds:strategy==='EXPLICIT'?[]:null},review}});};
    return <>
      <SelectField label={label('Assignment strategy','How work is assigned')} value={assignment.strategy} onChange={changeStrategy} options={[
        { value: 'EXPLICIT', label: 'Choose employees' }, { value: 'SELLER_OWNER', label: 'Current seller owner and supervisor' }, { value: 'MANAGER_ASSIGNMENT', label: 'Internal team and supervisor',disabled:definition.profileKey!=='MANAGEMENT_REQUEST' },
      ]} disabled={disabled} />
      {isDynamic&&<Notice title="Reusable assignment" tone="locked">The employee and direct supervisor are selected from the current authorized scope when the task is assigned. No fixed employee or reviewer is saved in this version.</Notice>}
      <div className="cts-field-grid"><PersonField label={label('Accountable owner','Person in charge')} value={assignment.ownerId} onChange={ownerId => setPolicy('assignment', { ownerId })} users={users} capability="canOwn" disabled={disabled} onDenied={onDenied} />
      {!isDynamic&&<PersonField label={label('Assigned employees','Employees')} value={assignment.assigneeIds} onChange={assigneeIds => setPolicy('assignment', { assigneeIds,...(cleanTasksWorkspace?{strategy:'EXPLICIT'}:{}) })} users={users} disabled={disabled} multiple onDenied={onDenied} />}</div>
      <Notice title="Handoff recipients are checked when work is assigned" tone="locked">Workbook team names and support-person notes are source hints. They do not grant access or assign a person. Every later handoff must name an eligible recipient, internal owner, due time and next action.</Notice>
    </>;
  }
  if (section === 'schedule') {
    const schedule = policy.schedule || {}, deadlines = policy.deadlines || {};
    const recurring = ['DAILY', 'WEEKLY', 'TWICE_WEEKLY', 'MONTHLY'].includes(schedule.frequency);
    return <>
      <div className="cts-field-grid"><SelectField label={label('Cadence','When work starts')} value={schedule.frequency} onChange={frequency => setDefinition(changeFrequency(definition, frequency))} options={cleanTasksWorkspace?[{value:'MANUAL',label:'Manager assigns the task'},...['DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY','EVENT'].filter(v=>v===schedule.frequency).map(value=>({value,label:value+' (not an executable recurring contract)',disabled:true}))]:['MANUAL', 'DAILY', 'WEEKLY', 'TWICE_WEEKLY', 'MONTHLY', 'EVENT']} disabled={disabled} />
      {extras&&<TextField label={label('Time zone','Time zone')} value={schedule.timeZone} onChange={timeZone => setPolicy('schedule', { timeZone })} placeholder="For example, Asia/Kolkata" maxLength={80} disabled={disabled||cleanTasksWorkspace} />}</div>
      {cleanTasksWorkspace&&<Notice title="Recurrence is approved after publication" tone="locked">Save a MANUAL execution contract with a working-minute deadline. Use Schedules to approve daily, weekly or monthly recurring assignments against the current calendar revision.</Notice>}
      <div className="cts-field-grid" style={{ marginTop: 18 }}>{cleanTasksWorkspace?<CalendarField schedule={schedule} disabled={disabled} onDenied={onDenied} onSelect={calendar=>setPolicy('schedule',{calendarId:calendar.id,timeZone:calendar.timeZone,...(!schedule.frequency?{frequency:'MANUAL'}:{})})}/>:<TextField label="Business calendar reference" value={schedule.calendarId} onChange={calendarId => setPolicy('schedule', { calendarId })} maxLength={50} placeholder="Unresolved" disabled={disabled} help="Use an approved calendar reference. No working week is inferred from the source." />}
      {recurring && <TextField label="Local run time" type="time" value={schedule.localTime} onChange={localTime => setPolicy('schedule', { localTime })} disabled={disabled} />}
      {schedule.frequency === 'EVENT' && <TextField label="Triggering event reference" value={schedule.eventKey} onChange={eventKey => setPolicy('schedule', { eventKey })} maxLength={80} disabled={disabled} />}</div>
      {['WEEKLY', 'TWICE_WEEKLY'].includes(schedule.frequency) && <CheckGroup label="Weekdays" values={schedule.weekdays} options={WEEKDAYS.map((label, index) => ({ label, value: index + 1 }))} onChange={weekdays => setPolicy('schedule', { weekdays })} disabled={disabled} help={schedule.frequency === 'TWICE_WEEKLY' ? 'Choose exactly two weekdays.' : undefined} />}
      {schedule.frequency === 'MONTHLY' && <NumberField label="Day of month" min={1} max={31} value={schedule.monthDay} onChange={monthDay => setPolicy('schedule', { monthDay })} disabled={disabled} />}
      {recurring && <SelectField label="Missed-run handling" value={schedule.missedRun} onChange={missedRun => setPolicy('schedule', { missedRun })} options={[
        { value: 'SKIP', label: 'Record and skip the missed occurrence' }, { value: 'DEFER', label: 'Record a deferred occurrence' }, { value: 'MANUAL_REPLAY', label: 'Require an authorized replay' },
      ]} disabled={disabled} />}
      <hr className="cts-divider" /><h3 className="cts-subheading">{cleanTasksWorkspace?'Time to finish':'Separate working time from response and outcome deadlines'}</h3>
      <div className="cts-field-grid cts-field-grid--three">{[
        ['workingMinutes', 'Expected working time (minutes)'], ['responseMinutes', 'Response deadline (minutes)'], ['outcomeMinutes', 'Outcome deadline (minutes)'],
      ].filter(([key])=>extras||key==='workingMinutes').map(([key, title]) => <NumberField key={key} label={cleanTasksWorkspace&&key==='workingMinutes'?'Time to finish (minutes)':title} min={1} value={deadlines[key]} onChange={value => setPolicy('deadlines', { [key]: value })} disabled={disabled} />)}</div>
      <p className="cts-help" style={{ marginTop: 16 }}>Saving these rules does not start a scheduler or create tasks.</p>
    </>;
  }
  if (section === 'evidence') {
    const evidence = policy.evidence || {}, completion = policy.completion || {};
    return <>
      <CheckGroup label={label('Required evidence types','Proof needed')} options={EVIDENCE_KINDS} values={evidence.requiredKinds} onChange={requiredKinds => setPolicy('evidence', { requiredKinds })} disabled={disabled} />
      <div className="cts-field-grid"><NumberField label={label('Minimum evidence count','Minimum proof files or records')} min={0} max={100} value={evidence.minimumCount} onChange={minimumCount => setPolicy('evidence', { minimumCount })} disabled={disabled} />
      <NumberField label="Required shared attachment files" min={0} max={20} value={evidence.sharedFileMinimum??0} onChange={sharedFileMinimum=>setPolicy('evidence',{sharedFileMinimum})} disabled={disabled}/>
      {extras&&<NumberField label={label('Maximum evidence age (minutes)','Proof age limit (minutes)')} min={1} value={evidence.maxAgeMinutes} onChange={maxAgeMinutes => setPolicy('evidence', { maxAgeMinutes })} disabled={disabled} />}</div>
      <p className="cts-help">Shared attachments are additional proof. Existing specialist evidence and verification rules still apply.</p>
      <hr className="cts-divider" /><SelectField label={label('Completion rule','How work is completed')} value={completion.mode} onChange={mode => setPolicy('completion', { mode })} options={[
        { value: 'DELIVERABLES', label: 'Required work is accepted' }, { value: 'MONITORING_DISPOSITION', label: 'Result is recorded' }, { value: 'VERIFIED_RECOVERY', label: 'Problem is confirmed fixed' },
      ]} disabled={disabled} />
      <TextAreaField label={label('Acceptance criteria','What counts as complete')} value={completion.criteria} onChange={criteria => setPolicy('completion', { criteria: criteria || null })} maxLength={3000} disabled={disabled} placeholder="Describe what must be true and what evidence proves it." />
      <CheckGroup label={label('Required activity outputs','Steps to finish')} values={completion.requiredOutputKeys} options={definition.activities.map(activity => ({ value: activity.key, label: activity.title || 'Untitled activity' }))} onChange={requiredOutputKeys => setPolicy('completion', { requiredOutputKeys })} disabled={disabled} help={definition.activities.length ? 'Choose the exact outputs the completion rule depends on.' : 'Add typed activities in Activities and branches before choosing required outputs.'} />
    </>;
  }
  if (section === 'review') {
    const review = policy.review || {}, escalation = policy.escalation || {};
    return <>
      <SelectField label={label('Review policy','How work is checked')} value={review.mode} onChange={mode => setPolicy('review', { mode, ...(mode === 'NONE' ? { reviewerId: null, fallbackQueue: null } : {}) })} options={[
        { value: 'HUMAN', label: 'Manager reviews the work' }, { value: 'SYSTEM_FIRST', label: 'System checks first, manager checks exceptions' }, { value: 'NONE', label: 'No review required',disabled:review.routing==='SUPERVISOR' },
      ]} disabled={disabled} />
      {review.mode !== 'NONE' && <div className="cts-field-grid">{review.routing==='SUPERVISOR'?<Notice title="Supervisor review" tone="locked">Reviewer is resolved from the employee's current supervisor mapping.</Notice>:<PersonField label={label('Independent reviewer','Reviewer')} value={review.reviewerId} onChange={reviewerId => setPolicy('review', { reviewerId })} users={users} capability="canReview" exclude={policy.assignment?.assigneeIds || []} disabled={disabled} onDenied={onDenied} />}
      {extras&&<TextField label={label('Review fallback queue','Backup review group')} value={review.fallbackQueue} onChange={fallbackQueue => setPolicy('review', { fallbackQueue })} disabled={disabled} maxLength={80} help="Use the approved routing reference when a specific reviewer is unavailable." />}</div>}
      <hr className="cts-divider" /><h3 className="cts-subheading">Escalation routing</h3>
      <div className="cts-field-grid"><PersonField label={label('Escalation owner','Who handles delays')} value={escalation.ownerId} onChange={ownerId => setPolicy('escalation', { ownerId })} users={users} capability="canOwn" disabled={disabled} onDenied={onDenied} />
      {extras&&<TextField label={label('Escalation fallback queue','Backup manager group')} value={escalation.fallbackQueue} onChange={fallbackQueue => setPolicy('escalation', { fallbackQueue })} disabled={disabled} maxLength={80} />}</div>
      <NumberField label={label('Escalate after (minutes)','Notify manager after (minutes)')} min={1} value={escalation.afterMinutes} onChange={afterMinutes => setPolicy('escalation', { afterMinutes })} disabled={disabled} />
      <Notice title="Verification capability stays explicit" tone="locked">Selecting system verification records a requirement. Publication remains blocked until the matching workflow and verification source are implemented.</Notice>
    </>;
  }
  return null;
}
