// UI-only presentation. The server schema, version lifecycle and action
// authorization remain authoritative.
export const RULE_STARTERS = Object.freeze([
  { action:'REPORT', label:'Create report rule', description:'Record matching products for analysis.', query:'report' },
  { action:'CREATE_TASK', label:'Create task rule', description:'Assign matching products to the seller owner and supervisor.', query:'create-tasks' },
  { action:'SEND_ALERT', label:'Create alert rule', description:'Notify the authorized run owner when products match.', query:'send-alert' },
]);
export function starterForQuery(value) {
  return RULE_STARTERS.find(item=>item.query===value)?.action || 'REPORT';
}
export function starterQuery(action) {
  const item = RULE_STARTERS.find(item=>item.action===action);
  return item && item.action!=='REPORT' ? {mode:'new',action:item.query} : {mode:'new'};
}
export function conditionStats(node) {
  if (Array.isArray(node?.children)) {
    return node.children.reduce((total,child)=>{
      const part=conditionStats(child);
      return {count:total.count+part.count,selected:total.selected+part.selected};
    },{count:0,selected:0});
  }
  return {count:1,selected:node?.field ? 1 : 0};
}
export function automationLabel(data, calendar) {
  if (!data) return {label:'Loading settings',tone:'neutral'};
  const binding=data.binding;
  if (!binding) return {label:'Not configured',tone:'neutral'};
  if (!binding.enabled) return {label:'Stopped',tone:'neutral'};
  if (!data.dispatchEnabled) return {label:'Dispatch disabled',tone:'warning'};
  if (!data.ruleApprovalCurrent) return {label:'Approval required',tone:'warning'};
  if (binding.planningFailureCode) return {label:'Planning needs review',tone:'warning'};
  if (calendar && binding.config.kind==='SCHEDULE' && calendar.revision!==binding.config.calendarRevision)
    return {label:'Calendar changed',tone:'warning'};
  return {label:'Trigger approved',tone:'info'};
}
