import React, {useEffect, useRef, useState} from 'react';
import '../../../styles/rulesets-v2-editor.css';
import ConditionEditor from './ConditionEditor';
import MetricCatalog from './MetricCatalog';
import RuleOptionPicker from './RuleOptionPicker';
import {GroupedAssignments, TaskAssignmentPreview} from './RuleTaskAssignments';
import RuleSellerSelect from './RuleSellerSelect';
import {buildConfig, dateLimits, initialForm, sourceOptions, addMetricCondition} from './ruleEditorModel.mjs';
import {revalidateWhenVisible} from './revalidateWhenVisible.mjs';

const counts = [['evaluated','Checked'],['matched','Matched'],['unmatched','Did not match'],['unknown','Unknown']];
const actionLabel = { REPORT: 'Record matching products', CREATE_TASK: 'Create employee tasks', SEND_ALERT: 'Send in-app alert' };

function evidenceFields(node) {
  return node.children ? node.children.flatMap(evidenceFields) : [node.field];
}

export function RulePreviewResults({result,config,source}) {
  const fields = [...new Set(evidenceFields(config.condition))].filter(key => key in source.fields);
  const caption = result.endDate ? 'Report dates ' + result.startDate + ' to ' + result.endDate :
    result.asOfDate ? 'Snapshot date ' + result.asOfDate : 'Current stored data';
  const grouped = config.action === 'CREATE_TASK' && config.sellerScope === 'ALL_ASSIGNED';
  const products = rows => <div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Matching products">
    <table className="rs7-table"><caption className="rs7-sr-only">Matching products</caption><thead><tr>
      <th scope="col">ASIN</th><th scope="col">SKU</th><th scope="col">Seller</th><th scope="col">Condition values</th>
    </tr></thead><tbody>{rows.map(row => <tr key={row.catalogId}>
      <td>{row.asin || 'Unavailable'}</td><td>{row.sku || 'Unavailable'}</td><td>{row.sellerName || 'Unavailable'}</td>
      <td>{fields.map(key => <div key={key}>{source.fields[key].label} · {row[key] == null || row[key] === '' ? 'Unavailable' : String(row[key])}</div>)}</td>
    </tr>)}</tbody></table>
  </div>;
  return <section className="rs7-section rs7-preview" aria-label="Preview results">
    <h3>Preview results</h3><p>{caption}</p>
    {result.previewMayBePartial && <p className="rs7-note">Preview checks the first {result.previewLimit} eligible catalog records. A full run can find additional matches.</p>}
    {(config.action==='SEND_ALERT'||config.task?.notifyOnMatch) && <p className="rs7-note">Preview never sends an alert. A successful matching run sends one in-app notification to its authorized runner.</p>}
    <dl className="rs7-counts">{counts.map(([key,name]) => <div key={key}><dt>{name}</dt><dd>{result[key]}</dd></div>)}</dl>
    {grouped ? <GroupedAssignments routing={result.taskRouting} sample={result.sample} renderProducts={products}/> : <>
      {result.sample.length > 0 ? <><p>Showing {result.sample.length} of {result.matched} matching products.</p>{products(result.sample)}</>
        : <p>{result.evaluated ? 'No products matched the conditions.' : 'No eligible products were found for these sellers.'}</p>}
      {config.action === 'CREATE_TASK' && <TaskAssignmentPreview routing={result.taskRouting}/>}
    </>}
  </section>;
}

