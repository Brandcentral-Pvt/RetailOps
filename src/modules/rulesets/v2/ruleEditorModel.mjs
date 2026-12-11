export const operatorNames = {
  eq: 'is equal to', ne: 'is different from', gt: 'is greater than', gte: 'is at least',
  lt: 'is less than', lte: 'is at most', between: 'is between', contains: 'contains',
  startsWith: 'starts with', missing: 'is missing', present: 'has a value',
};

export const presenceOperator = operator => operator === 'missing' || operator === 'present';
const metricOperators = new Set(['eq','ne','gt','gte','lt','lte']);
export function metricTargets(fields, field, operator) {
  if (!Object.hasOwn(fields,field) || fields[field].type!=='number' || !metricOperators.has(operator)) return [];
  const choices=fields[field].compareWith;
  return Array.isArray(choices)?choices.filter(key=>key!==field&&Object.hasOwn(fields,key)&&fields[key].type==='number'):[];
}
const DAY = 86400000;
const FIRST_DAY = Date.parse('0001-01-01T00:00:00Z');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,50}$/.test(value) && !/^all$/i.test(value);
const indiaDay = (time, offset = 0) => new Date(time + 330 * 60000 + DAY * offset).toISOString().slice(0, 10);
export const dateLimits = (now = Date.now()) => ({ today: indiaDay(now), yesterday: indiaDay(now, -1) });

let nextKey = 0;
export function conditionRow(raw = {}) {
  const rowKey = ++nextKey;
  if (raw.children) return { rowKey, mode: raw.mode, children: raw.children.map(conditionRow) };
  return { rowKey, field: raw.field || '', operator: raw.operator || '', value: raw.value ?? '', value2: raw.value2 ?? '',
    valueMode: raw.valueMode==='FIELD'||typeof raw.valueField==='string'&&raw.valueField?'FIELD':'VALUE', valueField:raw.valueField||'' };
}

export function sourceOptions(source) {
  return { source, condition: conditionRow({ mode: 'ALL', children: [{}] }),
    days: '7', endDate: '', maxAgeDays: '7', asOfDate: '', baselineVersionId: '' };
}

export const requiresAllAssigned = schema => schema.taskAction?.sellerScopes?.length===1&&schema.taskAction.sellerScopes[0]==='ALL_ASSIGNED';
export const requiresAllAlertSellers = schema=>schema.alertAction?.sellerScopes?.length===1&&schema.alertAction.sellerScopes[0]==='ALL_ASSIGNED';
export function initialForm(schema, config) {
  return {
    ...sourceOptions(config?.source ?? schema.sources[0]?.key ?? ''),
    name: config?.name ?? '', sellerIds: [...(config?.sellerIds ?? [])],
    sellerScope: config ? (config.sellerScope ?? 'SELECTED') : 'ALL_ASSIGNED',
    action: config?.action || 'REPORT', templateVersionId: config?.task?.templateVersionId ?? '',
    notifyOnMatch: config?.task?.notifyOnMatch === true,
    alertSeverity: config?.alert?.severity??'WARNING', alertMinimumMatches: config?.alert?.minimumMatches??1,
    alertCooldownMinutes: config?.alert?.cooldownMinutes??60, notifyTaskTeam:config?.alert?.notifyTaskTeam===true,
    ...(config?.condition ? { condition: conditionRow(config.condition) } : {}),
    ...(config?.window ? { days: config.window.days, endDate: config.window.endDate ?? '' } : {}),
    ...(config?.snapshot ? { maxAgeDays: config.snapshot.maxAgeDays, asOfDate: config.snapshot.asOfDate ?? '' } : {}),
    baselineVersionId: config?.baselineVersionId ?? '',
  };
}

export function sizeOf(node) {
  return 1 + (node.children?.reduce((count, child) => count + sizeOf(child), 0) ?? 0);
}

function numberInput(value, name) {
  if (String(value ?? '').trim() === '' || !Number.isFinite(Number(value)) || Math.abs(Number(value)) > 1e12) {
    throw new Error('Enter a valid number for ' + name + '.');
  }
  return Number(value);
}
function dayCount(value, low, high, name) {
  const days = numberInput(value, name);
  if (!Number.isInteger(days) || days < low || days > high) throw new Error('Choose ' + low + ' to ' + high + ' whole days for ' + name + '.');
  return days;
}
function dateValue(value, lastDate, message) {
  const time = Date.parse(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(time) || value < '0001-01-01' ||
    new Date(time).toISOString().slice(0, 10) !== value || value > lastDate) throw new Error(message);
  return value;
}

