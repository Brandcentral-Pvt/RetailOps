import {withReadDeadline} from '../../tasks/services/workspaceTransport.mjs';
const encode = encodeURIComponent;
const root = '/rulesets-v2';
const rules = root + '/rules';
const legacy = root + '/legacy';
const calendars = '/tasks-workspace/r4/calendars';
const rulePath = id => rules + '/' + encode(id);

function withQuery(path, values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value != null) params.set(key, Array.isArray(value) ? value.join(',') : value);
  }
  return params.size ? path + '?' + params : path;
}

export function makeRulesApi({ baseUrl = '/api', fetcher = (...args) => fetch(...args) } = {}) {
  async function request(path, { method = 'GET', body, signal } = {}) {
    const perform=async scopedSignal=>{
      const response = await fetcher(baseUrl.replace(/\/$/, '') + path, {
        method, signal:scopedSignal, credentials: 'include', cache: 'no-store',
        ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const payload = await response.json().catch(err=>{if(scopedSignal?.aborted)throw scopedSignal.reason||err;return null;});
      if (!response.ok || payload?.success !== true || payload.data == null) {
        const message = typeof payload?.error === 'string' ? payload.error : 'Could not load the rule workspace.';
        throw Object.assign(new Error(message), { status: response.ok ? 502 : response.status,code:payload?.code });
      }
      return payload.data;
    };
    // Do not time out mutations in a way that implies their outcome is known.
    return method==='GET'?withReadDeadline(perform,{signal,timeoutMs:25000,timeoutError:()=>Object.assign(new Error('Rulesets data is temporarily busy. Refresh run history shortly.'),{status:503,code:'RULES_READ_TIMEOUT'})}):perform(signal);
  }
  const post = (path, body, options) => request(path, { ...options, method: 'POST', body });
  const page = (path, params, options) => request(withQuery(path, params), options);
  const optionsFor = kind => ({ signal, ids, search, page: number = 1, limit = 25, source, baselineVersionId, scope } = {}) =>
    page(root + '/options/' + kind, { ids, search, page: number, limit, ...(kind==='templates'&&source!==undefined&&{source}),...(kind==='templates'&&scope&&{scope}), ...(kind==='templates'&&source==='ACCOUNTING_PRICING'&&baselineVersionId&&{baselineVersionId}) }, { signal });
  return {
    schema: options => request(root + '/schema', options),
    list: (params, options) => page(rules, params, options),
    operations: (params, options) => page(root+'/operations',params,options),
    monitoring: (params,options) => page(root+'/operations/monitoring',params,options),
    sellerIssues: (params,options) => page(root+'/operations/seller-issues',params,options),
    legacyList: (params, options) => page(legacy, params, options),
    legacyDetail: (id, options) => request(legacy + '/' + encode(id), options),
    legacyHistory: (id, params, options) => page(legacy + '/' + encode(id) + '/history', params, options),
    compareLegacy: (id, body, options) => post(legacy + '/' + encode(id) + '/compare', body, options),
    migrateLegacy: (id, reviewId, options) => post(legacy + '/' + encode(id) + '/apply', { reviewId, confirm: true }, options),
    detail: (id, options) => request(rulePath(id), options),
    taskPreflight: (id, options) => request(rulePath(id)+'/task-preflight', options),
    sellers: optionsFor('sellers'), templates: optionsFor('templates'), baselines: optionsFor('baselines'),
    preview: (config, options={}) => post(withQuery(root + '/preview',{coverage:options.coverage==='full'?'full':undefined}), config, options),
    create: (body, options) => post(rules, body, options),
    save: (id, body, options) => post(rulePath(id) + '/draft', body, options),
    lifecycle: (id, action, body, options) => post(rulePath(id) + '/' + encode(action), body, options),
    run: (id, body, options) => post(rulePath(id) + '/runs', body, options),
    runs: (id, params, options) => page(rulePath(id) + '/runs', params, options),
    getRun: (id, run, options) => request(rulePath(id) + '/runs/' + encode(run), options),
    runItems: (id, run, params, options) => page(rulePath(id) + '/runs/' + encode(run) + '/items', params, options),
    exportRun: (id, run, selection, options) => page(rulePath(id) + '/runs/' + encode(run) + '/export',{selection},options),
    history: (id, params, options) => page(rulePath(id) + '/history', params, options),
    version: (id, version, options) => request(rulePath(id) + '/versions/' + encode(version), options),
    getTrigger: (id, options) => request(rulePath(id) + '/trigger', options),
    setTrigger: (id, body, options) => request(rulePath(id) + '/trigger', { ...options, method: 'PUT', body }),
    stopTrigger: (id, body, options) => post(rulePath(id) + '/trigger/stop', body, options),
    occurrences: (id, number, limit, options={}) => page(rulePath(id) + '/trigger/occurrences', { page: number, limit, state:options.state==='ATTENTION'?'ATTENTION':undefined }, options),
    reviewOccurrence: (id,occurrenceId,body,options) => post(rulePath(id)+'/trigger/occurrences/'+encode(occurrenceId)+'/review',body,options),
    retryOccurrence: (id,occurrenceId,body,options) => post(rulePath(id)+'/trigger/occurrences/'+encode(occurrenceId)+'/retry',body,options),
    calendars: (number, limit, options) => page(calendars, { page: number, limit }, options),
    calendar: (id, options) => request(calendars + '/' + encode(id), options),
  };
}
export const rulesApi = makeRulesApi({ baseUrl: import.meta.env?.VITE_API_URL || '/api' });
