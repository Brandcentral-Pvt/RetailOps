import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Empty, Input, Select, Spin } from 'antd';
import { CalendarDays, History, RefreshCw } from 'lucide-react';
import tasksApi from '../services/tasksApi';

const {TextArea}=Input;
const id=()=>globalThis.crypto?.randomUUID?.().replace(/-/g,'').slice(0,24)
  || `calendar_${Date.now()}_${Math.random().toString(36).slice(2)}`;
const weekdays=[['Monday',1],['Tuesday',2],['Wednesday',3],['Thursday',4],['Friday',5],['Saturday',6],['Sunday',7]]
  .map(([label,value])=>({label,value}));
const defaults={name:'',timeZone:'',workingDays:[],startLocal:'',endLocal:'',closedDates:[]};
const initialPreview={frequency:'DAILY',localTime:'',weekdays:[],monthDay:1,missedRun:'',startDate:'',days:30,groupKey:'main'};
const stringDates=dates=>dates.join('\n');
function parseDates(raw){
  return [...new Set(raw.split(/[,\n]+/).map(s=>s.trim()).filter(Boolean))].sort();
}
const accessLoss=error=>[401,403].includes(error?.status);
const uncertain=error=>!error?.status||error.status>=500;
function useCalendarCommands({afterSuccess,onDenied}){
  const [pending,setPending]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(null);
  async function send(type,body,act){
    if(busy)return;
    const command=pending?.type===type?pending.body:body;
    setPending({type,body:command});setBusy(true);setError(null);
    try {
      const response=await act(command);
      setPending(null);
      await afterSuccess?.(response);
    }catch(e){
      if(accessLoss(e)){setPending(null);onDenied?.();}
      else if(uncertain(e))setError('Result is uncertain. Retry the exact same calendar command before editing.');
      else{setPending(null);setError(e.message);}
    }finally{setBusy(false);}
  }
  return {pending,busy,error,send};
}

