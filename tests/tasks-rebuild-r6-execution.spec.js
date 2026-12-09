import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';

const actors={
 employee:{Id:'worker',_id:'worker',firstName:'Assigned',lastName:'BM',
  role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']},
 reviewer:{Id:'reviewer',_id:'reviewer',firstName:'Independent',lastName:'Reviewer',
  role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']},
 manager:{Id:'admin',_id:'admin',firstName:'Operations',lastName:'Admin',
  role:{name:'super_admin'},permissions:['tasks_view','tasks_manage','tasks_execute','tasks_approve']}
};
const baseTask=()=>({id:'r6-task',title:'OOS Monitoring & Replenishment',
 status:'ASSIGNED',revision:1,reviewStatus:'NOT_REVIEWED',
 assignedTo:'worker',reviewerId:'reviewer',versionId:'v6',
 dueAtUtc:'2026-12-15T09:00:00.000Z'});
const baseItem=()=>({id:'item1',sellerId:'s1',marketplace:'amazon.in',
 asin:'B000000001',incidentId:'old-incident',legacyStatus:'OPEN',
 legacyEtaDate:null,legacyFollowUpDate:null,brand:'Brand A'});
async function setup(page,role='employee',{enabled=true,reconciliationEnabled=false,routine=false,unresolved=false}={}){
 const actor=actors[role],state={
  task:baseTask(),item:routine?null:baseItem(),submitted:null,reviews:[],calls:[],monitoring:null,monitoringNote:null,
  verification:null,escalations:[],reconciliationItems:[],reconciliationReviews:[]
 };
 await page.addInitScript(user=>{
  localStorage.setItem('authToken','synthetic-r6');
  localStorage.setItem('user',JSON.stringify(user));
  localStorage.setItem('retailops_onboarding_complete','true');
  sessionStorage.setItem('landing.myday','1');
 },actor);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname,method=req.method();
  const payload=method==='GET'?null:req.postDataJSON();
  state.calls.push({path:p,method,payload});
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',
    body:JSON.stringify({success:status<400,data})});
  if(p==='/api/auth/me')return send(actor);
  if(p==='/api/pems/r6/reconciliation/status')return send({
    enabled:reconciliationEnabled,liveProviderCertified:false,automatedLegacyClosure:false
  });
  if(p==='/api/pems/r6/reconciliation/tasks/r6-task/preview'&&method==='GET')
    return send({taskId:'r6-task',taskRevision:state.task.revision,
      items:state.reconciliationItems,pagination:{page:1,limit:20,
        total:state.reconciliationItems.length},
      pageSummary:{evidenceMatched:state.reconciliationItems.filter(x=>x.evidenceMatched).length,
        conflictingHistory:state.reconciliationItems.filter(x=>x.status==='HOLD').length,
        missingR6Proof:0,held:state.reconciliationItems.filter(x=>!x.evidenceMatched).length},
      liveProviderCertified:false,automatedLegacyClosure:false});
  if(p==='/api/pems/r6/reconciliation/tasks/r6-task/preflight'&&method==='GET')
    return send({taskId:'r6-task',currentRevision:state.task.revision,
      reportHash:'c'.repeat(64),cutoverReady:false,liveProviderCertified:false,
      summary:{evidenceMatched:state.reconciliationItems.filter(i=>i.evidenceMatched).length,
        held:state.reconciliationItems.filter(i=>!i.evidenceMatched).length,
        acknowledged:state.reconciliationReviews.length,legacyOpen:1,legacyClosed:0},
      blockerCounts:{LIVE_PROVIDER_CERTIFICATION_REQUIRED:1},
      sellerSummary:[{sellerId:'s1',total:1,matched:1,held:0}],
      advice:'Dry-run report. No approved live provider or automatic legacy closure.'});
  if(p==='/api/pems/r6/reconciliation/tasks/r6-task/reviews'&&method==='POST'){
    state.reconciliationReviews.push(payload);
    state.reconciliationItems=state.reconciliationItems.map(x=>({
      ...x,latestReview:{decision:payload.review.decision}
    }));
    return send({id:'review-record',itemId:payload.review.itemId,
      decision:payload.review.decision,legacyClosed:false,providerCertified:false});
  }
  if(p==='/api/tasks-workspace/r6/oos-work/status')return send({
    enabled,profileKey:'OOS_REPLENISHMENT',automaticRecoveryAvailable:false,
    admissionReady:enabled});
  if(p==='/api/tasks-workspace/r6/oos-work/escalations'&&method==='GET')return send({
    enabled:true,escalations:state.escalations,
    pagination:{page:1,limit:25,hasMore:false}
  });
  if(p==='/api/tasks-workspace/r6/oos-work/tasks'&&method==='GET')return send({
    tasks:role==='employee'||role==='manager'||
      (role==='reviewer'&&['SUBMITTED','APPROVED'].includes(state.task.status))?[state.task]:[],
    pagination:{page:1,limit:25,hasMore:false}
  });
  if(p==='/api/tasks-workspace/r6/oos-work/tasks/r6-task'&&method==='GET')return send({
    task:state.task,sellers:[{id:'s1',marketplace:'amazon.in'}],
    items:state.item?[state.item]:[],pagination:{page:1,limit:50,total:state.item?1:0},
    ...(routine?{monitoringMode:'ROUTINE',monitoring:state.monitoring,monitoringNote:state.monitoringNote}:{}),
    submitted:state.submitted,reviews:state.reviews,businessOutcome:'NOT_CERTIFIED',
    verification:state.verification,escalations:state.escalations,
    automatedStockRecoveryAvailable:false
  });
  if(p==='/api/tasks-workspace/r6/oos-work/tasks/r6-task/actions'&&method==='POST'){
    if(state.task.status!=='IN_PROGRESS')return send({error:'Task not active'},409);
    state.item={...state.item,disposition:payload.item.disposition,
      sourceKey:payload.item.sourceKey,note:payload.item.note};
    state.task={...state.task,revision:state.task.revision+1};
    return send({status:'IN_PROGRESS',revision:state.task.revision});
  }
  if(p==='/api/tasks-workspace/r6/oos-work/tasks/r6-task/commands'&&method==='POST'){
    const trans={ACCEPT:'ACCEPTED',START:'IN_PROGRESS',SUBMIT:'SUBMITTED',RESTART_REWORK:'IN_PROGRESS'};
    if(payload.action==='SUBMIT'&&!routine&&!state.item.disposition)return send({error:'Action required'},400);
    if(routine&&payload.action==='START'){
      const totals={eligible:12,reportedOos:0,unresolved:unresolved?2:0,unlinkedOos:0,openIncidents:0,assignedHere:0,assignedElsewhere:0,unassignedIncidents:0};
      state.monitoring={capturedAtUtc:'2026-12-09T06:30:00Z',state:unresolved?'FOLLOW_UP_REQUIRED':'NO_REPORTED_ISSUES',requiresNote:unresolved,totals,sellers:[{sellerId:'s1',sellerName:'Synthetic seller',...totals}],sample:[],sampleLimit:100};
    }
    if(routine&&payload.action==='SUBMIT'){
      if(!state.monitoring||unresolved&&String(payload.monitoringNote||'').trim().length<8)return send({error:'Follow-up note required'},400);
      state.monitoringNote=payload.monitoringNote||null;
    }
    state.task={...state.task,status:trans[payload.action],revision:state.task.revision+1};
    if(payload.action==='SUBMIT')state.submitted={id:'submission1',revision:state.task.revision};
    return send({status:state.task.status,revision:state.task.revision,
      submissionId:state.submitted?.id,businessOutcome:'NOT_CERTIFIED'});
  }
  if(p==='/api/tasks-workspace/r6/oos-work/tasks/r6-task/reviews'&&method==='POST'){
    state.task={...state.task,status:payload.decision==='APPROVE_WORK'?'APPROVED':'REWORK',
      revision:state.task.revision+1};
    state.reviews=[{id:'review1',decision:payload.decision,feedback:payload.feedback,
      createdAtUtc:'2026-12-02T12:00:00.000Z'}];
    return send({status:state.task.status,revision:state.task.revision,businessOutcome:'NOT_CERTIFIED'});
  }
  if(p==='/api/tasks-workspace/core/versions')return send({versions:[{
    id:'v6',templateId:'t6',name:'Reviewed DLY-004',version:1,
    profileKey:'OOS_REPLENISHMENT',status:'PUBLISHED',revision:1,
    readiness:{policyComplete:true,missingPolicy:[]}
  }]});
  if(p==='/api/tasks-workspace/core/templates/t6/versions/v6')return send({
    definition:{policy:{assignment:{assigneeIds:['worker']},review:{reviewerId:'reviewer'}}}
  });
  if(p==='/api/tasks-workspace/r6/oos-work/templates/v6/policy')return send({
    versionId:'v6',status:'PUBLISHED',config:{marketplace:'amazon.in'}
  });
  if(p==='/api/tasks-workspace/core/options')return send({users:[
    {id:'worker',name:'Assigned BM',canExecute:true,canReview:false},
    {id:'reviewer',name:'Independent reviewer',canExecute:false,canReview:true}
  ]});
  if(p==='/api/tasks-workspace/sellers')return send({sellers:[
    {Id:'s1',Name:'Assigned seller',Marketplace:'amazon.in'},
    {Id:'s2',Name:'Other seller',Marketplace:'amazon.in'}
  ],pagination:{page:1,limit:50,total:2,hasMore:false}});
  if(p==='/api/tasks-workspace/r6/oos-work/assignments'&&method==='POST')
    return send({id:'new-task',revision:1,status:'ASSIGNED'});
  if(p==='/api/pems/my-day')return send({actionable:[],waiting:[],doneToday:[],reviews:[]});
  if(p==='/api/pems/replacement/employee/status')return send({enabled:false});
  if(p==='/api/pems/replacement/oversight/status')return send({enabled:false});
  if(p==='/api/tasks-workspace/r4/status')return send({enabled:false});
  if(p==='/api/tasks-workspace/r5/buy-box/status')return send({enabled:false});
  return send([]);
 });
 await registerTaskDetailFixture(page,{getTask:()=>state.task,profileKey:"OOS_REPLENISHMENT",sourceTaskId:"DLY-004",mode:role==='reviewer'?'review':role==='manager'?'management':'employee',enabled:enabled});
 return state;
}
test('employee records scoped action and submits without fabricating recovery',async({page})=>{
 const state=await setup(page,'employee');
 await page.goto('/tasks/oos-replenishment?mode=employee');
 await expect(page.getByRole('heading',{name:'OOS monitoring and replenishment'})).toBeVisible();
 await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
 await expect(page.getByTestId('r6-task-frame')).toBeVisible();
 await expect(page.getByText('Business recovery is not certified')).toBeVisible();
 await page.getByRole('button',{name:'Accept work'}).click();
 await page.getByRole('button',{name:'Start investigations'}).click();
 await page.getByRole('button',{name:'B000000001'}).click();
 await page.getByPlaceholder('Record exactly what was checked, found or requested')
   .fill('Current inventory is unavailable and seller will follow up on stock.');
 await page.getByRole('button',{name:'Record OOS action'}).click();
 await expect(page.getByText('WAITING FOR STOCK',{exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Submit monitored incidents'}).click();
 await expect(page.getByTestId('r6-task-frame').getByText('SUBMITTED',{exact:true})).toBeVisible();
 const apiActions=state.calls.filter(c=>c.method==='POST'&&c.path.includes('/oos-work/'));
 expect(apiActions.some(c=>c.payload?.item?.verified===true||
   c.payload?.proof||c.payload?.item?.businessOutcome)).toBe(false);
 expect(state.task.status).toBe('SUBMITTED');
});
test('reviewer accepts investigation separately from actual OOS recovery',async({page})=>{
 const state=await setup(page,'reviewer');
 state.task.status='SUBMITTED';state.submitted={id:'submission1'};
 await page.goto('/tasks/oos-replenishment?mode=review');
 await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
 await expect(page.getByText('Business recovery is not certified')).toBeVisible();
 await page.getByRole('button',{name:'Accept investigation'}).click();
 await expect(page.getByTestId('r6-task-frame').getByText('APPROVED',{exact:true})).toBeVisible();
 expect(state.item.legacyStatus).toBe('OPEN');
 expect(state.task.status).toBe('APPROVED');
});
test('manager can assign a reviewed published OOS profile to explicit seller and employee',async({page})=>{
 const state=await setup(page,'manager');
 await page.goto('/tasks/oos-replenishment?mode=management');
 await expect(page.getByText('Reviewed OOS template and assignments')).toBeVisible();
 await page.getByText('Canonical OOS template version').locator('..').locator('.ant-select').click();
 await page.getByText('Reviewed DLY-004 v1 (PUBLISHED)').click();
 await expect(page.getByText('Assign real unresolved OOS incidents')).toBeVisible();
 await page.locator('label.r6-field').filter({hasText:/^Assigned employee/}).locator('.ant-select').click();
 await page.getByText('Assigned BM').last().click();
 await page.locator('label.r6-field').filter({hasText:/^Seller scope/}).locator('.ant-select').click();
 await page.getByText('Assigned seller (s1)').last().click();
 await page.locator('input[type="datetime-local"]').fill('2026-12-15T10:00');
 await page.getByRole('button',{name:'Assign exact OOS incident portfolio'}).click();
 const write=state.calls.find(c=>c.path==='/api/tasks-workspace/r6/oos-work/assignments'&&c.method==='POST');
 expect(write?.payload).toMatchObject({versionId:'v6',assigneeId:'worker',
   reviewerId:'reviewer',sellerIds:['s1']});
});
test('disabled production gate refuses to expose canonical OOS workspace',async({page})=>{
 await setup(page,'employee',{enabled:false});
 await page.goto('/tasks/oos-replenishment?mode=employee');
 await expect(page.getByText('Canonical OOS execution is disabled')).toBeVisible();
 await expect(page.getByTestId('r6-task-list')).toHaveCount(0);
});
test('OOS work remains readable on 390px portrait with a horizontally scrollable ASIN table',async({page})=>{
 await setup(page,'employee');
 await page.setViewportSize({width:390,height:844});
 await page.goto('/tasks/oos-replenishment?mode=employee');
 await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
 await expect(page.getByTestId('r6-task-frame')).toBeVisible();
 await expect(page.getByRole('button',{name:'B000000001'})).toBeVisible();
 const wrap=page.locator('.ant-table-content').first();
 await expect(wrap).toBeVisible();
});

test('system verification diagnostics and escalations are visible while the linked legacy OOS incident remains open',async({page})=>{
 const state=await setup(page,'employee');
 state.verification={enabled:true,liveProviderCertified:false,summary:{
   total:1,verified:0,pending:0,escalated:1
 }};
 state.item={...state.item,verificationState:'ESCALATED',outcome:'ESCALATED',
   verificationAttempts:3,verificationDiagnostic:'NO_APPROVED_STOCK_PROVIDER',
   nextVerificationAtUtc:null};
 state.escalations=[{
   id:'escalation-1',itemId:'item1',submissionId:'submission1',
   reason:'VERIFICATION_UNAVAILABLE',reviewerId:'reviewer',
   fallbackQueue:'OPERATIONS_ESCALATION',createdAtUtc:'2026-12-03T09:00:00.000Z'
 }];
 await page.goto('/tasks/oos-replenishment?mode=employee');
 await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
 const panel=page.getByTestId('r6-task-frame');
 await expect(panel.getByTestId('r6-verification-summary')).toBeVisible();
 await expect(panel.getByText('Durable verification is enabled, but no certified live stock adapter is installed')).toBeVisible();
 await expect(panel.getByText('NO APPROVED STOCK PROVIDER')).toBeVisible();
 const escalations=panel.getByTestId('r6-escalations');
 await expect(escalations.getByText('VERIFICATION UNAVAILABLE')).toBeVisible();
 await expect(escalations.getByText(/OPERATIONS_ESCALATION/)).toBeVisible();
 await expect(panel.getByText('OPEN',{exact:true})).toBeVisible();
 expect(state.calls.filter(c=>c.method==='POST'&&c.path.includes('verification'))).toHaveLength(0);
 await page.setViewportSize({width:390,height:844});
 await expect(escalations).toBeVisible();
});

test('independent reviewer sees the routed stock verification escalation without a global task scan',async({page})=>{
 const state=await setup(page,'reviewer');
 state.task.status='SUBMITTED';state.submitted={id:'submission1'};
 state.escalations=[{
   id:'escalation-1',taskId:'r6-task',itemId:'item1',
   sellerId:'s1',asin:'B000000001',incidentId:'old-incident',
   reason:'VERIFICATION_UNAVAILABLE',reviewerId:'reviewer',
   fallbackQueue:'OPERATIONS_ESCALATION'
 }];
 await page.goto('/tasks/oos-replenishment?mode=review');
 const inbox=page.getByTestId('r6-escalation-inbox');
 await expect(inbox).toBeVisible();
 await expect(inbox.getByText('B000000001')).toBeVisible();
 await inbox.getByRole('button',{name:'Open task'}).click();
 await expect(page.getByTestId('r6-task-frame')).toBeVisible();
 expect(state.calls.some(c=>c.path==='/api/tasks-workspace/r6/oos-work/escalations'&&c.method==='GET')).toBe(true);
});

test('R6.4 independent reviewer acknowledges matching source evidence without closing the OOS incident',async({page})=>{
  const state=await setup(page,'reviewer',{reconciliationEnabled:true});
  state.task.status='SUBMITTED';state.submitted={id:'sub1'};
  state.reconciliationItems=[{
    itemId:'item1',sellerId:'s1',marketplace:'amazon.in',incidentId:'old-incident',
    asin:'B000000001',status:'EVIDENCE_MATCHED',evidenceMatched:true,
    allowLegacyClosure:false,snapshotHash:'a'.repeat(64),
    blockers:['LIVE_PROVIDER_CERTIFICATION_REQUIRED'],
    legacySignal:{category:'OUT_OF_STOCK',source:'BRAND_CENTRAL'},
    proofObservedAtUtc:'2026-12-03T08:01:00.000Z',latestReview:null
  }];
  await page.goto('/tasks/oos-replenishment?mode=review');
  await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
  const panel=page.getByTestId('r6-reconciliation');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('This is an evidence review, not live stock certification or legacy incident closure')).toBeVisible();
  await expect(panel.getByText('EVIDENCE MATCHED').first()).toBeVisible();
  await panel.getByRole('button',{name:'Review',exact:true}).click();
  await expect(page.getByText('Legacy case remains unchanged after every review decision.')).toBeVisible();
  await page.getByPlaceholder('Record exactly why this evidence is acceptable or requires rechecking')
    .fill('I checked the exact seller, ASIN and old incident against the pinned provider record.');
  await page.getByRole('button',{name:'Record review without closing incident'}).click();
  const write=state.calls.find(c=>c.path==='/api/pems/r6/reconciliation/tasks/r6-task/reviews'&&c.method==='POST');
  expect(write?.payload).toMatchObject({
    expectedRevision:1,review:{itemId:'item1',snapshotHash:'a'.repeat(64),
      decision:'ACKNOWLEDGED'}
  });
  expect(write.payload).not.toHaveProperty('closeIncident');
  expect(write.payload).not.toHaveProperty('proof');
  expect(state.item.legacyStatus).toBe('OPEN');
  await page.setViewportSize({width:390,height:844});
  await expect(panel).toBeVisible();
});
test('R6.4 newer contradictory stock source is held and cannot be acknowledged',async({page})=>{
  const state=await setup(page,'reviewer',{reconciliationEnabled:true});
  state.task.status='APPROVED';
  state.reconciliationItems=[{
    itemId:'item1',sellerId:'s1',marketplace:'amazon.in',incidentId:'old-incident',
    asin:'B000000001',status:'HOLD',evidenceMatched:false,
    allowLegacyClosure:false,snapshotHash:'b'.repeat(64),
    blockers:['NEWER_LEGACY_OUT_OF_STOCK','LIVE_PROVIDER_CERTIFICATION_REQUIRED'],
    legacySignal:{category:'OUT_OF_STOCK',source:'BRAND_CENTRAL'},
    proofObservedAtUtc:'2026-12-03T08:01:00.000Z',latestReview:null
  }];
  await page.goto('/tasks/oos-replenishment?mode=review');
  await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
  const panel=page.getByTestId('r6-reconciliation');
  await expect(panel.getByText('NEWER LEGACY OUT OF STOCK')).toBeVisible();
  await panel.getByRole('button',{name:'Review',exact:true}).click();
  const drawer=page.getByRole('dialog',{name:'Independent reconciliation review'});
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Current source evidence has unresolved blockers')).toBeVisible();
  expect(state.reconciliationReviews).toHaveLength(0);
});
test('reviewer can inspect task-wide cutover dry run without issuing legacy case closure',async({page})=>{
  const state=await setup(page,'reviewer',{reconciliationEnabled:true});
  state.task.status='SUBMITTED';state.submitted={id:'sub1'};
  state.reconciliationItems=[{
    itemId:'item1',sellerId:'s1',marketplace:'amazon.in',
    incidentId:'old-incident',asin:'B000000001',status:'EVIDENCE_MATCHED',
    evidenceMatched:true,allowLegacyClosure:false,snapshotHash:'a'.repeat(64),
    blockers:['LIVE_PROVIDER_CERTIFICATION_REQUIRED'],
    legacySignal:{category:'OUT_OF_STOCK',source:'BRAND_CENTRAL'},
    proofObservedAtUtc:'2026-12-03T08:01:00.000Z'
  }];
  await page.goto('/tasks/oos-replenishment?mode=review');
  await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
  const panel=page.getByTestId('r6-reconciliation');
  await panel.getByRole('button',{name:'Cutover dry run'}).click();
  const report=page.getByTestId('r6-cutover-report');
  await expect(report).toBeVisible();
  await expect(report.getByText('Not authorized for live cutover')).toBeVisible();
  await expect(report.getByText('LIVE PROVIDER CERTIFICATION REQUIRED')).toBeVisible();
  await expect(report.getByText('s1',{exact:true})).toBeVisible();
  expect(state.calls.some(c=>c.path==='/api/pems/r6/reconciliation/tasks/r6-task/preflight'
    &&c.method==='GET')).toBe(true);
  expect(state.calls.some(c=>c.path.includes('/incidents/')&&c.method!=='GET')).toBe(false);
});
test('R6.4 review UI is not advertised when the reconciliation feature is off',async({page})=>{
  const state=await setup(page,'reviewer',{reconciliationEnabled:false});
  state.task.status='SUBMITTED';state.submitted={id:'sub1'};
  await page.goto('/tasks/oos-replenishment?mode=review');
  await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
  await expect(page.getByTestId('r6-reconciliation')).toHaveCount(0);
  expect(state.calls.filter(c=>c.path.startsWith('/api/pems/r6/reconciliation/')&&c.method==='POST'))
    .toHaveLength(0);
});

test('employee reads the daily report on an OOS task without uploading inventory or certifying recovery', async ({page}) => {
 const state = await setup(page, 'employee');
 await page.route('**/api/tasks-workspace/detail/tasks/r6-task?*', route => route.fulfill({
  json: {success:true, data:{
   task:{...state.task,profileKey:'OOS_REPLENISHMENT'},mode:'employee',
   template:{id:'template-1',versionId:'v6',version:1,sourceTaskId:'DLY-004',name:state.task.title},
   sellers:[{id:'s1',name:'Assigned seller',marketplace:'amazon.in'}],
   activities:[],canUpdate:false,workflowAvailable:true,dailyInventoryAvailable:true,
  }},
 }));
 const inventoryReads = [];
 await page.route('**/api/inventory/task-context/r6-task?*', route => {
  const req = route.request(), query = new URL(req.url()).searchParams;
  inventoryReads.push([req.method(),query.get('mode'),query.get('sellerId')]);
  return route.fulfill({json:{success:true,data:{
   snapshot:{reportDate:'2026-12-05',revision:2},summary:{taskItemsOnly:true,totalRows:1,quantityDifferences:0,oneSourceRows:1,identityConflicts:0},
   rows:[{rowNumber:1,asin:'B000000001',sku:'TASK-INV-REF',brandQuantity:0,vcQuantity:null,matchStatus:'BRAND_ONLY'}],
   sellerId:'s1',page:1,pageSize:25,asOfDate:'2026-12-07',
  }}});
 });
 await page.goto('/tasks/oos-replenishment?mode=employee');
 await page.getByText('OOS Monitoring & Replenishment',{exact:true}).click();
 await page.locator('summary').filter({hasText:'Daily inventory'}).click();
 await expect(page.getByText('Report dated 2026-12-05')).toBeVisible();
 const row = page.getByRole('row').filter({hasText:'TASK-INV-REF'});
 await expect(row.getByText('0',{exact:true})).toBeVisible();
 await expect(row.getByText('Not reported',{exact:true})).toBeVisible();
 await expect(row.getByText('Brand Central only',{exact:true})).toBeVisible();
 await expect(page.getByText('Business recovery is not certified')).toBeVisible();
 expect(inventoryReads).toEqual([['GET','employee','s1']]);
 expect(state.calls.filter(c=>c.method!=='GET'&&c.path.includes('oos'))).toHaveLength(0);
});

test('routine OOS monitoring can start and submit a checked scope with zero incident rows',async({page})=>{
 const s=await setup(page,'employee',{routine:true});
 await page.goto('/tasks/oos-replenishment?mode=employee&task=r6-task');
 const work=page.getByTestId('r6-task-frame');
 await expect(work.getByText('Ready for inventory monitoring',{exact:true})).toBeVisible();
 await work.getByRole('button',{name:'Accept work',exact:true}).click();
 await work.getByRole('button',{name:'Start inventory monitoring',exact:true}).click();
 await expect(work.getByText('No OOS issues reported in the checked catalog',{exact:true})).toBeVisible();
 await work.getByRole('button',{name:'Submit monitoring report',exact:true}).click();
 await expect.poll(()=>s.task.status).toBe('SUBMITTED');
 expect(s.calls.filter(c=>c.path.endsWith('/actions')&&c.method==='POST')).toHaveLength(0);
});
test('routine OOS monitoring requires a follow-up note when stored observations are unresolved',async({page})=>{
 const s=await setup(page,'employee',{routine:true,unresolved:true});
 await page.goto('/tasks/oos-replenishment?mode=employee&task=r6-task');
 const work=page.getByTestId('r6-task-frame');
 await work.getByRole('button',{name:'Accept work',exact:true}).click();
 await work.getByRole('button',{name:'Start inventory monitoring',exact:true}).click();
 await expect(work.getByText('Inventory follow-up required',{exact:true})).toBeVisible();
 const submit=work.getByRole('button',{name:'Submit monitoring report',exact:true});
 await expect(submit).toBeDisabled();
 await work.getByRole('textbox',{name:'Monitoring follow-up plan'}).fill('Request a fresh inventory report from the seller.');
 await submit.click();
 await expect.poll(()=>s.monitoringNote).toBe('Request a fresh inventory report from the seller.');
});
