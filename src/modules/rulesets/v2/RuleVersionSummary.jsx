import React from 'react';
import { useRuleOptionLabels } from './useRuleDetailRead';
import { conditionLabel, named, sourceFor } from './ruleDetailModel.mjs';

export function Conditions({ node, fields }) {
  if (!Array.isArray(node.children)) return <span>{conditionLabel(node, fields)}</span>;
  return <div className="rs7-condition">
    <strong>{node.mode === 'ALL' ? 'All of these conditions' : 'Any of these conditions'}</strong>
    <ul>{node.children.map((child, index) => <li key={index}><Conditions node={child} fields={fields}/></li>)}</ul>
  </div>;
}

export default function RuleVersionSummary({ version, schema, sellerNames, templateNames, api, onDenied }) {
  const config = version.config;
  const source = sourceFor(schema, config.source);
  const sellerIds = config.sellerIds ?? [];
  const sellers = useRuleOptionLabels(api, 'sellers', sellerIds, onDenied);
  const templates = useRuleOptionLabels(api, 'templates', config.task ? [config.task.templateVersionId] : [], onDenied);
  const baselines = useRuleOptionLabels(api, 'baselines', config.baselineVersionId ? [config.baselineVersionId] : [], onDenied);
  const failed = [sellers, templates, baselines].filter(result => result.error);
  return <div className="rs7-version">
    <dl className="rs7-facts">
      <dt>Data source</dt><dd>{source?.label || config.source}</dd>
      <dt>Sellers</dt><dd>{config.sellerScope === 'ALL_ASSIGNED' ? 'All assigned sellers' : sellerIds.map(id => named(sellers.data, id, named(sellerNames, id))).join(', ')}</dd>
      <dt>Action</dt><dd>{config.action === 'CREATE_TASK' ? 'Create tasks for matching products' : config.action === 'SEND_ALERT' ? 'Send in-app alert' : 'Record matching products'}</dd>
      {(config.action==='SEND_ALERT'||config.task?.notifyOnMatch) && <><dt>Alert recipient</dt><dd>Authorized run owner{config.alert?.notifyTaskTeam?' and newly assigned employees/supervisors':''}{!config.alert?' (one alert per matching run)':''}</dd></>}
      {config.alert&&<><dt>Alert severity</dt><dd>{config.alert.severity}</dd><dt>Minimum matching products</dt><dd>{config.alert.minimumMatches}</dd><dt>Manager cooldown</dt><dd>{config.alert.cooldownMinutes?config.alert.cooldownMinutes+' minutes':'Every matching run'}</dd></>}
      {config.task && <><dt>Task template version</dt><dd>{named(templates.data, config.task.templateVersionId, named(templateNames, config.task.templateVersionId))}</dd></>}
      {config.window && <><dt>Report period</dt><dd>{config.window.days} days ending {config.window.endDate || 'yesterday in India'}</dd></>}
      {config.snapshot && <><dt>Snapshot</dt><dd>Up to {config.snapshot.maxAgeDays} days old as of {config.snapshot.asOfDate || 'the run date in India'}</dd></>}
      {config.baselineVersionId && <><dt>Pricing baseline version</dt><dd>{named(baselines.data, config.baselineVersionId)}</dd></>}
    </dl>
    {failed.length > 0 && <p className="rs7-note">Some names could not be loaded.{' '}
      <button type="button" onClick={() => failed.forEach(result => result.reload())}>Retry names</button></p>}
    <h4>Match conditions</h4>
    <Conditions node={config.condition} fields={source?.fields}/>
  </div>;
}
