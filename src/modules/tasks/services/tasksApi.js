import {cleanTasksWorkspace} from '../utils/cleanWorkspace.js';
import {workspacePath,responsePayload} from './workspaceTransport.mjs';
const API_BASE = import.meta.env?.VITE_API_URL || '/api';

const authHeaders = () => {
  const token = localStorage.getItem('authToken');
  return token ? { Authorization: `Bearer ${token}` } : {};
};

async function call(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(`${API_BASE}${workspacePath(path,cleanTasksWorkspace)}`, {
    method,
    cache: 'no-store',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...authHeaders(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  let payload;
  try { payload = await res.json(); } catch { payload = null; }
  return responsePayload(path,res,payload);
}

async function callForm(path, formData, { signal } = {}) {
  const res = await fetch(`${API_BASE}${workspacePath(path,cleanTasksWorkspace)}`, {
    method: 'POST',
    cache: 'no-store',
    headers: authHeaders(),
    body: formData,
    ...(signal ? { signal } : {}),
  });
  let payload;
  try { payload = await res.json(); } catch { payload = null; }
  return responsePayload(path,res,payload);
}

async function callDownload(path, {signal} = {}) {
  const res = await fetch(`${API_BASE}${workspacePath(path,cleanTasksWorkspace)}`, {
    method: 'GET',
    cache: 'no-store',
    headers: authHeaders(),
    ...(signal ? {signal} : {}),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    const error = new Error(payload?.error || `Download failed (${res.status})`);
    error.status = res.status; error.code = payload?.code; error.payload = payload;
    throw error;
  }
  if ((res.headers?.get('content-type') || '').includes('text/html')) {const error=new Error('Unexpected HTML download response.');error.status=502;error.code='TASKS_INVALID_RESPONSE';throw error;}
  return res.blob();
}

// XHR is used only for file transfer progress. The existing authenticated
// canonical response contract is retained and no credentials appear in URLs.
function uploadWithProgress(path,form,{signal,onProgress}={}){
 return new Promise((resolve,reject)=>{
  const xhr=new XMLHttpRequest();
  xhr.open('POST',API_BASE+workspacePath(path,cleanTasksWorkspace));
  for(const [key,value] of Object.entries(authHeaders()))xhr.setRequestHeader(key,value);
  xhr.timeout=180000;
  const abort=()=>xhr.abort();
  const done=()=>signal?.removeEventListener('abort',abort);
  const fail=(message,status)=>{done();const e=Error(message);if(status)e.status=status;reject(e);};
  if(signal?.aborted){fail('Upload cancelled.');return;}
  signal?.addEventListener('abort',abort,{once:true});
  xhr.upload.onprogress=e=>{if(e.lengthComputable)onProgress?.(Math.min(100,Math.floor(e.loaded*100/e.total)));};
  xhr.onload=()=>{
   done();let payload;try{payload=JSON.parse(xhr.responseText);}catch{payload=null;}
   try{resolve(responsePayload(path,{ok:xhr.status>=200&&xhr.status<300,status:xhr.status},payload));}catch(e){reject(e);}
  };
  xhr.onerror=()=>fail('Upload result not confirmed. Retry the same file.');
  xhr.ontimeout=()=>fail('Upload result not confirmed. Retry the same file.',408);
  xhr.onabort=()=>fail('Upload cancelled.');
  try{xhr.send(form);}catch(e){done();reject(e);}
 });
}
const query = params => new URLSearchParams(Object.entries(params || {}).filter(([, value]) => value !== undefined && value !== null && value !== '')).toString();
const withQuery = (path, params) => { const q = query(params); return q ? `${path}?${q}` : path; };
const oversightPath = '/pems/replacement/oversight';
const studioPath='/pems/replacement/studio';
const corePath = '/pems/core';
const canonicalVersionPath = (templateId, versionId) => `${corePath}/templates/${encodeURIComponent(templateId)}/versions/${encodeURIComponent(versionId)}`;
function importForm(file, fields = {}) {
  const form = new FormData();
  form.append('file', file);
  for (const [key, value] of Object.entries(fields)) if (value !== undefined && value !== null) {
    form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return form;
}
const versionPath=(templateId,versionId)=>studioPath+'/templates/'+encodeURIComponent(templateId)+'/versions/'+encodeURIComponent(versionId);
const tasksApi = {
  r27Overview: (filters={},options={})=>call(withQuery('/tasks-workspace/r27/overview',filters),options),
  r27Export: (filters={},options={})=>call(withQuery('/tasks-workspace/r27/export',filters),options),
  r26Alerts: (filters={},options={})=>call(withQuery('/tasks-workspace/r26/alerts',filters),options),
  r26Read: (id,body)=>call('/tasks-workspace/r26/alerts/'+encodeURIComponent(id)+'/read',{method:'POST',body}),
  taskDetail: (id,mode='employee',options={}) => call(withQuery('/tasks-workspace/detail/tasks/'+encodeURIComponent(id),{mode}),options),
  taskEvidence: (id,mode='employee',options={}) => call(withQuery('/tasks-workspace/detail/tasks/'+encodeURIComponent(id)+'/evidence',{mode}),options),
  uploadTaskEvidence: (id,file,fields,options={}) => uploadWithProgress('/tasks-workspace/detail/tasks/'+encodeURIComponent(id)+'/evidence',importForm(file,fields),options),
  withdrawTaskEvidence: (id,evidenceId,body) => call('/tasks-workspace/detail/tasks/'+encodeURIComponent(id)+'/evidence/'+encodeURIComponent(evidenceId)+'/withdraw',{method:'POST',body}),
  downloadTaskEvidence: (id,evidenceId,mode='employee',options={}) => callDownload(withQuery('/tasks-workspace/detail/tasks/'+encodeURIComponent(id)+'/evidence/'+encodeURIComponent(evidenceId),{mode}),options),
  saveTaskActivity: (id,body) => call('/tasks-workspace/detail/tasks/'+encodeURIComponent(id)+'/activities',{method:'POST',body}),
  r25Teams: (filters={},options={})=>call(withQuery('/tasks-workspace/r25/teams',filters),options),
  r25Options: (id,options={})=>call('/tasks-workspace/r25/tasks/'+encodeURIComponent(id)+'/options',options),
  r25History: (id,options={})=>call('/tasks-workspace/r25/tasks/'+encodeURIComponent(id)+'/history',options),
  r25Change: (id,body)=>call('/tasks-workspace/r25/tasks/'+encodeURIComponent(id)+'/change',{method:'POST',body}),
  r25Availability: (id,options={})=>call('/tasks-workspace/r25/availability/'+encodeURIComponent(id),options),
  r25SetAvailability: (id,body)=>call('/tasks-workspace/r25/availability/'+encodeURIComponent(id),{method:'POST',body}),
  r23Templates: (filters={},options={}) => call(withQuery('/tasks-workspace/r23/templates',filters),options),
  r23Routing: (sellerIds,versionId=null,options={}) => {const {teamId,...request}=options;return call(withQuery('/tasks-workspace/r23/routing',{...(sellerIds.length?{sellerIds:sellerIds.join(',')}:{}),...(versionId?{versionId}:{}),...(teamId?{teamId}:{})}),request);},
  r23Create: body => call('/tasks-workspace/r23/create',{method:'POST',body}),
  r18Status: (options={}) => call('/tasks-workspace/r18/schedules/status',options),
  r18Plans: (filters={},options={}) => call(withQuery('/tasks-workspace/r18/schedules/plans',filters),options),
  r18Detail: (id,options={}) => call('/tasks-workspace/r18/schedules/plans/'+encodeURIComponent(id),options),
  r18Preview: (input,options={}) => call('/tasks-workspace/r18/schedules/plans/preview',{...options,method:'POST',body:{input}}),
  r18Create: body => call('/tasks-workspace/r18/schedules/plans',{method:'POST',body}),
  r18Stop: (id,body) => call('/tasks-workspace/r18/schedules/plans/'+encodeURIComponent(id)+'/stop',{method:'POST',body}),
  // Read-only bridge for existing DLY-004 OOS data; R6 admissions remain gated.
  // Canonical R6.2 is independent of the read-only legacy continuity.
  // R7: documented Accounting Central ASP, dispute sheet and vendor rechecks.
  // R8: provider-account qualified support cases and documented seller replies.
  r15Status: (options={}) => call('/pems/r15/cutover/status',options),
  r15Archive: (filters={},options={}) => call(withQuery('/pems/r15/cutover/archive',filters),options),
  // R14 canonical workload, action queue and release readiness.
  r14Status: (options={}) => call('/pems/r14/operations/status',options),
  r14Overview: (filters={},options={}) => call(withQuery('/pems/r14/operations/overview',filters),options),
  r14Export: (filters={},options={}) => call(withQuery('/pems/r14/operations/export',filters),options),
  // R13 DLY-0012 report variants, wallet evidence and approved share packages.
  r13Status: (options={}) => call('/pems/r13/reports/status',options),
  r13Policy: versionId => call('/pems/r13/reports/templates/'+encodeURIComponent(versionId)+'/policy'),
  r13Publish: (versionId,body) => call('/pems/r13/reports/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r13Assign: body => call('/pems/r13/reports/assignments',{method:'POST',body}),
  r13Destinations: sellerId => call('/pems/r13/reports/destinations/'+encodeURIComponent(sellerId)),
  r13Tasks: (mode='employee',page=1,limit=25) => call(withQuery('/pems/r13/reports/tasks',{mode,page,limit})),
  r13Task: (taskId,filters={}) => call(withQuery('/pems/r13/reports/tasks/'+encodeURIComponent(taskId),filters)),
  r13Capture: (taskId,body) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/capture',{method:'POST',body}),
  r13Wallet: (taskId,sellerId,body) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/brands/'+encodeURIComponent(sellerId)+'/wallet',{method:'POST',body}),
  r13Narrative: (taskId,sellerId,body) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/brands/'+encodeURIComponent(sellerId)+'/narrative',{method:'POST',body}),
  r13Command: (taskId,body) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r13Review: (taskId,body) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r13Artifact: (taskId,artifactId) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/artifacts/'+encodeURIComponent(artifactId)),
  r13Delivery: (taskId,artifactId,body) => call('/pems/r13/reports/tasks/'+encodeURIComponent(taskId)+'/artifacts/'+encodeURIComponent(artifactId)+'/delivery',{method:'POST',body}),
  // R12 DLY-001/DLY-0011: canonical monitoring and performance findings.
  r12Status: (options={}) => call('/pems/r12/performance/status',options),
  r12Policy: versionId => call('/pems/r12/performance/templates/'+encodeURIComponent(versionId)+'/policy'),
  r12Publish: (versionId,body) => call('/pems/r12/performance/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r12Assign: body => call('/pems/r12/performance/assignments',{method:'POST',body}),
  r12Tasks: (mode='employee',page=1,limit=25) => call(withQuery('/pems/r12/performance/tasks',{mode,page,limit})),
  r12Task: (taskId,filters={}) => call(withQuery('/pems/r12/performance/tasks/'+encodeURIComponent(taskId),filters)),
  r12Command: (taskId,body) => call('/pems/r12/performance/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r12Review: (taskId,body) => call('/pems/r12/performance/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r12Export: (taskId,filters={}) => call(withQuery('/pems/r12/performance/tasks/'+encodeURIComponent(taskId)+'/export',filters)),
  r12Capture: (taskId,body) => call('/pems/r12/performance/tasks/'+encodeURIComponent(taskId)+'/capture',{method:'POST',body}),
  r12Decide: (taskId,body) => call('/pems/r12/performance/tasks/'+encodeURIComponent(taskId)+'/decisions',{method:'POST',body}),
  // R11 DLY-0010A/B: manual and bulk listing optimization.
  r11Status: (options={}) => call('/pems/r11/listing/status',options),
  r11Policy: versionId => call('/pems/r11/listing/templates/'+encodeURIComponent(versionId)+'/policy'),
  r11Publish: (versionId,body) => call('/pems/r11/listing/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r11Assign: body => call('/pems/r11/listing/assignments',{method:'POST',body}),
  r11Tasks: (mode='employee',page=1,limit=25) => call(withQuery('/pems/r11/listing/tasks',{mode,page,limit})),
  r11Task: taskId => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)),
  r11Submission: taskId => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/submission'),
  r11Command: (taskId,body) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r11Review: (taskId,body) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r11Catalog: (taskId,filters={}) => call(withQuery('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/catalog',filters)),
  r11Batch: (taskId,body) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/batches',{method:'POST',body}),
  r11Event: (taskId,batchId,body) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/batches/'+encodeURIComponent(batchId)+'/events',{method:'POST',body}),
  r11Approval: (taskId,batchId,body) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/batches/'+encodeURIComponent(batchId)+'/approval',{method:'POST',body}),
  r11Report: (taskId,batchId,body) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/batches/'+encodeURIComponent(batchId)+'/reports',{method:'POST',body}),
  r11ReportFile: (taskId,batchId,reportId) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/batches/'+encodeURIComponent(batchId)+'/reports/'+encodeURIComponent(reportId)+'/source'),
  r11Source: (taskId,batchId) => call('/pems/r11/listing/tasks/'+encodeURIComponent(taskId)+'/batches/'+encodeURIComponent(batchId)+'/source'),
  // R10 DLY-006: purchase order line lifecycle.
  r10Status: (options={}) => call('/pems/r10/po/status',options),
  r10Policy: versionId =>
    call('/pems/r10/po/templates/'+encodeURIComponent(versionId)+'/policy'),
  r10Publish: (versionId,body) =>
    call('/pems/r10/po/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r10Assign: body => call('/pems/r10/po/assignments',{method:'POST',body}),
  r10Tasks: (mode='employee',page=1,limit=25) =>
    call(withQuery('/pems/r10/po/tasks',{mode,page,limit})),
  r10Task: (taskId,filters={}) =>
    call(withQuery('/pems/r10/po/tasks/'+encodeURIComponent(taskId),filters)),
  r10Submission: taskId =>
    call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/submission'),
  r10Command: (taskId,body) =>
    call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r10Review: (taskId,body) =>
    call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r10Import: (taskId,body) =>
    call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/lines',{method:'POST',body}),
  r10Followup: (taskId,body) => call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/followups',{method:'POST',body}),
  r10Timeline: (taskId,lineId) => call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/lines/'+encodeURIComponent(lineId)+'/timeline'),
  r10Event: (taskId,lineId,body) => call('/pems/r10/po/tasks/'+encodeURIComponent(taskId)+'/lines/'+encodeURIComponent(lineId)+'/events',{method:'POST',body}),
  // R9 DLY-005: evidence-backed DF order and shipment processing.
  r9Status: (options={}) => call('/pems/r9/df/status',options),
  r9Policy: versionId =>
    call('/pems/r9/df/templates/'+encodeURIComponent(versionId)+'/policy'),
  r9Publish: (versionId,body) =>
    call('/pems/r9/df/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r9Assign: body => call('/pems/r9/df/assignments',{method:'POST',body}),
  r9Tasks: (mode='employee',page=1,limit=25) =>
    call(withQuery('/pems/r9/df/tasks',{mode,page,limit})),
  r9Task: (taskId,filters={}) =>
    call(withQuery('/pems/r9/df/tasks/'+encodeURIComponent(taskId),filters)),
  r9Submission: taskId =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/submission'),
  r9Command: (taskId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r9Review: (taskId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r9Import: (taskId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/orders',{method:'POST',body}),
  r9FindExisting: (taskId,params) =>
    call(withQuery('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/find-existing',params)),
  r9Timeline: (taskId,orderId,params={}) =>
    call(withQuery('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/orders/'+encodeURIComponent(orderId)+'/timeline',params)),
  r9Stage: (taskId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/stages',{method:'POST',body}),
  r9LabelBatch: (taskId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/label-batches',{method:'POST',body}),
  r9BatchDetails: (taskId,batchId,params={}) =>
    call(withQuery('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/label-batches/'+encodeURIComponent(batchId),params)),
  r9Manifest: (taskId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/manifests',{method:'POST',body}),
  r9CloseManifest: (taskId,manifestId,body) =>
    call('/pems/r9/df/tasks/'+encodeURIComponent(taskId)+'/manifests/'+encodeURIComponent(manifestId)+'/close',{method:'POST',body}),
  r8Status: (options={}) => call('/pems/r8/coordination/status',options),
  r8Policy: versionId =>
    call('/pems/r8/coordination/templates/'+encodeURIComponent(versionId)+'/policy'),
  r8Publish: (versionId,body) =>
    call('/pems/r8/coordination/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r8Assign: body => call('/pems/r8/coordination/assignments',{method:'POST',body}),
  r8Tasks: (profileKey,mode='employee',page=1,limit=25) =>
    call(withQuery('/pems/r8/coordination/tasks',{profileKey,mode,page,limit})),
  r8Task: (taskId,filters={}) =>
    call(withQuery('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId),filters)),
  r8Submission: taskId =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/submission'),
  r8Command: (taskId,body) =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r8Review: (taskId,body) =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r8FindExisting: (taskId,filters) =>
    call(withQuery('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/find-existing',filters)),
  r8CreateCase: (taskId,body) =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/cases',{method:'POST',body}),
  r8CaseEvent: (taskId,caseId,body) =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/cases/'+encodeURIComponent(caseId)+'/events',{method:'POST',body}),
  r8CaseTimeline: (taskId,caseId,filters={}) =>
    call(withQuery('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/cases/'+encodeURIComponent(caseId)+'/timeline',filters)),
  r8CreateConversation: (taskId,body) =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/conversations',{method:'POST',body}),
  r8ConversationEvent: (taskId,conversationId,body) =>
    call('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/conversations/'+encodeURIComponent(conversationId)+'/events',{method:'POST',body}),
  r8ConversationTimeline: (taskId,conversationId,filters={}) =>
    call(withQuery('/pems/r8/coordination/tasks/'+encodeURIComponent(taskId)+'/conversations/'+encodeURIComponent(conversationId)+'/timeline',filters)),
  r7Status: (options={}) => call('/pems/r7/asp/status',options),
  r7Policy: versionId => call('/pems/r7/asp/templates/'+encodeURIComponent(versionId)+'/policy'),
  r7Publish: (versionId,body) =>
    call('/pems/r7/asp/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r7Baseline: (versionId,body) =>
    call('/pems/r7/asp/templates/'+encodeURIComponent(versionId)+'/baselines',{method:'POST',body}),
  r7Assign: body => call('/pems/r7/asp/assignments',{method:'POST',body}),
  r7Tasks: (mode='employee',page=1,limit=25) =>
    call(withQuery('/pems/r7/asp/tasks',{mode,page,limit})),
  r7Task: (taskId,filters={}) =>
    call(withQuery('/pems/r7/asp/tasks/'+encodeURIComponent(taskId),filters)),
  r7SealedSheet: (taskId,options={}) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/sealed-sheet',options),
  r7Observe: (taskId,body) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/observations',{method:'POST',body}),
  r7Command: (taskId,body) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r7Review: (taskId,body) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r7Handoff: (taskId,body) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/handoffs',{method:'POST',body}),
  r7VendorReport: (taskId,handoffId,body) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/handoffs/'+encodeURIComponent(handoffId)+'/report',{method:'POST',body}),
  r7Recheck: (taskId,handoffId,body) =>
    call('/pems/r7/asp/tasks/'+encodeURIComponent(taskId)+'/handoffs/'+encodeURIComponent(handoffId)+'/recheck',{method:'POST',body}),
  r6Status: (options={}) => call('/pems/r6/oos-work/status',options),
  // R6.4 evidence reconciliation is not an inventory source or incident writer.
  r6ReconciliationStatus: (options={}) =>
    call('/pems/r6/reconciliation/status',options),
  r6ReconciliationPreview: (taskId,filters={},options={}) =>
    call(withQuery('/pems/r6/reconciliation/tasks/'+encodeURIComponent(taskId)+'/preview',filters),options),
  r6ReconciliationPreflight: (taskId,options={}) =>
    call('/pems/r6/reconciliation/tasks/'+encodeURIComponent(taskId)+'/preflight',options),
  r6ReconciliationReview: (taskId,body) =>
    call('/pems/r6/reconciliation/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r6Escalations: (mode='review',page=1,limit=25) =>
    call(withQuery('/pems/r6/oos-work/escalations',{mode,page,limit})),
  r6Tasks: (mode='employee',page=1,limit=25) =>
    call(withQuery('/pems/r6/oos-work/tasks',{mode,page,limit})),
  r6Task: (id,filters={}) =>
    call(withQuery('/pems/r6/oos-work/tasks/'+encodeURIComponent(id),filters)),
  r6Policy: (versionId) =>
    call('/pems/r6/oos-work/templates/'+encodeURIComponent(versionId)+'/policy'),
  r6Publish: (versionId,body) =>
    call('/pems/r6/oos-work/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r6Assign: body => call('/pems/r6/oos-work/assignments',{method:'POST',body}),
  r6Action: (id,body) =>
    call('/pems/r6/oos-work/tasks/'+encodeURIComponent(id)+'/actions',{method:'POST',body}),
  r6Command: (id,body) =>
    call('/pems/r6/oos-work/tasks/'+encodeURIComponent(id)+'/commands',{method:'POST',body}),
  r6Review: (id,body) =>
    call('/pems/r6/oos-work/tasks/'+encodeURIComponent(id)+'/reviews',{method:'POST',body}),
  r6OosBridgeStatus: (options={}) => call('/pems/r6/oos/status', options),
  r6OosContinuity: (taskId,filters={},options={}) =>
    call(withQuery('/pems/r6/oos/tasks/'+encodeURIComponent(taskId)+'/continuity',filters),options),
  r5Status: (options={}) => call('/pems/r5/buy-box/status', options),
  r5Tasks: (mode='employee',page=1,limit=25) => call(withQuery('/pems/r5/buy-box/tasks',{mode,page,limit})),
  r5Task: (taskId,filters={}) => call(withQuery('/pems/r5/buy-box/tasks/'+encodeURIComponent(taskId),filters)),
  r5ItemHistory: (taskId,itemId) => call('/pems/r5/buy-box/tasks/'+encodeURIComponent(taskId)+'/items/'+encodeURIComponent(itemId)),
  r5Publish: (versionId,body) => call('/pems/r5/buy-box/templates/'+encodeURIComponent(versionId)+'/publish',{method:'POST',body}),
  r5Assign: body => call('/pems/r5/buy-box/assignments',{method:'POST',body}),
  r5Action: (taskId,body) => call('/pems/r5/buy-box/tasks/'+encodeURIComponent(taskId)+'/actions',{method:'POST',body}),
  r5Command: (taskId,body) => call('/pems/r5/buy-box/tasks/'+encodeURIComponent(taskId)+'/commands',{method:'POST',body}),
  r5Review: (taskId,body) => call('/pems/r5/buy-box/tasks/'+encodeURIComponent(taskId)+'/reviews',{method:'POST',body}),
  r4Status: (options = {}) => call('/pems/r4/status', options),
  r4Tasks: (mode = 'employee', page = 1, limit = 25) => call(withQuery('/pems/r4/tasks', { mode, page, limit })),
  r4Task: taskId => call('/pems/r4/tasks/' + encodeURIComponent(taskId)),
  r4Publish: (templateId, versionId, body) => call('/pems/r4/templates/' + encodeURIComponent(templateId) + '/versions/' + encodeURIComponent(versionId) + '/publish', { method: 'POST', body }),
  r4Assign: body => call('/pems/r4/assignments', { method: 'POST', body }),
  r4Command: (taskId, body) => call('/pems/r4/tasks/' + encodeURIComponent(taskId) + '/commands', { method: 'POST', body }),
  r4Evidence: (taskId, body) => call('/pems/r4/tasks/' + encodeURIComponent(taskId) + '/evidence', { method: 'POST', body }),
  r4EvidenceDownload: (taskId, evidenceId) => callDownload('/pems/r4/tasks/' + encodeURIComponent(taskId) + '/evidence/' + encodeURIComponent(evidenceId)),
  r4Review: (taskId, body) => call('/pems/r4/tasks/' + encodeURIComponent(taskId) + '/reviews', { method: 'POST', body }),
  r4HandoffInbox: (limit=50) => call(withQuery('/pems/r4/handoffs/inbox',{limit})),
  r4Handoffs: (taskId,page=1,limit=25) => call(withQuery('/pems/r4/tasks/'+encodeURIComponent(taskId)+'/handoffs',{page,limit})),
  r4HandoffPeople: (taskId,search='',limit=50) => call(withQuery('/pems/r4/tasks/'+encodeURIComponent(taskId)+'/eligible-people',{search,limit})),
  r4RequestHandoff: (taskId,body) => call('/pems/r4/tasks/'+encodeURIComponent(taskId)+'/handoffs',{method:'POST',body}),
  r4TransitionHandoff: (handoffId,body) => call('/pems/r4/handoffs/'+encodeURIComponent(handoffId)+'/transitions',{method:'POST',body}),
  r4CalendarStatus: () => call('/pems/r4/calendars/status'),
  r4Calendars: (page=1,limit=25) => call(withQuery('/pems/r4/calendars',{page,limit})),
  r4Calendar: id => call('/pems/r4/calendars/'+encodeURIComponent(id)),
  r4CalendarVersions: (id,page=1,limit=25) => call(withQuery('/pems/r4/calendars/'+encodeURIComponent(id)+'/versions',{page,limit})),
  r4CalendarCreate: body => call('/pems/r4/calendars',{method:'POST',body}),
  r4CalendarRevise: (id,body) => call('/pems/r4/calendars/'+encodeURIComponent(id),{method:'PUT',body}),
  r4CalendarPreview: body => call('/pems/r4/calendars/preview',{method:'POST',body}),
  canonicalStatus: (options = {}) => call(`${corePath}/status`, options),
  canonicalProfiles: (options = {}) => call(`${corePath}/profiles`, options),
  canonicalOptions: (filters = {}, options = {}) => call(withQuery(`${corePath}/options`, filters), options),
  canonicalTemplate: (templateId, { versionId, ...options } = {}) => call(withQuery(`${corePath}/templates/${encodeURIComponent(templateId)}`, { versionId }), options),
  canonicalVersions: (filters = {}, options = {}) => call(withQuery(`${corePath}/versions`, filters), options),
  canonicalVersion: (templateId, versionId, options = {}) => call(canonicalVersionPath(templateId, versionId), options),
  canonicalSource: (templateId, versionId, options = {}) => call(`${canonicalVersionPath(templateId, versionId)}/source`, options),
  canonicalValidate: (definition, options = {}) => call(`${corePath}/validate`, { ...options, method: 'POST', body: { definition } }),
  canonicalCreateDraft: body => call(`${corePath}/drafts`, { method: 'POST', body }),
  canonicalUpdateDraft: (templateId, versionId, body) => call(canonicalVersionPath(templateId, versionId), { method: 'PUT', body }),
  masterTemplatePreview: (options={}) => call(`${corePath}/master/preview`,options),
  prepareMasterTemplates: body=>call(`${corePath}/master/prepare`,{method:'POST',body}),
  canonicalImportPreview: (file, profileMappings, options = {}) => callForm(`${corePath}/imports/preview`, importForm(file, { profileMappings }), options),
  canonicalImportCommit: (file, fields) => callForm(`${corePath}/imports/commit`, importForm(file, fields)),
  canonicalImport: (importId, options = {}) => call(`${corePath}/imports/${encodeURIComponent(importId)}`, options),
  oversightStatus: mode => call(withQuery(oversightPath + '/status', { mode })),
  oversightEvents: (mode, filters = {}, options = {}) => call(withQuery(oversightPath + '/events', { ...filters, mode }), { signal: options.signal }),
  oversightTasks: (mode, filters = {}) => call(withQuery(oversightPath + '/tasks', { ...filters, mode })),
  oversightTask: (mode, id) => call(withQuery(oversightPath + '/tasks/' + encodeURIComponent(id), { mode })),
  oversightReviewHistory: (mode, id, filters = {}) => call(withQuery(oversightPath + '/tasks/' + encodeURIComponent(id) + '/review-history', { ...filters, mode })),
  oversightSubmissionItems: (mode, id, filters = {}) => call(withQuery(oversightPath + '/tasks/' + encodeURIComponent(id) + '/submission-items', { ...filters, mode })),
  oversightEvidence: (mode, id, evidenceId) => callDownload(withQuery(oversightPath + '/tasks/' + encodeURIComponent(id) + '/evidence/' + encodeURIComponent(evidenceId), { mode })),
  reviewDecision: (id, body) => call(oversightPath + '/tasks/' + encodeURIComponent(id) + '/decisions', { method: 'POST', body }),
  employeeWorkspaceStatus:()=>call('/pems/replacement/employee/status'),
  employeeWorkspaceEvents:(filters = {}, options = {})=>call(withQuery('/pems/replacement/employee/events', filters), { signal: options.signal }),
  employeeWorkspaceTasks:(page=1,limit=25)=>call('/pems/replacement/employee/tasks?'+new URLSearchParams({page,limit})),
  employeeWorkspaceTask:id=>call('/pems/replacement/employee/tasks/'+encodeURIComponent(id)),
  employeeReviewHistory:(id,filters={})=>call(withQuery('/pems/replacement/employee/tasks/'+encodeURIComponent(id)+'/review-history',filters)),
  employeeBuyBox:(id,filters={})=>call('/pems/replacement/employee/tasks/'+encodeURIComponent(id)+'/buy-box?'+new URLSearchParams(filters)),
  employeeBuyBoxHistory:(id,itemId)=>call('/pems/replacement/employee/tasks/'+encodeURIComponent(id)+'/buy-box/items/'+encodeURIComponent(itemId)+'/history'),
  employeeWorkspaceCommand:(id,body)=>call('/pems/replacement/employee/tasks/'+encodeURIComponent(id)+'/commands',{method:'POST',body}),
  employeeWorkspaceEvidence:(id,evidenceId)=>callDownload('/pems/replacement/employee/tasks/'+encodeURIComponent(id)+'/evidence/'+encodeURIComponent(evidenceId)),
  studioStatus:()=>call(studioPath+'/status'),
  studioVersions:(page=1,limit=20,templateId)=>call(withQuery(studioPath+'/versions',{page,limit,templateId})),
  studioVersion:(templateId,versionId)=>call(versionPath(templateId,versionId)),
  studioPreview:definition=>call(studioPath+'/preview',{method:'POST',body:{definition}}),
  studioCreateDraft:(definition,templateId)=>call(studioPath+'/drafts',{method:'POST',body:{definition,...(templateId?{templateId}:{})}}),
  studioSaveDraft:(templateId,versionId,expectedRevision,definition)=>call(versionPath(templateId,versionId),{method:'PUT',body:{expectedRevision,definition}}),
  studioPublish:(templateId,versionId,expectedRevision)=>call(versionPath(templateId,versionId)+'/publish',{method:'POST',body:{expectedRevision}}),
  studioRelease:(templateId,versionId,body)=>call(versionPath(templateId,versionId)+'/release',{method:'POST',body}),

  // ── Templates ──
  getTemplates: async (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return call(`/pems/templates${q ? `?${q}` : ''}`);
  },

  getTemplateById: async (id) => call(`/pems/templates/${id}`),

  getTemplateDetail: async (id) => call(`/pems/templates/${id}/detail`),

  getTemplateSummary: async (params = {}) => call(withQuery('/pems/templates/summary', params)),

  getFilterOptions: async () => call(`/pems/templates/filters`),

  createTemplate: async (data) => call(`/pems/templates`, { method: 'POST', body: data }),

  updateTemplate: async (id, data) => call(`/pems/templates/${id}`, { method: 'PUT', body: data }),

  deleteTemplate: async (id) => call(`/pems/templates/${id}`, { method: 'DELETE' }),

  validateTemplate: async (data) => call(`/pems/templates/validate`, { method: 'POST', body: data }),

  saveTemplateConfig: async (id, data) => call(`/pems/templates/config/${id}`, { method: 'PUT', body: data }),

  upsertAssignmentRules: async (templateId, data) =>
    call(`/pems/templates/${templateId}/assignment-rules`, { method: 'PUT', body: data }),

  // ── Task Instances ──
  getInstances: async (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return call(`/pems/instances${q ? `?${q}` : ''}`);
  },

  getInstanceById: async (id) => call(`/pems/instances/${id}`),

  createInstance: async (data) => call(`/pems/instances`, { method: 'POST', body: data }),

  transitionStatus: async (id, toStatus, remarks) =>
    call(`/pems/instances/${id}/transition`, { method: 'POST', body: { toStatus, details: remarks } }),

  bulkTransition: async (data, toStatus, remarks) => call('/pems/instances/bulk/transition', { method: 'POST', body: Array.isArray(data) ? { ids: data, toStatus, remarks } : data }),

  addComment: async (id, text) =>
    call(`/pems/instances/${id}/comments`, { method: 'POST', body: { text } }),

  verifyFix: async (id) => call(`/pems/instances/${id}/verify-fix`, { method: 'POST' }),

  updateAchievement: async (id, data) =>
    call(`/pems/instances/${id}/achievement`, { method: 'PUT', body: data }),

  setBrandCheck: async (taskId, brandId, completed) =>
    call(`/pems/instances/${taskId}/brands/${brandId || 'all'}`, {
      method: 'PUT',
      body: { completed },
    }),

  getInstanceAsins: async (id) => call(`/pems/instances/${id}/asins`),

  updateAsinRemarks: async (id, asinId, data) =>
    call(`/pems/instances/${id}/asins/${asinId}/remarks`, { method: 'POST', body: data }),

  resolveAsin: async (id, asinId, data) =>
    call(`/pems/instances/${id}/asins/${asinId}/resolve`, { method: 'POST', body: data }),

  // ── Sub Tasks & Activities ──
  completeSubTask: async (stId) =>
    call(`/pems/subtasks/${stId}/complete`, { method: 'POST' }),

  completeActivity: async (actId) =>
    call(`/pems/activities/${actId}/complete`, { method: 'POST' }),

  // ── Evidence ──
  uploadEvidence: async (data) =>
    call(`/pems/evidence`, { method: 'POST', body: data }),

  // V2 workflow contract. Types and validators are server-authoritative.
  validateWorkflowV2: async (workflow) =>
    call('/pems/templates/workflow/validate', { method: 'POST', body: { workflow } }),

  getWorkflowExecution: async (taskInstanceId) =>
    call(`/pems/instances/${taskInstanceId}/workflow`),

  saveWorkflowActivityOutput: async (taskInstanceId, activityId, output, expectedRevision) =>
    call(`/pems/instances/${taskInstanceId}/activities/${activityId}/output`,
      { method: 'PUT', body: { output, expectedRevision } }),

  // ── OOS (task-bound) ──
  getTaskView: async (taskInstanceId) =>
    call(`/pems/instances/${taskInstanceId}/view`),

  getOosContext: async (taskInstanceId, runId) =>
    call(`/pems/instances/${taskInstanceId}/oos/context?runId=${runId}`),

  getOosRuns: async (taskInstanceId, sellerId) =>
    call(`/pems/instances/${taskInstanceId}/oos/sellers/${sellerId}/runs`),

  createOosRun: async (taskInstanceId, sellerId, data) =>
    call(`/pems/instances/${taskInstanceId}/oos/sellers/${sellerId}/runs`, { method: 'POST', body: data }),

  uploadOosFile: async (taskInstanceId, runId, formData) =>
    callForm(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/files`, formData),

  getOosUploads: async (taskInstanceId, runId) =>
    call(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/files`),

  downloadOosImport: async (taskInstanceId, importId) =>
    callDownload(`/pems/instances/${taskInstanceId}/oos/imports/${importId}/download`),

  reconcileOosRun: async (taskInstanceId, runId) =>
    call(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/reconcile`, { method: 'POST' }),

  uploadInventory: async (taskInstanceId, runId, vendorCentralFile, brandCentralFile) => {
    const formData = new FormData();
    if (vendorCentralFile) formData.append('vendorCentralFile', vendorCentralFile);
    if (brandCentralFile) formData.append('brandCentralFile', brandCentralFile);
    return callForm(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/inventory-upload`, formData);
  },

  getAffectedAsins: async (taskInstanceId, runId, params = {}) => {
    const q = new URLSearchParams({ ...params, runId }).toString();
    return call(`/pems/instances/${taskInstanceId}/oos/affected-asins?${q}`);
  },

  getAffectedAsinSummary: async (taskInstanceId, runId) =>
    call(`/pems/instances/${taskInstanceId}/oos/affected-asins/summary?runId=${runId}`),

  getAffectedAsinDetail: async (taskInstanceId, caseId) =>
    call(`/pems/instances/${taskInstanceId}/oos/affected-asins/${caseId}`),

  requestResync: async (taskInstanceId, runId, caseId, data) =>
    call(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/resync/${caseId}`, { method: 'POST', body: data }),

  getResyncStatus: async (taskInstanceId, runId, caseId) =>
    call(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/resync/${caseId}`),

  verifyResync: async (taskInstanceId, runId, caseId) =>
    call(`/pems/instances/${taskInstanceId}/oos/runs/${runId}/resync/${caseId}/verify`, { method: 'POST' }),

  resolveIncident: async (taskInstanceId, caseId, data) =>
    call(`/pems/instances/${taskInstanceId}/oos/incidents/${caseId}/resolve`, { method: 'POST', body: data }),

  updateIncident: async (taskInstanceId, caseId, data) =>
    call(`/pems/instances/${taskInstanceId}/oos/incidents/${caseId}`, { method: 'PATCH', body: data }),

  buildExport: async (taskInstanceId, runId) =>
    call(`/pems/instances/${taskInstanceId}/oos/exports`, { method: 'POST', body: { runId } }),

  downloadExport: async (taskInstanceId, exportId) =>
    callDownload(`/pems/instances/${taskInstanceId}/oos/exports/${exportId}/download`),

  listExports: async (taskInstanceId) =>
    call(`/pems/instances/${taskInstanceId}/oos/exports`),

  submitOos: async (taskInstanceId, body) =>
    call(`/pems/instances/${taskInstanceId}/oos/submit`, { method: 'POST', body }),

  reviewOos: async (taskInstanceId, body) =>
    call(`/pems/instances/${taskInstanceId}/oos/review`, { method: 'POST', body }),

  // ── Reviews ──
  submitReview: async (data) =>
    call('/pems/reviews', { method: 'POST', body: data }),

  bulkReview: async (data) =>
    call('/pems/reviews/bulk', { method: 'POST', body: data }),

  getReviewStats: async () => call('/pems/reviews/stats'),

  // ── My Day & Dashboard ──
  getMyDay: async userId => call(withQuery('/pems/my-day', { userId })),

  getDashboardKPIs: async () => call('/pems/dashboard/kpis'),

  getDashboardSummary: async (params = {}) => call(withQuery('/pems/dashboard/summary', params)),

  getDepartmentPerformance: (params = {}) => call(withQuery('/pems/dashboard/department-performance', params)),
  getSellerPerformance: (params = {}) => call(withQuery('/pems/dashboard/seller-performance', params)),
  getBrandManagerPerformance: (params = {}) => call(withQuery('/pems/dashboard/brand-manager-performance', params)),
  getReviewerPerformance: (params = {}) => call(withQuery('/pems/dashboard/reviewer-performance', params)),

  getLiveTasks: async (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return call(`/pems/dashboard/live-tasks${q ? `?${q}` : ''}`);
  },

  getActivityFeed: async () => call('/pems/dashboard/activity-feed'),

  getAutomationStats: async (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return call(`/pems/automation-stats${q ? `?${q}` : ''}`);
  },

  // ── Sellers & Users ──
  getSellers: (params = {}, options = {}) => call(withQuery('/pems/sellers',params),options),
  taskSellerSeed: () => call(withQuery('/pems/sellers',cleanTasksWorkspace?{page:1,limit:50}:{})),

  getBrandManagers: async (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return call(`/pems/brand-managers${q ? `?${q}` : ''}`);
  },

  getReviewers: async (params = {}) => call(withQuery('/pems/reviewers', params)),

  // ── Daily Routine ──
  importDailyOps: async (data) => call('/pems/routine/import', { method: 'POST', body: data }),

  generateRoutineToday: async () => call('/pems/routine/generate', { method: 'POST' }),
};

export default tasksApi;