export default function BusinessCalendars({onDenied}){
  const [status,setStatus]=useState('loading'),[calendars,setCalendars]=useState([]),[selected,setSelected]=useState('');
  const [form,setForm]=useState(defaults),[closures,setClosures]=useState(''),[historical,setHistorical]=useState([]);
  const [revision,setRevision]=useState(0),[preview,setPreview]=useState(initialPreview),[forecast,setForecast]=useState(null);
  const [error,setError]=useState(null),[loading,setLoading]=useState(false);
  const [refreshKey,setRefreshKey]=useState(0);
  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const r=await tasksApi.r4Calendars();
      setCalendars(r.data.calendars||[]);setError(null);
    }catch(e){if(accessLoss(e))onDenied?.();else setError(e.message);}
    finally{setLoading(false);}
  },[onDenied]);
  useEffect(()=>{
    let active=true;
    tasksApi.r4CalendarStatus().then(r=>{
      if(!active)return;
      setStatus(r.data.enabled?'ready':'disabled');
    }).catch(e=>{if(!active)return;if(accessLoss(e))onDenied?.();else{setStatus('error');setError(e.message);}});
    return()=>{active=false;};
  },[onDenied,refreshKey]);
  useEffect(()=>{if(status==='ready')load();},[status,load]);
  const select=(row)=>{
    setSelected(row?.id||'');
    setForm(row?.definition?{...row.definition}:defaults);
    setClosures(stringDates(row?.definition?.closedDates||[]));
    setRevision(row?.revision||0);setHistorical([]);setForecast(null);setError(null);
    if(row?.id){
      tasksApi.r4CalendarVersions(row.id).then(r=>setHistorical(r.data.versions||[]))
        .catch(e=>{if(accessLoss(e))onDenied?.();else setError(e.message);});
    }
  };
  const set=(key,value)=>{setForm(v=>({...v,[key]:value}));setForecast(null);};
  const commands=useCalendarCommands({onDenied,afterSuccess:async r=>{
    await load();
    const result=await tasksApi.r4Calendar(r.data.id);
    select(result.data);
  }});
  const definition={...form,closedDates:parseDates(closures)};
  async function save(){
    const body={requestId:id(),expectedRevision:revision,definition};
    await commands.send(selected?'revise':'create',body,
      payload=>selected?tasksApi.r4CalendarRevise(selected,payload):tasksApi.r4CalendarCreate(payload));
  }
  const [previewBusy,setPreviewBusy]=useState(false);
  const [previewError,setPreviewError]=useState('');
  async function runPreview(){
    if(!selected||previewBusy)return;
    const latest=calendars.find(c=>c.id===selected);
    if(!latest)return;
    const policy={frequency:preview.frequency,timeZone:latest.timeZone,calendarId:selected,
      ...(preview.frequency==='MANUAL'||preview.frequency==='EVENT'?{}
        :{localTime:preview.localTime,missedRun:preview.missedRun,
          ...(['WEEKLY','TWICE_WEEKLY'].includes(preview.frequency)?{weekdays:preview.weekdays}:{}),
          ...(preview.frequency==='MONTHLY'?{monthDay:preview.monthDay}:{})})};
    setPreviewBusy(true);setPreviewError('');
    try {
      const r=await tasksApi.r4CalendarPreview({calendarId:selected,policy,startDate:preview.startDate,
        days:preview.days,groupKey:preview.groupKey});
      setForecast(r.data);
    }catch(e){if(accessLoss(e))onDenied?.();else setPreviewError(e.message);}
    finally{setPreviewBusy(false);}
  }
  if(status==='loading')return <div className="r4-centered"><Spin/> Checking business calendar access</div>;
  if(status==='disabled')return <Alert type="info" showIcon message="Business calendar authoring is disabled"
    description="Recurring task admissions remain disabled. An authorized operator can enable the separate calendar gate after deployment verification."/>;
  if(status==='error')return <Alert type="error" showIcon message={error||'Calendar service unavailable'}
    action={<Button onClick={()=>setRefreshKey(x=>x+1)}>Retry</Button>}/>;
  return <div className="r4-calendar" data-testid="r4-business-calendars">
    <div className="r4-section"><div className="r4-row r4-row--top">
      <h3><CalendarDays size={17} style={{display:'inline',verticalAlign:'middle',marginRight:8}}/>Business calendars</h3>
      <Button size="small" icon={<RefreshCw size={14}/>} loading={loading} onClick={load}>Reload</Button>
    </div><p className="r4-muted">An administrator defines working days, local hours and closures. Calendar versions remain auditable. This forecasts possible occurrences only and never schedules or creates a task.</p>
      <div className="r4-form-grid">
        <label className="r4-field"><span>Saved calendar</span>
          <Select value={selected||'new'} showSearch optionFilterProp="label" onChange={value=>
            select(value==='new'?null:calendars.find(c=>c.id===value))}
            options={[{value:'new',label:'Create a new calendar'},...calendars.map(c=>({value:c.id,label:`${c.name} (v${c.revision})`}))]}/>
        </label>
        <label className="r4-field"><span>Name</span><Input value={form.name} maxLength={160}
          onChange={e=>set('name',e.target.value)} placeholder="Describe the approved business calendar"/></label>
        <label className="r4-field"><span>IANA time zone</span>
          <Input value={form.timeZone} maxLength={80} disabled={Boolean(selected)}
            onChange={e=>set('timeZone',e.target.value)} placeholder="e.g. Asia/Kolkata"/></label>
        <label className="r4-field"><span>Working weekdays</span>
          <Select mode="multiple" value={form.workingDays} placeholder="Select approved workdays"
            options={weekdays} onChange={v=>set('workingDays',v)} maxTagCount="responsive"/></label>
        <label className="r4-field"><span>Work starts, local</span>
          <input className="r4-input" type="time" value={form.startLocal}
            onChange={e=>set('startLocal',e.target.value)}/></label>
        <label className="r4-field"><span>Work ends, local</span>
          <input className="r4-input" type="time" value={form.endLocal}
            onChange={e=>set('endLocal',e.target.value)}/></label>
        <label className="r4-field r4-field--wide"><span>Dates closed for holidays and exceptions, one YYYY-MM-DD per line</span>
          <TextArea rows={3} value={closures} placeholder="2026-12-25" onChange={e=>{setClosures(e.target.value);setForecast(null);}}/></label>
      </div>
      {commands.error&&<Alert type="error" showIcon message={commands.error} style={{marginBottom:12}}
        action={commands.pending&&<Button size="small" onClick={save}>Retry exact command</Button>}/>}
      {error&&<Alert type="error" showIcon message={error} style={{marginBottom:12}}/>}
      <div className="r4-row"><Button type="primary" disabled={commands.busy||Boolean(commands.pending)}
        loading={commands.busy} onClick={save}>
        {selected?'Save reviewed calendar revision':'Create calendar'}</Button>
        <span className="r4-muted">{selected?`Current revision ${revision}. Changing the time zone requires a new calendar.`:'No default calendar or holiday policy is inferred.'}</span></div>
      {!!historical.length&&<details className="r4-history"><summary><History size={14}/> Immutable version history</summary>
        {historical.map(h=><div className="r4-history-row" key={h.id}>
          <b>Revision {h.revision}</b><small>{new Date(h.createdAtUtc).toLocaleString()}</small>
          <small>Definition: {h.hash?.slice(0,16)}...</small></div>)}</details>}
    </div>
    <div className="r4-section">
      <h3>Schedule preview</h3>
      <p className="r4-muted">Uses the currently saved calendar version, not unsaved changes above. No task is admitted, no missed run is silently backfilled and no provider is contacted.</p>
      {!selected?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Save or select an approved calendar first" />:
        <><div className="r4-form-grid">
          <label className="r4-field"><span>Cadence</span>
            <Select value={preview.frequency} options={['MANUAL','EVENT','DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY']
              .map(value=>({value,label:value.replaceAll('_',' ')}))}
              onChange={value=>{setPreview(v=>({...v,frequency:value,weekdays:[]}));setForecast(null);}}/></label>
          <label className="r4-field"><span>Local occurrence time</span>
            <input className="r4-input" type="time" value={preview.localTime}
              disabled={['MANUAL','EVENT'].includes(preview.frequency)}
              onChange={e=>setPreview(v=>({...v,localTime:e.target.value}))}/></label>
          {['WEEKLY','TWICE_WEEKLY'].includes(preview.frequency)&&<label className="r4-field">
            <span>Days (exactly {preview.frequency==='WEEKLY'?1:2})</span>
            <Select mode="multiple" value={preview.weekdays} options={weekdays}
              onChange={days=>setPreview(v=>({...v,weekdays:days}))}/></label>}
          {preview.frequency==='MONTHLY'&&<label className="r4-field"><span>Day of month</span>
            <Input type="number" min={1} max={31} value={preview.monthDay}
              onChange={e=>setPreview(v=>({...v,monthDay:Number(e.target.value)}))}/></label>}
          {!['MANUAL','EVENT'].includes(preview.frequency)&&<label className="r4-field"><span>Missed run handling</span>
            <Select value={preview.missedRun||undefined}
              options={[{value:'SKIP',label:'Record missed, no backfill'},{value:'DEFER',label:'Defer for manager rescheduling'},
                {value:'MANUAL_REPLAY',label:'Require manual replay decision'}]}
              onChange={value=>setPreview(v=>({...v,missedRun:value}))}/></label>}
          <label className="r4-field"><span>First local date</span>
            <input className="r4-input" type="date" value={preview.startDate}
              onChange={e=>setPreview(v=>({...v,startDate:e.target.value}))}/></label>
          <label className="r4-field"><span>Window, days (1 to 90)</span>
            <Input type="number" min={1} max={90} value={preview.days}
              onChange={e=>setPreview(v=>({...v,days:Number(e.target.value)}))}/></label>
        </div>
        {previewError&&<Alert type="error" showIcon message={previewError} style={{marginBottom:12}}/>}
        <Button loading={previewBusy} disabled={!preview.startDate||previewBusy}
          onClick={runPreview}>Preview approved occurrence dates</Button>
        {forecast&&<div className="r4-calendar-results" aria-live="polite">
          <h4>Forecast from calendar version {forecast.calendarRevision}</h4>
          {forecast.reason&&<p className="r4-muted">{forecast.reason.replaceAll('_',' ')}. Event and manual work require a deliberate separate trigger.</p>}
          {forecast.occurrences?.length?<div className="r4-calendar-table-wrap"><table className="r4-calendar-table">
            <thead><tr><th>Local date</th><th>UTC instant</th><th>Decision</th><th>Reason</th></tr></thead>
            <tbody>{forecast.occurrences.map(o=><tr key={o.occurrenceKey}>
              <td>{o.localDate}</td><td>{o.atUtc}</td><td>{o.disposition}</td>
              <td>{o.reason||'Approved planned date'}</td></tr>)}</tbody></table></div>:
            <p className="r4-muted">No automatic occurrences for this cadence in the selected window.</p>}
        </div>}
        </>}
    </div>
  </div>;
}