const requestId = () => globalThis.crypto.randomUUID?.() ?? Array.from(
  globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');

export default function RuleEditor({schema, detail = null, taskAction = false, api, onSaved, onCancel, onDenied, onDirtyChange}) {
  const [form,setForm] = useState(() => {
    const initial = initialForm(schema,detail?.draft.config);
    if (taskAction && !detail && schema.actions.includes('CREATE_TASK')) initial.action = 'CREATE_TASK';
    return initial;
  });
  const [preview,setPreview] = useState(null);
  const [error,setError] = useState('');
  const [pending,setPending] = useState('');
  const [retry,setRetry] = useState(false);
  const [stale,setStale] = useState(false);
  const [denied,setDenied] = useState(false);
  const scope = useRef(null);
  const write = useRef(null);
  const saving = useRef(false);
  const mounted = useRef(false);
  const sourceDrafts = useRef(new Map());
  const source = schema.sources.find(item => item.key === form.source);
  const dates = dateLimits();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; scope.current?.abort(); }; }, []);
  useEffect(() => {
    if (form.action !== 'CREATE_TASK') return;
    return revalidateWhenVisible(() => {
      scope.current?.abort();
      setPreview(null);
      setPending(current => current === 'preview' ? '' : current);
    });
  }, [form.action]);

  function accessError(err) {
    if (![401,403].includes(err.status)) return false;
    scope.current?.abort(); write.current = null; setPreview(null); setDenied(true); onDenied?.(err); return true;
  }
  function optionAccessError(err) {
    if (err.status === 401) return accessError(err);
    scope.current?.abort(); setPending(''); setPreview(null);
  }
  function change(changes) {
    if (saving.current || retry || stale) return;
    scope.current?.abort(); scope.current = null;
    setPending(''); setPreview(null); setError(''); write.current = null;
    onDirtyChange?.(true);
    setForm(current => ({ ...current,...changes }));
  }
  function switchSource(key) {
    const {condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId} = form;
    sourceDrafts.current.set(form.source,{source:form.source,condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId});
    change(sourceDrafts.current.get(key) || sourceOptions(key));
  }
  function chooseMetric(key,field) {
    try {
      const selected=schema.sources.find(item=>item.key===key);
      const previous=key===form.source?{condition:form.condition}:sourceDrafts.current.get(key)||sourceOptions(key);
      const condition=addMetricCondition(previous.condition,field,schema.operators[selected.fields[field].type][0]);
      if(key!==form.source){
        const {condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId}=form;
        sourceDrafts.current.set(form.source,{source:form.source,condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId});
      }
      change({...previous,condition});
    }catch(err){setError(err.message);}
  }
  async function checkMatches() {
    if (saving.current) return;
    scope.current?.abort();
    const controller = new AbortController(); scope.current = controller;
    setError(''); setPreview(null);
    try {
      const config = buildConfig(form,schema);
      setPending('preview');
      const result = await api.preview(config, {signal:controller.signal});
      if (!controller.signal.aborted) setPreview({result,config});
    } catch (err) {
      if (!controller.signal.aborted && !accessError(err)) setError(err.message || 'Could not preview this rule.');
    } finally {
      if (!controller.signal.aborted) setPending('');
    }
  }
  async function save(event) {
    event.preventDefault();
    if (saving.current || stale) return;
    scope.current?.abort(); scope.current = null; setError('');
    try {
      if (!write.current) {
        const config = buildConfig(form,schema);
        write.current = { requestId:requestId(), expectedRevision:detail?.revision ?? 0, config };
      }
    } catch (err) { setPending(''); setError(err.message); return; }
    saving.current = true; setPending('save');
    let result;
    try {
      result = detail ? await api.save(detail.id,write.current) : await api.create(write.current);
    } catch (err) {
      if (!mounted.current || accessError(err)) return;
      if (!err.status || err.status >= 500) {
        setRetry(true); setError('The save could not be confirmed. Retry the same save to check the result.');
      } else {
        write.current = null; setRetry(false);
        if (err.status === 409 && /changed|reload|revision|request identity already used/i.test(err.message)) {
          setStale(true);
          setPreview(null);
        }
        setError(err.message || 'Could not save this draft.');
      }
      return;
    } finally {
      saving.current = false;
      if (mounted.current) setPending('');
    }
    if (mounted.current) { write.current = null; setRetry(false); onDirtyChange?.(false); onSaved(result); }
  }
  if (denied || !source || !schema.actions.includes(form.action)) {
    return <section className="rs7-section"><p role="alert">Access to this rule has changed.</p>
      <button type="button" onClick={onCancel}>Back to rules</button></section>;
  }
  const selectedTemplate = form.templateVersionId ? [form.templateVersionId] : [];
  const selectedBaseline = form.baselineVersionId ? [form.baselineVersionId] : [];
  return <form className="rs7-editor" aria-label={detail ? 'Edit rule' : 'Create rule'} onSubmit={save} noValidate>
    <fieldset className="rs7-editor-fields" disabled={pending === 'save' || retry || stale}>
      <section className="rs7-section">
        <h3>Rule details</h3>
        <div className="rs7-grid">
          <label>Rule name<input maxLength={120} value={form.name} onChange={e=>change({name:e.target.value})}
            placeholder="e.g. Products with a lost Buy Box"/></label>
          <label>Data source<select value={form.source} onChange={e=>switchSource(e.target.value)}>
            {schema.sources.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select></label>
        </div>
        {source.description && <details className="rs7-source-help"><summary>About this data</summary><p>{source.description}</p></details>}
        {form.action === 'CREATE_TASK' && <label>Seller scope<select value={form.sellerScope}
          onChange={event=>change({sellerScope:event.target.value})}>
          <option value="ALL_ASSIGNED">All assigned sellers</option><option value="SELECTED">Selected sellers</option>
        </select></label>}
        {form.action === 'CREATE_TASK' && form.sellerScope === 'ALL_ASSIGNED'
          ? <p>Each run uses current seller ownership. All brands on an assigned seller account belong to its employee.</p>
          : <RuleSellerSelect api={api} ids={form.sellerIds} disabled={pending === 'save' || retry || stale}
            maxCount={schema.limits?.sellers ?? 100} onChange={ids=>change({sellerIds:ids})} onDenied={accessError}/>}
        {source.temporal === 'window' && <div className="rs7-grid">
          <label>Reporting window (days)<input type="number" min="1" max="90" value={form.days} onChange={e=>change({days:e.target.value})}/></label>
          <label>End date (optional)<input type="date" max={dates.yesterday} value={form.endDate} onChange={e=>change({endDate:e.target.value})}/>
            <small>Leave blank to use yesterday in India on each run.</small></label>
        </div>}
        {source.temporal === 'snapshot' && <div className="rs7-grid">
          <label>Maximum report age (days)<input type="number" min="0" max="365" value={form.maxAgeDays} onChange={e=>change({maxAgeDays:e.target.value})}/></label>
          <label>Snapshot date (optional)<input type="date" max={dates.today} value={form.asOfDate} onChange={e=>change({asOfDate:e.target.value})}/>
            <small>Leave blank to use the day the rule runs in India.</small></label>
        </div>}
        {source.key === 'ACCOUNTING_PRICING' && <RuleOptionPicker label="Pricing baseline" choose="Choose pricing baseline"
          noun="baseline" collection="baselines" load={api.baselines} selected={selectedBaseline}
          onChange={ids=>change({baselineVersionId:ids[0] || ''})} onDenied={optionAccessError}/>}
      </section>
      <section className="rs7-section">
        <h3>Conditions</h3>
        <MetricCatalog sources={schema.sources} currentSource={form.source} onChoose={chooseMetric}/>
        <ConditionEditor condition={form.condition} fields={source.fields} operators={schema.operators} onChange={condition=>change({condition})}/>
      </section>
      <section className="rs7-section">
        <h3>When products match</h3>
        <label><span id="rs7-action-label">Action</span><select aria-labelledby="rs7-action-label" value={form.action} onChange={e=>change({action:e.target.value})}>
          {schema.actions.map(action => <option key={action} value={action}>{actionLabel[action] || action}</option>)}
        </select></label>
        {form.action === 'CREATE_TASK' && <>
          <RuleOptionPicker label="Task template" choose="Choose task template" noun="template" collection="templates"
            load={api.templates} selected={selectedTemplate} onChange={ids=>change({templateVersionId:ids[0] || ''})} onDenied={optionAccessError}/>
          <p>Preview matches to see who can work on and review tasks for each seller.</p>
          {schema.alertAction && <label className="rs15-alert-option"><input type="checkbox" checked={form.notifyOnMatch}
            onChange={event=>change({notifyOnMatch:event.target.checked})}/> Also send an in-app alert to the run owner</label>}
        </>}
        {form.action==='SEND_ALERT' && <p>Send one in-app notification per successful matching run to the authorized manual runner or schedule approver. No alert is sent when there are no matches.</p>}
      </section>
    </fieldset>
    {error && <p role="alert" className="rs7-error">{error}</p>}
    {preview && <RulePreviewResults {...preview} source={source}/>}
    <div className="rs7-actions rs7-editor-footer">
      <button type="button" onClick={onCancel} disabled={pending==='save'}>{stale ? 'Back to reload rule' : 'Cancel'}</button>
      <button type="button" onClick={checkMatches} disabled={Boolean(pending) || retry || stale}>{pending === 'preview' ? 'Checking matches…' : 'Preview matches'}</button>
      <button type="submit" className="rs7-primary" disabled={pending==='save' || stale}>{pending === 'save' ? 'Saving…' : retry ? 'Retry same save' : 'Save draft'}</button>
    </div>
    <span className="rs7-sr-only" role="status">{preview ? 'Preview complete. ' + preview.result.matched + ' products matched.' : pending === 'preview' ? 'Checking matches.' : ''}</span>
  </form>;
}
