import React from 'react';
import {conditionRow, operatorNames, presenceOperator, sizeOf, metricTargets} from './ruleEditorModel.mjs';

const enumLabels = {
  WON: 'Won', LOST: 'Lost', UNKNOWN: 'Unknown', MATCHED: 'Matched',
  QUANTITY_DIFF: 'Quantity differs', BRAND_ONLY: 'Brand Central only', VC_ONLY: 'Vendor Central only',
  IDENTITY_CONFLICT: 'Product identity conflict', INCLUSIVE: 'Tax inclusive', EXCLUSIVE: 'Tax exclusive',
  EACH: 'Each', PACK: 'Pack',
};

function Comparison({row, fields, operators, onChange}) {
  const field = fields[row.field];
  const choices = field ? operators[field.type] : [];
  const targets = metricTargets(fields,row.field,row.operator);
  const compareMetric = row.valueMode==='FIELD';
  function chooseField(name) {
    const first = name ? operators[fields[name].type][0] : '';
    onChange({ ...row, field: name, operator: first, value: '', value2: '', valueMode:'VALUE', valueField:'' });
  }
  function chooseOperator(operator) {
    const keepMetric=compareMetric&&metricTargets(fields,row.field,operator).includes(row.valueField);
    onChange({...row,operator,value2:'',valueMode:keepMetric?'FIELD':'VALUE',valueField:keepMetric?row.valueField:''});
  }
  return <div className="rs7-condition-fields">
    <label>Condition field<select aria-label="Condition field" value={row.field} onChange={e => chooseField(e.target.value)}>
      <option value="">Choose a field</option>
      {Object.entries(fields).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
    </select></label>
    <label>Comparison<select aria-label="Comparison" value={row.operator} disabled={!field} onChange={e => chooseOperator(e.target.value)}>
      {!field && <option value="">Choose a field first</option>}
      {choices.map(key => <option key={key} value={key}>{operatorNames[key] || key}</option>)}
    </select></label>
    {field && !presenceOperator(row.operator) && <>
      {targets.length>0&&<label>Compare with<select aria-label="Compare with" value={compareMetric?'FIELD':'VALUE'}
        onChange={e=>onChange({...row,valueMode:e.target.value,value:'',value2:'',valueField:''})}>
        <option value="VALUE">Fixed value</option><option value="FIELD">Another metric</option>
      </select></label>}
      {compareMetric?<label>Comparison metric<select aria-label="Comparison metric" value={row.valueField}
        onChange={e=>onChange({...row,valueField:e.target.value})}>
        <option value="">Choose a metric</option>{targets.map(key=><option key={key} value={key}>{fields[key].label}</option>)}
      </select></label>:<label>{row.operator === 'between' ? 'Lower limit' : 'Condition value'}
        {field.type === 'enum' ? <select value={row.value} onChange={e => onChange({ ...row, value: e.target.value })}>
            <option value="">Choose a value</option>
            {field.values.map(value => <option key={value} value={value}>{enumLabels[value] || value}</option>)}
          </select> :
          <input type={field.type === 'number' ? 'number' : 'text'} step={field.type === 'number' ? 'any' : undefined}
            maxLength={field.type === 'text' ? 200 : undefined} value={row.value}
            onChange={e => onChange({ ...row, value: e.target.value })}/>}
      </label>}
      {!compareMetric&&row.operator === 'between' && <label>Upper limit<input type="number" step="any" value={row.value2}
        onChange={e => onChange({ ...row, value2: e.target.value })}/></label>}
    </>}
  </div>;
}

function Group({node, depth, path, count, fields, operators, onChange, onRemove}) {
  const group = Boolean(node.children);
  const children = group ? node.children : [node];
  function replace(child, value) {
    if (!group) { onChange(value); return; }
    onChange({ ...node, children: children.map(item => item.rowKey === child.rowKey ? value : item) });
  }
  function add(newGroup) {
    const child = conditionRow(newGroup ? { mode: 'ALL', children: [{}] } : {});
    if (!group) { onChange({ ...conditionRow({mode:'ALL',children:[]}), children: [node,child] }); return; }
    onChange({ ...node, children: [...children, child] });
  }
  return <fieldset className="rs7-group">
    <legend>{depth === 0 ? 'Match products when' : 'Condition group ' + path}</legend>
    {group && <div className="rs7-group-heading">
      <label>Match conditions<select value={node.mode} onChange={e => onChange({ ...node, mode:e.target.value })}>
        <option value="ALL">All conditions match</option><option value="ANY">Any condition matches</option>
      </select></label>
      {onRemove && <button type="button" className="rs7-text-button" onClick={onRemove}>Remove group</button>}
    </div>}
    {children.map((child, index) => {
      const position = path ? path + '.' + (index + 1) : String(index + 1);
      const remove = () => onChange({ ...node, children: children.filter(item => item.rowKey !== child.rowKey) });
      if (child.children) return <Group key={child.rowKey} node={child} depth={depth+1} path={position} count={count} fields={fields}
        operators={operators} onChange={value => replace(child,value)} onRemove={children.length > 1 ? remove : undefined}/>;
      return <div className="rs7-condition" key={child.rowKey} role="group" aria-label={'Condition ' + position}>
        <Comparison row={child} fields={fields} operators={operators} onChange={value => replace(child,value)}/>
        {children.length > 1 && <button type="button" className="rs7-text-button" aria-label={'Remove condition ' + position} onClick={remove}>Remove</button>}
      </div>;
    })}
    <div className="rs7-actions">
      <button type="button" onClick={() => add(false)} disabled={depth >= 5 || children.length >= 20 || count + (group ? 1 : 2) > 100}>Add condition</button>
      <button type="button" onClick={() => add(true)} disabled={depth >= 4 || children.length >= 20 || count + (group ? 2 : 3) > 100}>Add group</button>
    </div>
  </fieldset>;
}

export default function ConditionEditor({condition, fields, operators, onChange}) {
  return <Group node={condition} depth={0} path="" count={sizeOf(condition)}
    fields={fields} operators={operators} onChange={onChange}/>;
}
