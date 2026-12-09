const operatorLabels = {
  eq: 'equals', ne: 'does not equal', contains: 'contains', startsWith: 'starts with',
  missing: 'is missing', present: 'is present', gt: 'is greater than', gte: 'is at least',
  lt: 'is less than', lte: 'is at most', between: 'is between',
};

const statuses = {
  DRAFT: 'Draft', PAUSED: 'Paused', ACTIVE: 'Active', RUNNING: 'Running', SUCCEEDED: 'Completed', FAILED: 'Failed',
  MATCHED: 'Matched', UNMATCHED: 'No match', UNKNOWN: 'Insufficient data', CREATED: 'Created', REUSED: 'Existing task',
  CREATE: 'Draft created', SAVE: 'New draft saved', PUBLISH: 'Version published', ACTIVATE: 'Rule activated', PAUSE: 'Rule paused',
};

export const statusLabel = value => Object.hasOwn(statuses, value) ? statuses[value] : value || 'Unavailable';
export const sourceFor = (schema, source) => schema?.sources?.find(s => s.key === source);
export function named(names, key, fallback = key) {
  if (names instanceof Map) return names.get(key) || fallback;
  return names && Object.hasOwn(names, key) ? names[key] : fallback;
}
export function conditionLabel(condition, fields = {}) {
  const label = fields[condition.field]?.label || condition.field;
  const op = operatorLabels[condition.operator] || condition.operator;
  if (['present', 'missing'].includes(condition.operator)) return label + ' ' + op;
  return label + ' ' + op + ' ' + condition.value + (condition.operator === 'between' ? ' and ' + condition.value2 : '');
}

export function allowedCommands(rule) {
  const commands = [];
  if (rule.draftVersion !== rule.publishedVersion) commands.push('publish');
  if (rule.state === 'PAUSED' && rule.draftVersion === rule.publishedVersion && rule.publishedVersion) commands.push('activate');
  if (rule.state === 'ACTIVE') commands.push('pause', 'run');
  return commands;
}

export function runNeedsRecovery(run, now=Date.now()) {
  return run?.status==='RUNNING'&&(run.leaseExpired===true||
    (run.leaseExpired==null&&Number.isFinite(Date.parse(run.leaseUntilUtc))&&Date.parse(run.leaseUntilUtc)<=now));
}
export const runStatusLabel=run=>runNeedsRecovery(run)?'Recovery required':statusLabel(run?.status);
export function manualRetry(run, now = Date.now()) {
  if (typeof run?.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(run.requestId) || /^all$/i.test(run.requestId)) return null;
  const expired = runNeedsRecovery(run,now);
  if ((!run.retryable || run.status !== 'FAILED') && !expired) return null;
  return { requestId: run.requestId, expectedRevision: run.revision, expectedVersion: run.version };
}

const time = new Intl.DateTimeFormat('en-IN', { year: 'numeric', month: 'short', day: 'numeric',
  hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata', timeZoneName: 'short' });
export const ruleTime = value => value && Number.isFinite(Date.parse(value)) ? time.format(new Date(value)) : 'Unavailable';

const failures = {
  RULES_INVALID_INPUT: 'The source could not evaluate this rule configuration. Check the published source, conditions and reporting period.',
  RULES_PORTFOLIO_LIMIT: 'This rule exceeds the 50,000 candidate-row safety limit. Edit the rule to use smaller seller selections, publish and activate it, then start a new run.',
  RULES_TASK_MERCHANT_MAPPING_MISSING: 'One or more selected sellers lack approved merchant IDs in the Buy Box template. Update and publish the task template before running again.',
  RULES_EXECUTION_ERROR: 'The execution service could not finish this run.',
  RULES_ALERT_UNAVAILABLE: 'In-app notification storage or alert migration is unavailable.' ,
  RULES_ATTEMPTS_EXHAUSTED: 'The original run exhausted its recovery attempts.',
  RULES_RUN_INTERRUPTED: 'The previous execution stopped before a committed result was recorded. Retry this original run if the approved version is still active.',
  RULES_RUN_TIMEOUT: 'The execution exceeded its processing budget. No partial task results were committed. Review the seller scope and retry the original request.',
  RULES_RUN_ALREADY_RUNNING: 'This rule already has an unfinished execution. Recover its original request before starting another.',
  RULES_ACCESS_REVOKED: 'The account that started the run no longer has access.',
  RULES_RUN_INELIGIBLE: 'The approved rule version is no longer active.',
  RULES_TASK_ROUTE_UNAVAILABLE: 'A matched seller has no eligible employee and supervisor.',
  RULES_TASK_ROUTE_AMBIGUOUS: 'A matched seller has more than one eligible assignment.',
  RULES_TASK_ADMISSION_BLOCKED: 'The task workflow could not accept the assignment.',
  RULES_TASK_TEMPLATE_UNAVAILABLE: 'The selected task template is unavailable.',
  RULES_TASK_SUPERSEDED: 'A more recent run has already checked these products.',
  RULES_TASK_SCOPE_CHANGED: 'The seller or affected products changed during assignment.',
  RULES_TASK_IDENTITY_CHANGED: 'A catalog record now points to a different ASIN.',
  RULES_TEMPORARILY_UNAVAILABLE: 'The source or database was temporarily unavailable. Check the execution logs for the failed stage and retry the original run.',
  RULES_DATABASE_DEADLOCK: 'Concurrent database work conflicted with this execution. No partial result was committed. Retry the original run.',
  RULES_DATABASE_LOCK_TIMEOUT: 'Another database transaction blocked the rule. Retry the original run after the blocking operation completes.',
  RULES_QUERY_TIMEOUT: 'A database query exceeded its execution timeout. Check the failed stage and query performance before retrying.',
  RULES_DATABASE_CONNECTION_UNAVAILABLE: 'The database connection became unavailable. Check SQL connectivity and retry this run.',
  RULES_SCHEMA_UNAVAILABLE: 'Required Rulesets or Tasks database tables or guards could not be verified. Check deployment readiness before retrying.',
  RULES_TASK_RUNTIME_UNAVAILABLE: 'Task runtime controls could not be verified. Check the task database and runtime status before retrying.',
  RULES_EVIDENCE_INTEGRITY: 'The stored source data could not be verified.',
};
export const failureLabel = code => Object.hasOwn(failures, code) ? failures[code] : 'The rule could not finish.';

export function evidenceValue(value) {
  if (value === null || value === undefined) return 'Unavailable';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