export function buildConfig(form, schema, now = Date.now()) {
  const source = schema.sources.find(s => s.key === form.source);
  if (!source) throw new Error('Choose an available data source.');
  const name = form.name.trim();
  if (!name || name.length > 120 || /[\u0000-\u001f]/.test(name)) throw new Error('Enter a rule name of 1 to 120 characters.');
  const limit = schema.limits?.sellers ?? 100;
  const allAssigned = (form.action === 'CREATE_TASK' && (requiresAllAssigned(schema)||form.sellerScope === 'ALL_ASSIGNED')) ||
    (form.action==='SEND_ALERT'&&requiresAllAlertSellers(schema));
  if (!allAssigned && (!form.sellerIds.length || form.sellerIds.length > limit || new Set(form.sellerIds).size !== form.sellerIds.length)) {
    throw new Error('Select between 1 and ' + limit + ' sellers.');
  }
  if (!allAssigned && !form.sellerIds.every(validId)) throw new Error('Select explicit sellers from the available choices.');
  if (sizeOf(form.condition) > 100) throw new Error('Use up to 100 conditions and groups in total.');
  function encode(node, depth) {
    if (depth > 5) throw new Error('A group can be nested up to five levels deep.');
    if (node.children) {
      if (!['ALL','ANY'].includes(node.mode) || !node.children.length || node.children.length > 20) {
        throw new Error('Each group needs between 1 and 20 conditions or groups.');
      }
      return { mode: node.mode, children: node.children.map(child => encode(child, depth + 1)) };
    }
    const field = Object.hasOwn(source.fields, node.field) && source.fields[node.field];
    if (!field || !schema.operators[field.type]?.includes(node.operator)) throw new Error('Choose a field and a comparison for each condition.');
    const out = { field: node.field, operator: node.operator };
    if (node.valueMode === 'FIELD') {
      if (!metricTargets(source.fields,node.field,node.operator).includes(node.valueField)) throw new Error('Choose a compatible comparison metric.');
      return {...out,valueField:node.valueField};
    }
    if (presenceOperator(node.operator)) return out;
    if (field.type === 'number') {
      out.value = numberInput(node.value, field.label);
      if (node.operator === 'between') {
        out.value2 = numberInput(node.value2, field.label);
        if (out.value > out.value2) throw new Error('The upper limit for ' + field.label + ' must be at least the lower limit.');
      }
    } else if (field.type === 'enum') {
      if (!field.values.includes(node.value)) throw new Error('Choose a value for ' + field.label + '.');
      out.value = node.value;
    } else {
      out.value = String(node.value ?? '').trim();
      if (!out.value || out.value.length > 200 || /[\u0000-\u001f]/.test(out.value)) throw new Error('Enter a value of 1 to 200 characters for ' + field.label + '.');
    }
    return out;
  }
  if (!schema.actions.includes(form.action)) throw new Error('Choose an available action.');
  if (source.actions && !source.actions.includes(form.action)) throw new Error('Choose an action supported by the selected source.');
  const config = { name, source: source.key, ...(allAssigned ? { sellerScope:'ALL_ASSIGNED' } : { sellerIds: [...form.sellerIds].sort() }),
    condition: encode(form.condition, 0), action: form.action };
  const { today, yesterday } = dateLimits(now);
  if (source.temporal === 'window') {
    config.window = { days: dayCount(form.days, 1, 90, 'the reporting window') };
    if (form.endDate) {
      config.window.endDate = dateValue(form.endDate, yesterday, 'The reporting window must end on a completed day in India.');
      if (Date.parse(form.endDate + 'T00:00:00Z') - (2 * config.window.days - 1) * DAY < FIRST_DAY) {
        throw new Error('Choose an end date with room for the preceding comparison period.');
      }
    }
  }
  if (source.temporal === 'snapshot') {
    config.snapshot = { maxAgeDays: dayCount(form.maxAgeDays, 0, 365, 'maximum report age') };
    if (form.asOfDate) {
      config.snapshot.asOfDate = dateValue(form.asOfDate, today, 'Choose today or an earlier snapshot date in India.');
      if (Date.parse(form.asOfDate + 'T00:00:00Z') - config.snapshot.maxAgeDays * DAY - 330 * 60000 < FIRST_DAY) {
        throw new Error('Choose a later snapshot date for the selected maximum age.');
      }
    }
  }
  if (source.key === 'ACCOUNTING_PRICING') {
    if (!validId(form.baselineVersionId)) throw new Error('Choose an approved pricing baseline.');
    config.baselineVersionId = form.baselineVersionId;
  }
  if (config.action === 'CREATE_TASK') {
    if (!validId(form.templateVersionId)) throw new Error('Choose a published task template.');
    config.task = { templateVersionId: form.templateVersionId,
      ...(form.notifyOnMatch === true && { notifyOnMatch:true }) };
  }
  if(schema.alertAction?.policy&&(config.action==='SEND_ALERT'||config.task?.notifyOnMatch)){
    if(!schema.alertAction.policy.severities.includes(form.alertSeverity))throw Error('Choose an alert severity.');
    config.alert={severity:form.alertSeverity,
      minimumMatches:dayCount(form.alertMinimumMatches,1,50000,'minimum matching products'),
      cooldownMinutes:dayCount(form.alertCooldownMinutes,0,10080,'notification cooldown'),
      ...(config.action==='CREATE_TASK'&&form.notifyTaskTeam&&{notifyTaskTeam:true})};
  }
  return config;
}

export function addMetricCondition(node,field,operator) {
  const selected={field,operator,value:'',value2:'',valueMode:'VALUE',valueField:''};
  if(!node.children&&!node.field)return {...node,...selected};
  if(node.children){
    const index=node.children.findIndex(child=>!child.children&&!child.field);
    if(index>=0)return {...node,children:node.children.map((child,i)=>i===index?{...child,...selected}:child)};
    if(node.children.length>=20||sizeOf(node)+1>100)throw new Error('Remove a condition or add the metric within an existing group.');
    return {...node,children:[...node.children,conditionRow(selected)]};
  }
  if(sizeOf(node)+2>100)throw new Error('The condition limit has been reached.');
  return {...conditionRow({mode:'ALL',children:[]}),children:[node,conditionRow(selected)]};
}
