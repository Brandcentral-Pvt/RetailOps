import React, {useCallback, useEffect, useRef, useState} from 'react';
import '../../../styles/rulesets-v2-editor.css';
import ConditionEditor from './ConditionEditor';
import MetricCatalog from './MetricCatalog';
import RuleOptionPicker from './RuleOptionPicker';
import {GroupedAssignments, TaskAssignmentPreview} from './RuleTaskAssignments';
import RuleSellerSelect from './RuleSellerSelect';
import {buildConfig, dateLimits, initialForm, sourceOptions, addMetricCondition, requiresAllAssigned, requiresAllAlertSellers} from './ruleEditorModel.mjs';
import {revalidateWhenVisible} from './revalidateWhenVisible.mjs';
import {conditionStats} from './ruleExperience.mjs';

const counts = [['evaluated','Checked'],['matched','Matched'],['unmatched','Did not match'],['unknown','Unknown']];
const actionLabel = { REPORT: 'Record matching products', CREATE_TASK: 'Create employee tasks', SEND_ALERT: 'Send in-app alert' };

function evidenceFields(node) {
  return node.children ? node.children.flatMap(evidenceFields) : [node.field,...(node.valueField?[node.valueField]:[])];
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
    {result.evaluationScope==='BUY_BOX_LOSSES' && <p className="rs7-note">Buy Box preview checks recorded competing offers only. Owned or unknown offers are not new recovery tasks. Execution also rechecks previously opened incidents.</p>}
    {result.previewCoverage==='full' && <p className="rs7-note">Complete candidate evaluation. Counts include the full evaluated scope; the product table shows up to {result.sampleLimit} matching records. Preview creates no tasks or alerts.</p>}
    {result.previewMayBePartial && <p className="rs7-note">Preview checks up to {result.previewLimit} candidate records. The displayed counts and seller matches are a sample, not the full portfolio total. Use Full preview for exact candidate counts.</p>}
    {(config.action==='SEND_ALERT'||config.task?.notifyOnMatch) && <p className="rs7-note">Preview never sends an alert. {config.alert?'Delivery depends on the configured minimum matches and cooldown. Team notifications concern newly assigned tasks only.':'A successful matching run sends one in-app notification to its authorized runner.'}</p>}
    {result.alertScope&&<p className="rs7-note">Current alert scope: {result.alertScope.sellerCount} active sellers.</p>}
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

function BuilderHeading({number,title,description}) {
  return <div className="rs16-builder-heading"><span aria-hidden="true">{number}</span><div><h3>{title}</h3><p>{description}</p></div></div>;
}

const BUILDER_STEPS = [['setup','Rule details'],['scope','Data and sellers'],['conditions','Conditions'],['action','Action settings']];

export default function RuleEditor({schema, detail = null, initialAction = 'REPORT', api, onSaved, onCancel, onDenied, onDirtyChange}) {
  const [form,setForm] = useState(() => {
    const initial = initialForm(schema,detail?.draft.config);
    if (!detail && schema.actions.includes(initialAction)) initial.action = initialAction;
    if(initial.action==='CREATE_TASK'&&requiresAllAssigned(schema)||initial.action==='SEND_ALERT'&&requiresAllAlertSellers(schema)){initial.sellerScope='ALL_ASSIGNED';initial.sellerIds=[];}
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
  const sections = useRef({});
  const previewRef = useRef(null);
  const errorRef = useRef(null);
  const source = schema.sources.find(item => item.key === form.source);
  const compatibleSources = schema.sources.filter(item => !item.actions || item.actions.includes(form.action));
  const compatibleActions = schema.actions.filter(action => !source?.actions || source.actions.includes(action));
  const templateSource=source?.taskProfiles?String(source.key):undefined;
  const workflowMatrix=schema.taskAction?.workflowCompatibility?.find(item=>item.source===form.source)?.profiles;
  const baselineFilter=templateSource==='ACCOUNTING_PRICING'?form.baselineVersionId:undefined;
  const portfolioOnly=requiresAllAssigned(schema);
  const getTemplates=api.templates;
  const loadTemplates=useCallback(options=>getTemplates({...options,source:templateSource,baselineVersionId:baselineFilter,...(portfolioOnly&&{scope:'ALL_ASSIGNED'})}),[getTemplates,templateSource,baselineFilter,portfolioOnly]);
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

  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView({block:'start'});
  }, [preview]);
  useEffect(() => {
    if (error && errorRef.current) {
      errorRef.current.focus({preventScroll:true});
      errorRef.current.scrollIntoView({block:'nearest'});
    }
  }, [error]);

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
    const selected=compatibleSources.find(item=>item.key===key);
    if (!selected) {
      setError('Choose an action supported by that data source.'); return;
    }
    const {condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId} = form;
    sourceDrafts.current.set(form.source,{source:form.source,condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId});
    const resetTemplate=key!==form.source&&(schema.taskAction?.workflowCompatibility||selected.taskProfiles&&!source?.taskProfiles);
    change({...sourceDrafts.current.get(key)||sourceOptions(key),...(resetTemplate&&{templateVersionId:''})});
  }
  function chooseMetric(key,field) {
    try {
      const selected=compatibleSources.find(item=>item.key===key);
      if(!selected) throw new Error('Choose an action supported by that data source.');
      const previous=key===form.source?{condition:form.condition}:sourceDrafts.current.get(key)||sourceOptions(key);
      const condition=addMetricCondition(previous.condition,field,schema.operators[selected.fields[field].type][0]);
      if(key!==form.source){
        const {condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId}=form;
        sourceDrafts.current.set(form.source,{source:form.source,condition,days,endDate,maxAgeDays,asOfDate,baselineVersionId});
      }
      change({...previous,condition,...(key!==form.source&&(schema.taskAction?.workflowCompatibility||selected.taskProfiles&&!source?.taskProfiles)&&{templateVersionId:''})});
    }catch(err){setError(err.message);}
  }
  async function checkMatches(coverage='sample') {
    if (saving.current) return;
    scope.current?.abort();
    const controller = new AbortController(); scope.current = controller;
    setError(''); setPreview(null);
    try {
      const config = buildConfig(form,schema);
      setPending('preview');
      const result = await api.preview(config, {signal:controller.signal,coverage});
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
  if (denied || !source || !compatibleActions.includes(form.action)) {
    return <section className="rs7-section"><p role="alert">Access to this rule has changed.</p>
      <button type="button" onClick={onCancel}>Back to rules</button></section>;
  }
  const selectedTemplate = form.templateVersionId ? [form.templateVersionId] : [];
  const selectedBaseline = form.baselineVersionId ? [form.baselineVersionId] : [];
  const stats = conditionStats(form.condition);
  const fixedPortfolio = form.action==='CREATE_TASK'&&requiresAllAssigned(schema)||form.action==='SEND_ALERT'&&requiresAllAlertSellers(schema);
  const allAssigned = fixedPortfolio||form.action==='CREATE_TASK'&&form.sellerScope==='ALL_ASSIGNED';
  let ready = false;
  try { buildConfig(form,schema); ready = true; } catch { /* Validation messages are shown on preview or save. */ }
  const jump = key => {
    const target=sections.current[key];
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'start'});
  };
  return <form className="rs7-editor rs16-editor" aria-label={detail ? 'Edit rule' : 'Create rule'} onSubmit={save} noValidate>
    <section className="rs16-draft-summary" aria-label="Current rule configuration">
      <div className="rs16-draft-head"><strong>{detail ? 'Editing draft v' + detail.draftVersion : 'New draft'}</strong>
        <span className={'rs16-tag rs16-tag-'+(ready?'success':'neutral')}>{ready?'Ready for preview':'Setup in progress'}</span></div>
      <dl>
        <div><dt>Rule action</dt><dd>{actionLabel[form.action] || form.action}</dd></div>
        <div><dt>Source</dt><dd>{source.label}</dd></div>
        <div><dt>Seller scope</dt><dd>{allAssigned?'All assigned accounts':form.sellerIds.length+' selected'}</dd></div>
        <div><dt>Conditions</dt><dd>{stats.selected} of {stats.count} fields chosen</dd></div>
      </dl>
      <p>Saving only creates a draft. Publish and activate before running it.</p>
    </section>
    <nav className="rs16-builder-nav" aria-label="Jump to builder section">
      {BUILDER_STEPS.map(([key,label],index)=><button type="button" key={key} onClick={()=>jump(key)}>
        <span aria-hidden="true">{index+1}</span>{label}
      </button>)}
    </nav>
    <fieldset className="rs7-editor-fields" disabled={pending === 'save' || retry || stale}>
      <section className="rs7-section rs16-builder-section" ref={node=>{sections.current.setup=node;}} tabIndex={-1}>
        <BuilderHeading number="01" title="Rule details" description="Name the rule and choose what RetailOps should do when products match."/>
        <div className="rs7-grid">
          <label>Rule name<input maxLength={120} value={form.name} onChange={e=>change({name:e.target.value})}
            placeholder="e.g. Products with a lost Buy Box"/></label>
          <label><span id="rs7-action-label">Action</span><select aria-labelledby="rs7-action-label" value={form.action} onChange={e=>change({action:e.target.value})}>
            {compatibleActions.map(action => <option key={action} value={action}>{actionLabel[action] || action}</option>)}
          </select></label>
        </div>
      </section>
      <section className="rs7-section rs16-builder-section" ref={node=>{sections.current.scope=node;}} tabIndex={-1}>
        <BuilderHeading number="02" title="Data and sellers" description="Select the authorized source, seller scope and reporting period."/>
        <div className="rs7-grid">
          <label>Data source<select aria-label="Data source" value={form.source} onChange={e=>switchSource(e.target.value)}>
            {compatibleSources.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select></label>
        </div>
        {source.componentSources && <p className="rs7-note"><strong>Combined data:</strong> Conditions use the same catalog product. Catalog and listing analysis use current stored observations; report dates apply only to windowed or snapshot data. {source.actions?.includes('CREATE_TASK')?' Supports reports and compatible approved task workflows.':' Combined rules currently record matches only.'}</p>}
        {!source.componentSources && form.action !== 'REPORT' && schema.sources.some(item => item.componentSources && !item.actions?.includes(form.action)) && <p className="rs7-note">Only data sources compatible with the chosen action are shown.</p>}
        {source.description && <details className="rs7-source-help"><summary>About this data</summary><p>{source.description}</p></details>}
        {form.action === 'CREATE_TASK' && !fixedPortfolio && <label>Seller scope<select value={form.sellerScope}
          onChange={event=>change({sellerScope:event.target.value})}>
          <option value="ALL_ASSIGNED">All assigned sellers</option><option value="SELECTED">Selected sellers</option>
        </select></label>}
        {allAssigned
          ? <><div className="rs16-action-summary"><strong>All assigned sellers</strong><span>Automatically resolved at each run</span></div><p>Every active supported seller account is considered. {form.action==='CREATE_TASK'?'Tasks route to its current eligible owner and supervisor; sellers with missing routing are reported separately.':'Alert-only evaluation does not require a task owner and never creates tasks.'}</p>{fixedPortfolio&&detail?.draft.config.action===form.action&&!detail.draft.config.sellerScope&&<p className="rs7-note">Saving this draft converts the old selected scope to all assigned sellers. The existing published rule and trigger are unchanged until you publish and approve the new version.</p>}</>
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
          onChange={ids=>change({baselineVersionId:ids[0] || '',...(workflowMatrix&&{templateVersionId:''})})} onDenied={optionAccessError}/>}
      </section>
      <section className="rs7-section rs16-builder-section rs19-condition-step rs19-criteria" ref={node=>{sections.current.conditions=node;}} tabIndex={-1}>
        <BuilderHeading number="IF" title="Conditions" description="Choose metrics and compare values. Combine conditions with AND/OR groups."/>
        <MetricCatalog sources={compatibleSources} currentSource={form.source} onChoose={chooseMetric}/>
        <ConditionEditor condition={form.condition} fields={source.fields} operators={schema.operators} onChange={condition=>change({condition})}/>
      </section>
      <section className="rs7-section rs16-builder-section rs19-condition-step" ref={node=>{sections.current.action=node;}} tabIndex={-1}>
        <BuilderHeading number="THEN" title="When products match" description="Choose what RetailOps does when the criteria match."/>
        <div className="rs16-action-summary"><strong>{actionLabel[form.action]}</strong><span>Runs against the published rule version</span></div>
        {form.action === 'REPORT' && <p>Matching products are recorded in run history. No employee tasks or notifications are created.</p>}
        {form.action === 'CREATE_TASK' && <>
          <RuleOptionPicker key={JSON.stringify([templateSource,baselineFilter,portfolioOnly])} label="Task template" choose="Choose task template" noun="template" collection="templates"
            load={loadTemplates} selected={selectedTemplate} onChange={ids=>change({templateVersionId:ids[0] || ''})} onDenied={optionAccessError}/>
          {workflowMatrix?<details className="rs7-source-help">
            <summary>Workflow compatibility ({workflowMatrix.filter(item=>item.eligible).length} compatible profiles)</summary>
            <p>Only compatible, enabled and published seller-scoped templates appear in the picker. A compatible profile is not a live readiness certificate.</p>
            <div className="rs7-table-wrap" tabIndex={0} role="region" aria-label="Workflow compatibility">
              <table className="rs7-table"><thead><tr><th scope="col">Workflow</th><th scope="col">Product rule compatibility</th></tr></thead>
                <tbody>{workflowMatrix.map(item=><tr key={item.profileKey}><th scope="row">{item.label}</th><td>{item.eligible?'Compatible':item.reason}</td></tr>)}</tbody>
              </table>
            </div>
            {source.taskProfiles?.includes('OOS_REPLENISHMENT')&&<p>OOS recovery needs existing eligible open incidents for the matched products.</p>}
            {source.taskProfiles?.includes('ASP_RECONCILIATION')&&<p>ASP must use the same approved template version as the pricing baseline.</p>}
            {source.taskProfiles?.includes('LISTING_MANUAL')&&<p>Listing tasks pin matched products and require documented rows for each item. Assignments contain up to 10 products for one seller.</p>}
          </details>:source.componentSources&&source.taskProfiles&&<p>Choose a published seller-scoped template supported by this source.</p>}
          {portfolioOnly&&<p>Only published seller-owner templates with supervisor review are eligible. Fixed-employee templates cannot cover every seller.</p>}
          <p>Preview matches to see who can work on and review tasks for each seller.</p>
          {schema.alertAction && <label className="rs15-alert-option"><input type="checkbox" checked={form.notifyOnMatch}
            onChange={event=>change({notifyOnMatch:event.target.checked})}/> Also send an in-app alert to the run owner</label>}
        </>}
        {form.action==='SEND_ALERT' && !schema.alertAction?.policy && <p>Send one in-app notification per successful matching run to the authorized manual runner or schedule approver. No alert is sent when there are no matches.</p>}
        {schema.alertAction?.policy&&(form.action==='SEND_ALERT'||form.action==='CREATE_TASK'&&form.notifyOnMatch)&&<div className="rs7-section">
          <h4>Alert settings</h4><div className="rs7-grid">
            <label>Alert severity<select value={form.alertSeverity} onChange={e=>change({alertSeverity:e.target.value})}>
              {schema.alertAction.policy.severities.map(level=><option key={level} value={level}>{level==='INFO'?'Information':level==='WARNING'?'Warning':'Critical'}</option>)}
            </select></label>
            <label>Minimum matching products<input type="number" min="1" max="50000" step="1" value={form.alertMinimumMatches} onChange={e=>change({alertMinimumMatches:e.target.value})}/></label>
            <label>Notification cooldown (minutes)<input type="number" min="0" max="10080" step="1" value={form.alertCooldownMinutes} onChange={e=>change({alertCooldownMinutes:e.target.value})}/><small>0 allows one manager alert per matching run. Otherwise, repeated manager alerts are suppressed during this period.</small></label>
          </div>
          {form.action==='CREATE_TASK'&&<label className="rs15-alert-option"><input type="checkbox" checked={form.notifyTaskTeam} onChange={e=>change({notifyTaskTeam:e.target.checked})}/> Notify assigned employees and supervisors about newly created tasks</label>}
          <p className="rs7-note">The manager alert goes to the authorized runner or schedule approver. Team assignment notifications are grouped per person and role and are independent of the manager threshold and cooldown. No alert is sent before a successful commit.</p>
        </div>}
      </section>
    </fieldset>
    {error && <p ref={errorRef} tabIndex={-1} role="alert" className="rs7-error">{error}</p>}
    {preview && <div ref={previewRef} className="rs16-preview-anchor"><RulePreviewResults {...preview} source={source}/></div>}
    <div className="rs16-builder-footer">
      <div className="rs16-footer-copy"><strong>{preview?'Preview completed':ready?'Ready for preview':'Complete rule setup'}</strong>
        <span>{preview?'Review matches before saving.':'Preview is read-only; saving does not activate the rule.'}</span></div>
      <div className="rs7-actions rs7-editor-footer">
        <button type="button" onClick={onCancel} disabled={pending==='save'}>{stale ? 'Back to reload rule' : 'Cancel'}</button>
        <button type="button" onClick={()=>checkMatches('sample')} disabled={Boolean(pending) || retry || stale}>{pending === 'preview' ? 'Checking matches…' : 'Preview matches'}</button>
        <button type="button" onClick={()=>checkMatches('full')} disabled={Boolean(pending) || retry || stale}>Full preview</button>
        <button type="submit" className="rs7-primary" disabled={pending==='save' || stale}>{pending === 'save' ? 'Saving…' : retry ? 'Retry same save' : 'Save draft'}</button>
      </div>
    </div>
    <span className="rs7-sr-only" role="status">{preview ? 'Preview complete. ' + preview.result.matched + ' products matched.' : pending === 'preview' ? 'Checking matches.' : ''}</span>
  </form>;
}
