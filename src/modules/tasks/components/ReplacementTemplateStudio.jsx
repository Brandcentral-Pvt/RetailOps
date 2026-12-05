import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Checkbox, Col, Drawer, Empty, Form, Input, InputNumber, Pagination, Row, Select, Space, Spin, Switch, Tag, Typography } from 'antd';
import { PlusOutlined, EyeOutlined, SaveOutlined, CheckCircleOutlined, DeleteOutlined, ReloadOutlined } from '@ant-design/icons';
import tasksApi from '../services/retainedTasksApi';

const { Text, Title } = Typography;
const uid=prefix=>prefix+'_'+Math.random().toString(36).slice(2,12);
const types=['CHECKLIST','FORM_INPUT','SELECT_SOURCE','DATA_REVIEW','TABLE_REVIEW','FILE_UPLOAD','COMMUNICATION','EVIDENCE_REVIEW'];
const fieldTypes=['text','number','boolean','select','date','url'];
const validators=['FIELDS_VALID','BOOLEAN_CONFIRMED','NONEMPTY_TEXT','SOURCE_SELECTED','EVIDENCE_LINKED'];
const views=[{label:'Standard overview',value:'STANDARD_V1'},{label:'Guided activity workspace',value:'GUIDED_V1'},{label:'Buy Box monitoring',value:'BUY_BOX_V1'}];
const weekdays=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((label,i)=>({label,value:i+1}));
const clone=x=>JSON.parse(JSON.stringify(x));
function newActivity(type='CHECKLIST'){
  const confirmed=type==='CHECKLIST',source=type==='SELECT_SOURCE',evidence=['FILE_UPLOAD','EVIDENCE_REVIEW'].includes(type);
  const fieldType=confirmed?'boolean':source?'select':'text';
  const field={key:uid('field'),type:fieldType,label:confirmed?'Confirm the check':source?'Choose source':'Observation',required:true,...(source?{options:['Source 1','Source 2']}: {})};
  return {key:uid('activity'),title:confirmed?'Confirm status':'Record findings',instructions:'Review the assigned work and record the result.',type,required:true,evidenceRequired:evidence,validatorKey:confirmed?'BOOLEAN_CONFIRMED':source?'SOURCE_SELECTED':evidence?'EVIDENCE_LINKED':'FIELDS_VALID',fields:[field]};
}
function newPhase(type='CHECKLIST'){return {key:uid('phase'),title:'Operational checks',description:'',activities:[newActivity(type)]};}
function buyBoxPolicy(){return {merchantMappings:[{sellerId:'',merchantIds:[]}],maxObservationAgeMinutes:60,context:'CREATORS_DEFAULT_IN'};}
function buyBoxWorkflow(){const activity=(key,title,instructions)=>({...newActivity('CHECKLIST'),key,title,instructions});return {schemaVersion:'2.0',phases:[{key:'portfolio',title:'Portfolio and observation checks',activities:[activity('portfolio_check','Confirm assigned portfolio','Review pinned seller and ASIN coverage.'),activity('monitor_offers','Inspect Buy Box observations','Review confirmed, unknown and excluded observations. Do not infer recovery.')]},{key:'remediation',title:'Investigate and record actions',activities:[activity('investigate','Investigate affected ASINs','Use the dedicated ASIN workspace; record suspected causes and blocked dependencies.'),activity('corrective_action','Review recorded actions','Record a current action or blocked dependency for each unresolved item.')]},{key:'handoff',title:'Submit work',activities:[activity('submit','Confirm work ready','Review activity inputs, current evidence and item actions before submission.')]}]};}
function initial(viewKey='STANDARD_V1'){
  const guided=viewKey==='GUIDED_V1';
  return {name:viewKey==='BUY_BOX_V1'?'Buy Box Monitoring and Recovery':'',description:'',viewKey,marketplace:'amazon.in',assigneeIds:[],reviewerId:'',slaHours:24,
    schedule:{frequency:'MANUAL',timeZone:'Asia/Kolkata'},workflow:viewKey==='BUY_BOX_V1'?buyBoxWorkflow():{schemaVersion:'2.0',phases:[newPhase(guided?'FORM_INPUT':'CHECKLIST')]},...(viewKey==='BUY_BOX_V1'?{buyBox:buyBoxPolicy()}:{})};
}
function asOptions(items,selected=[]){
  const out=(items||[]).map(x=>({value:x.Id,label:x.FullName||x.Id}));
  for(const id of selected.filter(Boolean))if(!out.some(x=>x.value===id))out.push({value:id,label:id+' (not in current picker)'});
  return out;
}
function FieldPreview({field}){
  return <Form.Item label={field.label} required={field.required} style={{marginBottom:8}}>
    {field.type==='boolean'?<Checkbox disabled>Confirm</Checkbox>:field.type==='number'?<InputNumber disabled style={{width:'100%'}}/>:field.type==='select'?<Select disabled options={(field.options||[]).map(value=>({value,label:value}))} placeholder="Select an option"/>:<Input disabled type={field.type==='date'?'date':'text'} placeholder={field.type==='url'?'HTTPS link':'Enter response'}/>}
  </Form.Item>;
}
function DefinitionPreview({preview}){
  if(!preview)return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Validate the draft to render a read-only preview." />;
  const d=preview.definition, phases=preview.plan?.phases||[], guided=d.viewKey==='GUIDED_V1',bbx=d.viewKey==='BUY_BOX_V1';
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <Alert showIcon type={preview.publishable?'success':'warning'} message={preview.publishable?'Definition and current assignments validated':'Draft is not publishable'} description={preview.publicationBlock?.message||'Preview only. No task, schedule, provider call or evidence is created.'}/>
    <Card size="small" title={d.name} extra={<Tag>{bbx?'Buy Box':guided?'Guided':'Standard'}</Tag>}>
      <Text type="secondary">{d.description||'No description'}</Text>
      <Row gutter={[12,12]} style={{marginTop:12}}>
        <Col span={8}><Text type="secondary">Employees</Text><Title level={4}>{preview.scope.assigneeCount}</Title></Col>
        <Col span={8}><Text type="secondary">Assigned portfolios</Text><Title level={4}>{preview.scope.portfolioCount}</Title></Col>
        <Col span={8}><Text type="secondary">SLA</Text><Title level={4}>{d.slaHours}h</Title></Col>
      </Row>
      <Tag>Schedule disabled</Tag><Tag>{d.schedule?.frequency||'MANUAL'}</Tag>
    </Card>
    {bbx&&<Card size="small" title="Buy Box workspace preview"><Text type="secondary">The employee view includes portfolio KPIs, paginated ASIN observations, suspected root causes and action history. Preview makes no provider calls and displays no invented live counts.</Text><Row gutter={[8,8]} style={{marginTop:12}}>{['Eligible ASINs','Won','Lost','Unknown','Pending actions'].map(label=><Col xs={12} sm={8} key={label}><Card size="small"><Text>{label}</Text><div><Text type="secondary">Not evaluated</Text></div></Card></Col>)}</Row></Card>}
    {guided?phases.map((phase,i)=><Card size="small" key={phase.key} title={(i+1)+'. '+phase.title}>{phase.activities.map(a=><Card size="small" key={a.key} title={a.title} style={{marginBottom:10}} extra={<Tag>{a.visibility}</Tag>}><p>{a.instructions}</p><Space wrap><Tag>{a.type}</Tag>{a.evidenceRequired&&<Tag color="gold">Evidence required</Tag>}</Space><Form layout="vertical" style={{marginTop:10}}>{a.fields.map(f=><FieldPreview key={f.key} field={f}/>)}</Form></Card>)}</Card>):<Card size="small" title="Task checklist overview">{phases.map(phase=><div key={phase.key} style={{marginBottom:16}}><Text strong>{phase.title}</Text>{phase.activities.map(a=><div key={a.key} style={{marginTop:8}}><Checkbox disabled>{a.title}</Checkbox><Tag>{a.type}</Tag>{a.required&&<Tag>Required</Tag>}{a.evidenceRequired&&<Tag color="gold">Evidence</Tag>}<div><Text type="secondary">{a.instructions}</Text></div></div>)}</div>)}</Card>}
    <Text type="secondary">Studio preview is read-only. Published work can only be released manually in an explicitly enabled staging environment.</Text>
  </Space>;
}
function ActivityEditor({activity,update,remove,disabled,canRemove,previousFields}){
  const a=activity;
  function updateField(index,patch){update({...a,fields:a.fields.map((f,i)=>i===index?{...f,...patch}:f)});}
  return <Card size="small" style={{marginBottom:12}} title="Activity" extra={<Button danger type="text" icon={<DeleteOutlined/>} disabled={disabled||!canRemove} onClick={remove} aria-label="Remove activity"/>}>
    <Row gutter={12}>
      <Col xs={24} md={12}><Form.Item label="Activity title"><Input value={a.title} maxLength={180} onChange={e=>update({...a,title:e.target.value})}/></Form.Item></Col>
      <Col xs={24} md={12}><Form.Item label="Action type"><Select value={a.type} options={types.map(value=>({value,label:value.replaceAll('_',' ')}))} onChange={type=>update({...newActivity(type),key:a.key,title:a.title,instructions:a.instructions})}/></Form.Item></Col>
    </Row>
    <Form.Item label="Instructions"><Input.TextArea value={a.instructions} rows={2} maxLength={3000} onChange={e=>update({...a,instructions:e.target.value})}/></Form.Item>
    <Row gutter={12}>
      <Col xs={24} md={12}><Form.Item label="Completion validator"><Select value={a.validatorKey} options={validators.map(value=>({value,label:value.replaceAll('_',' ')}))} onChange={validatorKey=>update({...a,validatorKey})}/></Form.Item></Col>
      <Col xs={24} md={12}><Space style={{marginTop:28}}><Switch checked={a.required} onChange={required=>update({...a,required})}/><Text>Required</Text><Switch checked={a.evidenceRequired} onChange={evidenceRequired=>update({...a,evidenceRequired})}/><Text>Evidence</Text></Space></Col>
    </Row>
    <Form.Item label="Show activity when" extra="Conditions reference a required field in an earlier required activity. They are evaluated only after that activity is completed.">
      <Select allowClear placeholder="Always visible" value={a.visibleWhen?.field} options={previousFields.map(f=>({value:f.reference,label:f.activityTitle+' / '+f.label}))}
        onChange={field=>{const {visibleWhen:_visibleWhen,...rest}=a;const source=previousFields.find(f=>f.reference===field);update(field?{...rest,visibleWhen:{field,operator:'equals',value:source.type==='boolean'?true:source.type==='number'?0:source.type==='select'?source.options[0]:''}}:rest);}}/>
    </Form.Item>
    {a.visibleWhen&&<Card size="small" style={{marginBottom:8}}>
      {(()=>{const f=previousFields.find(x=>x.reference===a.visibleWhen.field),c=a.visibleWhen;
        if(!f)return <Alert type="warning" message="The referenced field is unavailable. Select an earlier required field."/>;
        const options=[{label:'Equals',value:'equals'},{label:'Does not equal',value:'notEquals'},{label:'Truthy',value:'truthy'}];
        if(c.operator==='in')options.push({label:'In (saved condition)',value:'in'});
        const change=patch=>update({...a,visibleWhen:{...c,...patch}});
        return <Row gutter={8}><Col xs={24} sm={12}><Form.Item label="Operator"><Select value={c.operator} options={options} onChange={operator=>change({operator,value:operator==='truthy'?true:f.type==='boolean'?true:f.type==='number'?0:f.type==='select'?f.options[0]:''})}/></Form.Item></Col>
          <Col xs={24} sm={12}><Form.Item label="Condition value">{c.operator==='in'?<Input disabled value={JSON.stringify(c.value)}/>:c.operator==='truthy'||f.type==='boolean'?<Select value={c.value} options={[{label:'Yes',value:true},{label:'No',value:false}]} onChange={value=>change({value})}/>:f.type==='number'?<InputNumber value={c.value} onChange={value=>change({value})} style={{width:'100%'}}/>:f.type==='select'?<Select value={c.value} options={f.options.map(value=>({label:value,value}))} onChange={value=>change({value})}/>:<Input value={c.value} onChange={e=>change({value:e.target.value})}/>}</Form.Item></Col></Row>;
      })()}
    </Card>}
    {a.fields.map((f,i)=><Card key={f.key} size="small" style={{marginBottom:8}} extra={<Button type="text" danger icon={<DeleteOutlined/>} disabled={disabled} onClick={()=>update({...a,fields:a.fields.filter((_,j)=>i!==j)})} aria-label="Remove field"/>}>
      <Row gutter={8}><Col xs={24} sm={12}><Form.Item label="Input label"><Input value={f.label} maxLength={140} onChange={e=>updateField(i,{label:e.target.value})}/></Form.Item></Col><Col xs={24} sm={12}><Form.Item label="Input type"><Select value={f.type} options={fieldTypes.map(value=>({value,label:value}))} onChange={type=>{const {options:_options,min:_min,max:_max,minLength:_minLength,maxLength:_maxLength,...rest}=f;update({...a,fields:a.fields.map((item,j)=>j===i?{...rest,type,...(type==='select'?{options:['Option 1','Option 2']}: {})}:item)});}}/></Form.Item></Col></Row>
      {f.type==='select'&&<Form.Item label="Choices"><Select mode="tags" value={f.options||[]} options={(f.options||[]).map(value=>({value,label:value}))} onChange={options=>updateField(i,{options})}/></Form.Item>}
      <Space><Switch checked={f.required} onChange={required=>updateField(i,{required})}/><Text>Required input</Text></Space>
    </Card>)}
    <Button disabled={disabled||a.fields.length>=20} icon={<PlusOutlined/>} onClick={()=>update({...a,fields:[...a.fields,{key:uid('field'),label:'New input',type:'text',required:true}]})}>Add input</Button>
  </Card>;
}
export function TemplateStudio({open=true,onClose,onSaved,executionEnabled,embedded=false,hideLibrary=false,initialTemplateId=null,initialVersionId=null,initialMode='view',onSelected,onPermissionDenied}){
  const [definition,setDefinition]=useState(initial);
  const [selected,setSelected]=useState(null),[parentId,setParentId]=useState(null);
  const [versions,setVersions]=useState([]),[page,setPage]=useState(1),[total,setTotal]=useState(0);
  const [employees,setEmployees]=useState([]),[reviewers,setReviewers]=useState([]);
  const [releaseAssignee,setReleaseAssignee]=useState(null),[releaseDate,setReleaseDate]=useState(''),[releaseResult,setReleaseResult]=useState(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(null),[preview,setPreview]=useState(null),[dirty,setDirty]=useState(false);
  const [contextReady,setContextReady]=useState(!initialTemplateId),[loadAttempt,setLoadAttempt]=useState(0);
  const mounted=useRef(true),operation=useRef(0),operationLock=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const frozen=Boolean(selected&&(selected.status==='PUBLISHED'||selected.retiredAt));
  const disabled=busy||frozen;
  function update(patch){setDefinition(old=>({...old,...patch}));setDirty(true);setPreview(null);setError(null);}
  function changeView(viewKey){setDefinition(old=>{const {buyBox,...rest}=old;return {...rest,viewKey,...(viewKey==='BUY_BOX_V1'?{buyBox:buyBox||buyBoxPolicy(),workflow:buyBoxWorkflow()}:{})};});setDirty(true);setPreview(null);setError(null);}
  function patchPhase(index,phase){update({workflow:{...definition.workflow,phases:definition.workflow.phases.map((p,i)=>i===index?phase:p)}});}
  function reset(viewKey='STANDARD_V1'){setDefinition(initial(viewKey));setSelected(null);setParentId(null);setPreview(null);setDirty(false);setError(null);}
  async function loadVersions(p=page,current=()=>mounted.current){const res=await tasksApi.studioVersions(p,20,initialTemplateId||undefined);if(!current())return;setVersions(res.data.versions);setTotal(res.data.pagination.total);setPage(p);}
  const report=useCallback(e=>{
    if(e.status===401||e.status===403){
      setSelected(null);setParentId(null);setDefinition(initial());setVersions([]);setEmployees([]);setReviewers([]);setPreview(null);setReleaseResult(null);setDirty(false);setContextReady(false);
      onPermissionDenied?.();
    }
    const fields=e.payload?.validation?.errors;setError([e.message,...(Array.isArray(fields)?fields.map(x=>x.field+': '+x.message):[])].join('\n'));
  },[onPermissionDenied]);
  async function perform(fn){
    if(operationLock.current)return;
    const ticket=++operation.current,route=window.location.pathname+window.location.search;
    const ownsOperation=()=>mounted.current&&ticket===operation.current;
    // Lazy navigation can change the address before the old editor unmounts.
    // A response from that editor must not override the destination the user chose.
    const current=()=>ownsOperation()&&window.location.pathname+window.location.search===route;
    operationLock.current=true;setBusy(true);setError(null);
    try{await fn(current);}catch(e){if(current())report(e);}finally{if(ownsOperation()){operationLock.current=false;setBusy(false);}}
  }
  // Opening a version synchronizes this editor with an external server definition.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(()=>{if(!open)return;let active=true;setBusy(true);setError(null);setContextReady(!initialTemplateId);
    Promise.all([
      tasksApi.studioVersions(1,20,initialTemplateId||undefined),tasksApi.getBrandManagers(),tasksApi.getReviewers(),
      initialTemplateId&&initialVersionId?tasksApi.studioVersion(initialTemplateId,initialVersionId):Promise.resolve(null)
    ]).then(([v,e,r,detail])=>{
      if(!active)return;
      setVersions(v.data.versions);setTotal(v.data.pagination.total);setPage(1);setEmployees(e.data||[]);setReviewers(r.data||[]);
      if(initialTemplateId&&!detail)throw new Error('No template version was selected. Return to the template library and select a version.');
      if(detail){
        const selectedVersion=detail.data;
        if(initialMode==='clone'){
          setSelected(null);setParentId(null);setDefinition({...clone(selectedVersion.definition),name:(selectedVersion.definition.name+' (Copy)').slice(0,180)});setDirty(true);
        }else if(initialMode==='new-version'){
          if(selectedVersion.retiredAt)throw new Error('Retired templates cannot receive new versions.');
          setSelected(null);setParentId(selectedVersion.templateId);setDefinition(clone(selectedVersion.definition));setDirty(true);
        }else{
          setSelected(selectedVersion);setDefinition(selectedVersion.definition);setParentId(selectedVersion.templateId);setDirty(false);
        }
      }
      setContextReady(true);
    }).catch(e=>{if(active)report(e);}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[open,initialTemplateId,initialVersionId,initialMode,loadAttempt,report]);
  function load(row){setReleaseResult(null);setReleaseAssignee(null);setReleaseDate('');perform(async current=>{
    const r=await tasksApi.studioVersion(row.templateId,row.id);if(!current())return;
    setSelected(r.data);setDefinition(r.data.definition);setParentId(r.data.templateId);setDirty(false);setPreview(null);setContextReady(true);onSelected?.(r.data);
  });}
  function save(){perform(async current=>{
    const r=selected?await tasksApi.studioSaveDraft(selected.templateId,selected.id,selected.revision,definition):await tasksApi.studioCreateDraft(definition,parentId);
    if(!current())return;
    const receipt={...r.data,templateId:selected?.templateId||r.data.templateId};
    setDirty(false);setPreview(null);
    // The committed identity is known before optional detail/library reads.
    // Navigate to it immediately; a failed refresh must not leave an old URL.
    if(onSaved){onSaved(receipt);return;}
    const detail=await tasksApi.studioVersion(receipt.templateId,receipt.id);if(!current())return;
    setSelected(detail.data);setDefinition(detail.data.definition);setParentId(detail.data.templateId);await loadVersions(1,current);
  });}
  function publish(){perform(async current=>{
    const r=await tasksApi.studioPublish(selected.templateId,selected.id,selected.revision);if(!current())return;
    setPreview(null);setDirty(false);
    if(onSaved){onSaved({...r.data,templateId:selected.templateId});return;}
    const detail=await tasksApi.studioVersion(selected.templateId,selected.id);if(!current())return;
    setSelected(detail.data);setDefinition(detail.data.definition);await loadVersions(1,current);
  });}
  const schedule=definition.schedule||{frequency:'MANUAL',timeZone:'Asia/Kolkata'};
  function priorFields(pi,ai){return definition.workflow.phases.flatMap((p,pj)=>p.activities.filter((a,aj)=>pj<pi||(pj===pi&&aj<ai))).filter(a=>a.required).flatMap(a=>a.fields.filter(f=>f.required).map(f=>({...f,reference:a.key+'.'+f.key,activityTitle:a.title})));}
  function release(){perform(async current=>{const when=new Date(releaseDate);if(!Number.isFinite(when.valueOf()))throw new Error('Choose an occurrence date and time.');const r=await tasksApi.studioRelease(selected.templateId,selected.id,{assigneeId:releaseAssignee,occurrenceAtUtc:when.toISOString()});if(current())setReleaseResult(r.data);});}
  function patchSchedule(patch){update({schedule:{...schedule,...patch}});}
  const canPublish=!busy&&!frozen&&!dirty&&selected?.status==='DRAFT'&&preview?.publishable&&preview.hash===selected.hash;
  const controls=<Space wrap><Tag color="gold">Staging only</Tag>{dirty&&<Tag color="orange">Unsaved changes</Tag>}{!initialTemplateId&&<Button disabled={busy} onClick={()=>{if(!dirty||window.confirm('Discard unsaved changes?'))reset();}}>New draft</Button>}</Space>;
  const content=<>
    <Alert showIcon type="info" message="Build and publish immutable template versions" description="Publishing does not activate recurrence or employee tasks. Buy Box observation capture requires a separate staging gate; recurring schedules remain disabled. Staging execution requires the separate server gate." style={{marginBottom:16}}/>
    {error&&<Alert showIcon closable onClose={()=>setError(null)} type="error" message={<span style={{whiteSpace:'pre-line'}}>{error}</span>} style={{marginBottom:12}}/>}
    {!contextReady?<Card><Spin spinning={busy}>{!busy&&<Button onClick={()=>setLoadAttempt(value=>value+1)}>Retry loading this version</Button>}</Spin></Card>:<Row gutter={[16,16]} align="top">
      {!hideLibrary&&<Col xs={24} lg={7}>
        <Card size="small" title="Version library" extra={<Button icon={<ReloadOutlined/>} type="text" disabled={busy} onClick={()=>perform(current=>loadVersions(page,current))} aria-label="Refresh versions"/>}>
          {versions.length===0?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No template versions yet"/>:versions.map(row=><Button key={row.id} block type={selected?.id===row.id?'primary':'default'} disabled={busy} onClick={()=>{if(!dirty||window.confirm('Discard unsaved changes?'))load(row);}} style={{height:'auto',marginBottom:8,textAlign:'left',whiteSpace:'normal'}}><div><Text strong>{row.name}</Text><div><Tag>v{row.version}</Tag><Tag color={row.status==='PUBLISHED'?'green':'default'}>{row.retiredAt?'RETIRED':row.status}</Tag></div></div></Button>)}
          <Pagination size="small" simple current={page} pageSize={20} total={total} onChange={p=>perform(current=>loadVersions(p,current))} disabled={busy}/>
        </Card>
        {!initialTemplateId&&<Card size="small" title="Start from a layout" style={{marginTop:12}}><Space direction="vertical" style={{width:'100%'}}>{views.map(v=><Button block key={v.value} disabled={busy} onClick={()=>{if(!dirty||window.confirm('Discard unsaved changes?'))reset(v.value);}}>{v.label}</Button>)}</Space></Card>}
      </Col>}
      <Col xs={24} lg={hideLibrary?24:17}>
        <Spin spinning={busy}>
        <Card title={selected?'Version '+selected.version+' · '+selected.status:'New template draft'} size="small" extra={selected?.status==='PUBLISHED'&&!selected.retiredAt?<Button disabled={busy} onClick={()=>{setSelected(null);setPreview(null);setDirty(true);}}>New version</Button>:null}>
          <Form layout="vertical" disabled={disabled}>
            <Form.Item label="Template name" required><Input value={definition.name} maxLength={180} onChange={e=>update({name:e.target.value})}/></Form.Item>
            <Form.Item label="Description"><Input.TextArea value={definition.description} maxLength={3000} rows={2} onChange={e=>update({description:e.target.value})}/></Form.Item>
            <Row gutter={12}>
              <Col xs={24} md={12}><Form.Item label="Trusted view"><Select value={definition.viewKey} options={views} onChange={changeView}/></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item label="SLA hours"><InputNumber style={{width:'100%'}} min={1} max={720} value={definition.slaHours} onChange={slaHours=>update({slaHours})}/></Form.Item></Col>
            </Row>
            <Form.Item label="Assigned employees" required extra="Scope comes from current explicit seller assignments."><Select showSearch mode="multiple" optionFilterProp="label" value={definition.assigneeIds} options={asOptions(employees,definition.assigneeIds)} onChange={assigneeIds=>update({assigneeIds})}/></Form.Item>
            <Form.Item label="Independent reviewer" required><Select showSearch optionFilterProp="label" value={definition.reviewerId||undefined} options={asOptions(reviewers,[definition.reviewerId]).filter(o=>!definition.assigneeIds.includes(o.value))} onChange={reviewerId=>update({reviewerId})}/></Form.Item>
            <Card size="small" title="Schedule configuration" extra={<Tag>Inactive</Tag>} style={{marginBottom:16}}>
              <Row gutter={12}><Col xs={24} md={12}><Form.Item label="Recurrence"><Select value={schedule.frequency} options={['MANUAL','DAILY','WEEKLY'].map(value=>({value,label:value}))} onChange={frequency=>update({schedule:{frequency,timeZone:schedule.timeZone,...(frequency!=='MANUAL'?{localTime:schedule.localTime||'09:00'}:{}),...(frequency==='WEEKLY'?{daysOfWeek:[1]}:{})}})}/></Form.Item></Col><Col xs={24} md={12}><Form.Item label="IANA time zone"><Input value={schedule.timeZone} onChange={e=>patchSchedule({timeZone:e.target.value})}/></Form.Item></Col></Row>
              {schedule.frequency!=='MANUAL'&&<Form.Item label="Local run time"><Input type="time" value={schedule.localTime} onChange={e=>patchSchedule({localTime:e.target.value})}/></Form.Item>}
              {schedule.frequency==='WEEKLY'&&<Form.Item label="Weekdays"><Checkbox.Group options={weekdays} value={schedule.daysOfWeek} onChange={daysOfWeek=>patchSchedule({daysOfWeek})}/></Form.Item>}
            </Card>
            {definition.viewKey==='BUY_BOX_V1'&&<Card size="small" title="Buy Box merchant policy" style={{marginBottom:16}}>
              <Alert showIcon type="info" message="Use exact Amazon merchant IDs" description="Seller names and current catalog winner fields cannot establish ownership. An authorized manager must configure mappings for every eligible assigned seller." style={{marginBottom:12}}/>
              <Form.Item label="Maximum observation age (minutes)"><InputNumber min={5} max={1440} value={definition.buyBox.maxObservationAgeMinutes} onChange={maxObservationAgeMinutes=>update({buyBox:{...definition.buyBox,maxObservationAgeMinutes}})} style={{width:'100%'}}/></Form.Item>
              {definition.buyBox.merchantMappings.map((m,i)=><Card key={i} size="small" style={{marginBottom:8}} extra={<Button danger type="text" disabled={disabled||definition.buyBox.merchantMappings.length<=1} onClick={()=>update({buyBox:{...definition.buyBox,merchantMappings:definition.buyBox.merchantMappings.filter((_,j)=>i!==j)}})} icon={<DeleteOutlined/>} aria-label="Remove merchant mapping"/>}>
                <Form.Item label="Internal seller ID" required><Input maxLength={50} value={m.sellerId} onChange={e=>update({buyBox:{...definition.buyBox,merchantMappings:definition.buyBox.merchantMappings.map((x,j)=>j===i?{...x,sellerId:e.target.value}:x)}})}/></Form.Item>
                <Form.Item label="Exact authorized merchant IDs" required><Select mode="tags" tokenSeparators={[',',' ']} value={m.merchantIds} onChange={merchantIds=>update({buyBox:{...definition.buyBox,merchantMappings:definition.buyBox.merchantMappings.map((x,j)=>j===i?{...x,merchantIds}:x)}})} placeholder="Enter merchant IDs"/></Form.Item>
              </Card>)}
              <Button icon={<PlusOutlined/>} disabled={disabled||definition.buyBox.merchantMappings.length>=1000} onClick={()=>update({buyBox:{...definition.buyBox,merchantMappings:[...definition.buyBox.merchantMappings,{sellerId:'',merchantIds:[]}]}})}>Add seller mapping</Button>
              <div style={{marginTop:8}}><Text type="secondary">Provider context: Amazon India Creators API. Automatic verification is inactive.</Text></div>
            </Card>}
            <Title level={5}>Workflow phases and activities</Title>
            {definition.workflow.phases.map((phase,pi)=><Card key={phase.key} size="small" title={'Phase '+(pi+1)} style={{marginBottom:12}} extra={<Button danger type="text" icon={<DeleteOutlined/>} disabled={disabled||definition.workflow.phases.length===1} onClick={()=>update({workflow:{...definition.workflow,phases:definition.workflow.phases.filter((_,j)=>pi!==j)}})} aria-label="Remove phase"/>}>
              <Form.Item label="Phase title"><Input value={phase.title} maxLength={160} onChange={e=>patchPhase(pi,{...phase,title:e.target.value})}/></Form.Item>
              {phase.activities.map((a,ai)=><ActivityEditor key={a.key} activity={a} previousFields={priorFields(pi,ai)} disabled={disabled} canRemove={phase.activities.length>1} update={activity=>patchPhase(pi,{...phase,activities:phase.activities.map((v,j)=>j===ai?activity:v)})} remove={()=>patchPhase(pi,{...phase,activities:phase.activities.filter((_,j)=>ai!==j)})}/>)}
              <Button icon={<PlusOutlined/>} disabled={disabled||phase.activities.length>=50} onClick={()=>patchPhase(pi,{...phase,activities:[...phase.activities,newActivity()]})}>Add activity</Button>
            </Card>)}
            <Button icon={<PlusOutlined/>} disabled={disabled||definition.workflow.phases.length>=30} onClick={()=>update({workflow:{...definition.workflow,phases:[...definition.workflow.phases,newPhase()]}})}>Add phase</Button>
          </Form>
          <Space wrap style={{marginTop:16}}>
            <Button icon={<EyeOutlined/>} disabled={busy} onClick={()=>perform(async current=>{const r=await tasksApi.studioPreview(definition);if(current())setPreview(r.data);})}>Validate & preview</Button>
            <Button icon={<SaveOutlined/>} disabled={disabled||Boolean(selected&&!dirty)} onClick={save}>Save draft</Button>
            <Button icon={<CheckCircleOutlined/>} type="primary" disabled={!canPublish} onClick={publish}>Publish immutable version</Button>
          </Space>
          {!frozen&&!canPublish&&<div style={{marginTop:8}}><Text type="secondary">Save first, then validate the exact saved revision to publish.</Text></div>}
        </Card>
        {executionEnabled&&selected?.status==='PUBLISHED'&&!selected.retiredAt&&<Card size="small" title="Release one staging occurrence" style={{marginTop:16}} extra={<Tag>Manual only</Tag>}>
          <Form layout="vertical"><Form.Item label="Assigned employee"><Select value={releaseAssignee} onChange={setReleaseAssignee} options={asOptions(employees,definition.assigneeIds).filter(o=>definition.assigneeIds.includes(o.value))}/></Form.Item>
          <Form.Item label="Occurrence (your browser local time)" extra="The exact selected time is converted to UTC. Reusing the same employee and occurrence is idempotent."><Input type="datetime-local" value={releaseDate} onChange={e=>setReleaseDate(e.target.value)}/></Form.Item></Form>
          <Button type="primary" disabled={busy||!releaseDate||!definition.assigneeIds.includes(releaseAssignee)} onClick={release}>Release staging task</Button>
          {releaseResult&&<Alert style={{marginTop:10}} type="success" message={'Task '+releaseResult.id+' · '+releaseResult.status} description={releaseResult.reused?'Existing occurrence reused.':'Created a single staging occurrence.'}/>}
        </Card>}
        <Card title="Employee view preview" size="small" style={{marginTop:16}}><DefinitionPreview preview={preview}/></Card>
        </Spin>
      </Col>
    </Row>}
  </>;
  return embedded?<div><div style={{display:'flex',justifyContent:'flex-end',marginBottom:12}}>{controls}</div>{content}</div>:<Drawer title="Task Template Studio" open={open} onClose={busy?undefined:()=>{if(!dirty||window.confirm('Discard unsaved changes?'))onClose?.();}} width="min(1180px, 100vw)" extra={controls}>{content}</Drawer>;
}
