export const STUDIO_SECTIONS = [
  { key: 'identity', title: 'Identity and workspace', short: 'Identity', description: 'Name the workflow and preserve its source identity.' },
  { key: 'activities', title: 'Activities and branches', short: 'Activities', description: 'Define typed deliverables, dependencies and alternative paths.' },
  { key: 'sources', title: 'Data sources', short: 'Sources', description: 'Choose the operating mode, approved sources and coverage requirements.' },
  { key: 'assignment', title: 'Assignments and handoffs', short: 'Assignment', description: 'Choose accountable people and an explicit assignment strategy.' },
  { key: 'schedule', title: 'Cadence and deadlines', short: 'Cadence', description: 'Define the calendar and timing without starting a schedule.' },
  { key: 'evidence', title: 'Evidence and completion', short: 'Evidence', description: 'State the proof and outputs needed to complete the work.' },
  { key: 'review', title: 'Review and escalation', short: 'Review', description: 'Set independent review and an accountable escalation route.' },
  { key: 'readiness', title: 'Validation and version history', short: 'Readiness', description: 'Review unresolved policy, source provenance and saved versions.' },
];

export const POLICY_KEYS = ['assignment', 'schedule', 'deadlines', 'sources', 'evidence', 'completion', 'review', 'escalation'];
export const OUTPUT_KINDS = ['TEXT', 'DECIMAL', 'BOOLEAN', 'DATE', 'EVIDENCE', 'LINK', 'CATALOG_ITEM', 'PRICE_ROW', 'ORDER_SHIPMENT', 'PO_LINE', 'CASE', 'COMMUNICATION', 'CONTENT_CHANGE', 'REPORT_SECTION', 'ATTACHMENT'];
export const EVIDENCE_KINDS = ['FILE', 'SOURCE_SNAPSHOT', 'EXTERNAL_RECEIPT', 'MANUAL_ATTESTATION'];
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function humanize(value) {
  return String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
}
export function profileName(profile) {
  // The reviewed source name remains visible in provenance; the library uses
  // concise labels without treating workbook owner hints as user assignments.
  const names = {
    TOP_ASIN_MONITORING: 'Top ASIN monitoring', BUY_BOX_RECOVERY: 'Buy Box recovery',
    ASP_RECONCILIATION: 'ASP reconciliation', OOS_REPLENISHMENT: 'Out-of-stock replenishment',
    DF_ORDER_OPERATIONS: 'Direct fulfilment orders', PO_LIFECYCLE: 'Purchase order lifecycle',
    SUPPORT_CASES: 'Support cases', SELLER_COMMUNICATION: 'Seller communication',
    MANAGEMENT_REQUEST: 'Management requests', LISTING_MANUAL: 'Manual listing changes',
    LISTING_BULK: 'Bulk listing changes', GMS_ANALYSIS: 'GMS analysis',
    ADS_WALLET_REPORT: 'Ads and wallet report', GMS_DAILY_REPORT: 'Daily GMS report',
  };
  return names[profile?.profileKey] || profile?.name || humanize(profile?.profileKey);
}
export function newDefinition(profile) {
  if (!profile?.profileKey) throw new Error('Select a workflow profile.');
  return { schemaVersion: 1, profileKey: profile.profileKey, name: profileName(profile), description: profile.processGuide ? profile.processGuide.title+'\n'+profile.processGuide.boundary : '',
    priority: profile.sourcePriority || '', source: null,
    policy: Object.fromEntries(POLICY_KEYS.map(key => [key, null])), activities: (profile.processGuide?.activities || []).map(activity=>({...activity,dependsOn:[...activity.dependsOn]})) };
}
export function stableJson(value) {
  const visit = item => Array.isArray(item) ? item.map(visit) : item && typeof item === 'object'
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, visit(item[key])])) : item;
  return JSON.stringify(visit(value));
}
export function patchPolicy(definition, section, patch) {
  return { ...definition, policy: { ...definition.policy, [section]: { ...(definition.policy[section] || {}), ...patch } } };
}
export function changeFrequency(definition, frequency) {
  const current = definition.policy.schedule || {};
  return patchPolicy(definition, 'schedule', { frequency: frequency || null,
    weekdays: ['WEEKLY', 'TWICE_WEEKLY'].includes(frequency) ? current.weekdays ?? null : null,
    monthDay: frequency === 'MONTHLY' ? current.monthDay ?? null : null,
    eventKey: frequency === 'EVENT' ? current.eventKey ?? null : null,
    localTime: ['MANUAL', 'EVENT'].includes(frequency) ? null : current.localTime ?? null,
  });
}
export function removeActivity(definition, key) {
  const activities = definition.activities.filter(activity => activity.key !== key)
    .map(activity => ({ ...activity, dependsOn: (activity.dependsOn || []).filter(dependency => dependency !== key) }));
  const completion = definition.policy.completion;
  return { ...definition, activities, policy: { ...definition.policy, ...(completion ? { completion: {
    ...completion, requiredOutputKeys: completion.requiredOutputKeys === null ? null
      : (completion.requiredOutputKeys || []).filter(output => output !== key),
  } } : {}) } };
}
export function requestId(prefix = 'studio') {
  const entropy = globalThis.crypto?.randomUUID?.().replace(/-/g, '') || Date.now().toString(36) + Math.random().toString(36).slice(2);
  return `${prefix}_${entropy}`.slice(0, 50);
}
export function newActivity() {
  return { key: requestId('activity'), title: '', instructions: '', required: true, outputKind: 'TEXT', dependsOn: [], alternativeGroup: null };
}
export function isAccessLoss(error) { return error?.status === 401 || error?.status === 403; }
export function isUncertain(error) { return !error?.status || error.status >= 500 || error.status === 408; }
export function canonicalLocation(templateId, versionId) {
  return `/tasks/templates/${encodeURIComponent(templateId)}?${new URLSearchParams({ version: versionId })}`;
}
export function sectionForGap(path) {
  const root = String(path).replace(/^policy\./, '').split('.')[0];
  if (['completion', 'evidence'].includes(root)) return 'evidence';
  if (['review', 'escalation'].includes(root)) return 'review';
  if (root === 'deadlines') return 'schedule';
  return STUDIO_SECTIONS.some(section => section.key === root) ? root : 'readiness';
}
const GAP_LABELS = {
  'assignment.strategy': 'Choose an assignment strategy', 'assignment.ownerId': 'Choose the accountable owner',
  'assignment.assigneeIds': 'Choose the assigned employees', 'schedule.frequency': 'Choose a cadence',
  'schedule.timeZone': 'Set the time zone', 'schedule.calendarId': 'Select the business calendar',
  'schedule.localTime': 'Set a local run time', 'schedule.missedRun': 'Choose how missed runs are handled',
  'schedule.weekdays': 'Select the working weekdays', 'schedule.monthDay': 'Choose a day of the month',
  'schedule.eventKey': 'Identify the triggering event', deadlines: 'Set an explicit deadline',
  'sources.mode': 'Choose the source operating mode', 'sources.allowedSourceKeys': 'Identify the approved sources',
  'sources.minimumCoveragePct': 'Set minimum source coverage', 'sources.maxAgeMinutes': 'Set source freshness',
  'evidence.requiredKinds': 'Choose the required evidence types', 'evidence.minimumCount': 'Set the minimum evidence count',
  'completion.mode': 'Choose a completion rule', 'completion.criteria': 'Describe the acceptance criteria',
  'completion.requiredOutputKeys': 'Choose the required activity outputs', 'review.mode': 'Choose a review policy',
  'review.routing': 'Choose an independent reviewer or fallback queue', 'review.systemFirst': 'Buy Box requires system-first review',
  'completion.verifiedRecovery': 'Buy Box requires verified recovery', 'escalation.routing': 'Choose the escalation owner or queue',
  'escalation.afterMinutes': 'Set the escalation delay',
};
export function gapLabel(path) { const key = String(path).replace(/^policy\./, ''); return GAP_LABELS[key] || humanize(key); }
export function definitionDiff(before, after) {
  const changes = [];
  function visit(a, b, path) {
    if (stableJson(a) === stableJson(b)) return;
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) visit(a[key], b[key], path ? `${path}.${key}` : key);
    } else changes.push({ path, before: a ?? null, after: b ?? null });
  }
  visit(before, after, '');
  return changes;
}
export function displayValue(value) {
  if (value === null || value === undefined || value === '') return 'Unresolved';
  if (Array.isArray(value)) return value.length ? value.map(item => typeof item === 'object' ? item.title || item.key || 'Activity' : humanize(item)).join(', ') : 'None selected';
  if (typeof value === 'object') return Object.entries(value).map(([key, item]) => `${humanize(key)}: ${displayValue(item)}`).join('; ');
  return typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value);
}
export function userOptions(users, selected = []) {
  const options = (Array.isArray(users) ? users : []).map(user => ({ value: user.Id || user.id,
    label: user.name || user.FullName || user.fullName || [user.FirstName || user.firstName, user.LastName || user.lastName].filter(Boolean).join(' ') || user.Email || user.email || user.Id || user.id }));
  for (const value of selected.filter(Boolean)) if (!options.some(option => option.value === value)) options.push({ value, label: `${value} (availability must be confirmed)` });
  return options;
}
