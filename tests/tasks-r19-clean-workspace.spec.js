import {test,expect} from '@playwright/test';
import {demoProfiles,workflowDemoUrl} from '../src/modules/tasks/utils/workflowDemoCatalog.mjs';
const source=[
 ['TOP_ASIN_MONITORING','DLY-001','R12','performance-monitoring'],['BUY_BOX_RECOVERY','DLY-002','R5','buy-box'],['ASP_RECONCILIATION','DLY-003','R7','asp'],['OOS_REPLENISHMENT','DLY-004','R6','oos-replenishment'],['DF_ORDER_OPERATIONS','DLY-005','R9','df-orders'],['PO_LIFECYCLE','DLY-006','R10','purchase-orders'],['SUPPORT_CASES','DLY-007','R8','support-cases'],['SELLER_COMMUNICATION','DLY-008','R8','seller-communications'],['MANAGEMENT_REQUEST','DLY-009','R4','management'],['LISTING_MANUAL','DLY-0010A','R11','listing-optimization'],['GMS_ANALYSIS','DLY-0011','R12','performance-monitoring'],['ADS_WALLET_REPORT','DLY-0012','R13','daily-business-reports'],['GMS_DAILY_REPORT','DLY-0012','R13','daily-business-reports'],['LISTING_BULK','DLY-0010B','R11','listing-optimization']
];
const finance=['gms_tracker_view','asinmanager_view','adsreport_view','targets_view','gms_tracker_export','adsreport_export'];
const users={
 employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute',...finance]},
 review:{Id:'reviewer',_id:'reviewer',firstName:'Review',lastName:'Manager',role:{name:'operational_manager'},permissions:['tasks_view','tasks_approve',...finance]},
 management:{Id:'admin',_id:'admin',firstName:'Ops',lastName:'Admin',role:{name:'admin'},permissions:['tasks_view','tasks_manage','tasks_execute','tasks_approve',...finance]}
};
const link=(p,mode,id=null)=>'/tasks/'+p[3]+'?mode='+(mode==='management'&&['R4','R5'].includes(p[2])?'manager':mode)+(id?'&task='+id:'');
function model(mode){
 const profiles=source.map(p=>({profileKey:p[0],sourceTaskId:p[1],phase:p[2],label:p[0],enabled:true,schemaReady:true,state:'CONFIGURED',source:'MANUAL_SOURCE_EVIDENCE',releaseBlocker:'Live source acceptance required',liveCertified:false,counts:{total:1,openCount:1,awaitingReview:0,approved:0,overdue:0},link:link(p,mode)}));
 return {mode,asOfUtc:'2026-12-03T12:00:00Z',runtime:{mode:'OPEN',epoch:1},profiles,counts:{total:14,openCount:14,awaitingReview:2,approved:0,overdue:3,routingRequired:0},rows:source.map((p,i)=>({id:'task-'+i,profileKey:p[0],title:'Private scoped task '+i,priority:'P2',status:mode==='review'?'SUBMITTED':'ASSIGNED',sellerCount:i===1?3:i===8?0:1,sellerName:i===1||i===8?null:'Seller '+i,teamName:i===8?'Operations team':null,assignedTo:'worker',assigneeName:'Assigned Manager',reviewerId:'reviewer',reviewerName:'Review Supervisor',dueAtUtc:'2026-12-04T12:00:00Z',overdue:false,link:link(p,mode,'task-'+i)})),pagination:{page:1,limit:25,total:14},
 actions:[{id:'action1',kind:'REPORT_DELIVERY',taskId:'task-12',profileKey:'GMS_DAILY_REPORT',sellerId:'s1',ownerId:'worker',dueAtUtc:null,state:'NOT_ATTEMPTED',label:'Approved artifact delivery',overdue:false,link:link(source[12],mode,'task-12')}],actionCounts:{total:1,overdue:0,unowned:0},actionGroups:[{kind:'REPORT_DELIVERY',total:1,overdue:0}],actionPagination:{page:1,limit:25,total:1},verification:[{phase:'R5',state:'RETRY',total:1,dueJobs:1,expiredLeases:0,staleEpoch:0}],semantics:{actionQueue:'Recorded evidence only; not independent recovery.'}};
}

import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {PROFILE_LIST}=require('../backend/services/tasks/profileRegistry.js');
// The rebuilt Tasks workspace is the only app entry, with or without a build flag.

async function mock(page,{mode='management',enabled=true,ruleAccess=false,permissionList=null}={}){
 const actor={...users[mode],permissions:permissionList||(ruleAccess?[...users[mode].permissions,'rules_view','rules_manage']:users[mode].permissions)};
 const s={calls:[],revoked:false,stops:[],stopped:false};
 const version={id:'r4-v',templateId:'r4-template',name:'Reviewed management SOP',version:1,status:'PUBLISHED',profileKey:'MANAGEMENT_REQUEST',priority:'P2',revision:1,readiness:{policyComplete:true,missingPolicy:[]}};
 const plan={id:'plan-1',profileKey:'MANAGEMENT_REQUEST',assigneeId:'worker',state:'ACTIVE',revision:1,pending:1,linked:0,blocked:0,missed:0,deferred:0,nextAtUtc:'2026-12-04T06:00:00Z'};
 await page.addInitScript(actor=>{localStorage.setItem('authToken','r19-browser-contract');localStorage.setItem('user',JSON.stringify(actor));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},actor);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname,q=Object.fromEntries(url.searchParams);
  s.calls.push({p,method:req.method(),query:q});
  const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data,error:status===403?'Current seller permission revoked':status===503?'Command outcome unconfirmed':undefined})});
  if(p==='/api/auth/me')return send(actor);
  if(p==='/api/tasks-workspace/r14/operations/status')return send({enabled,canManage:mode==='management',canReview:mode!=='employee'});
  if(p==='/api/tasks-workspace/r14/operations/overview'){
   if(s.revoked)return send(null,403);
   const data=model(q.mode);
   data.rows=data.rows.filter(r=>(!q.search||r.title.toLowerCase().includes(q.search.toLowerCase()))&&(!q.profile||q.profile==='ALL'||r.profileKey===q.profile));
   data.pagination.total=data.rows.length;
   data.section=q.section||'all';
   if(!['all','queue'].includes(data.section))Object.assign(data,{actions:null,actionCounts:null,actionGroups:null,actionPagination:null});
   if(!['all','verification'].includes(data.section))data.verification=null;
   return send(data);
  }
  if(p==='/api/tasks-workspace/r14/operations/export')return send({fileName:'r19.csv',csv:'Task ID,Status\ntask-1,ASSIGNED',count:1});
  if(p==='/api/tasks-workspace/r27/overview'){
   if(s.revoked)return send(null,403);
   const totals={total:7,assigned:7,open:4,awaitingReview:2,humanApproved:3,approvedStatus:3,overdue:1,onTimePct:75,avgReviewMinutes:30,firstPassPct:66.7,rework:1,resubmitted:1,cancelled:0,timedSubmissions:4,reviewSamples:3,missingApproval:0,missingSubmission:0,missingDeadline:0};
   return send({mode:q.mode,profile:q.profile,groupBy:q.groupBy,period:{from:q.from,to:q.to,timeZone:'Asia/Kolkata'},asOfUtc:'2026-12-05T12:00:00Z',totals,daily:[{date:q.from,...totals}],groups:[{id:'r27-fixture',key:'group',label:'Authorized productivity fixture',...totals}],pagination:{page:Number(q.page||1),limit:Number(q.limit||25),total:1},semantics:{cohort:'Current scope, occurrence dates only',approval:'Human approval is not marketplace recovery',sla:'Latest sealed submission versus recorded deadline',quality:'Matched independent review only'}});
  }
  if(p==='/api/tasks-workspace/r27/export'){
   if(s.revoked||mode!=='management')return send(null,403);
   return send({fileName:'retailops-task-performance-'+q.from+'_'+q.to+'.csv',csv:'Group,Tasks\nAuthorized productivity fixture,7',count:1});
  }
  if(p==='/api/tasks-workspace/core/status')return send({enabled:true,importReady:true});
  if(p==='/api/tasks-workspace/core/profiles')return send({profiles:PROFILE_LIST});
  if(p==='/api/tasks-workspace/core/versions')return send({versions:[version],pagination:{total:1,page:1,limit:10}});
  if(p==='/api/tasks-workspace/core/options')return send({users:[{id:'worker',name:'Worker',canExecute:true},{id:'reviewer',name:'Reviewer',canReview:true}],pagination:{total:2,page:1,limit:100}});
  if(p==='/api/tasks-workspace/r4/status'||p==='/api/tasks-workspace/r4/calendars/status')return send({enabled:true});
  if(p==='/api/tasks-workspace/r4/tasks')return send({tasks:[],pagination:{total:0,page:1,limit:25}});
  if(p==='/api/tasks-workspace/sellers'){
   const second=q.page==='2';
   return send({sellers:[{Id:second?'s51':'s1',Name:second?'Second page seller':'First page seller',Marketplace:'amazon.in'}],pagination:{total:51,page:second?2:1,limit:50,hasMore:!second}});
  }
  if(p==='/api/tasks-workspace/r18/schedules/status')return send({enabled:true,automaticAdmission:true,runtimeMode:'OPEN'});
  if(p==='/api/tasks-workspace/r18/schedules/plans')return send({plans:[{...plan,state:s.stopped?'STOPPED':'ACTIVE'}],pagination:{total:1,page:1,limit:25}});
  if(p==='/api/tasks-workspace/r18/schedules/plans/plan-1')return send({...plan,state:s.stopped?'STOPPED':'ACTIVE',config:{frequency:'DAILY',localTime:'10:00',calendarRevision:1,assigneeId:'worker',reviewerId:'reviewer',startDate:'2026-12-04',endDate:'2026-12-05',reason:'Reviewed assignment'},slots:[],stopReason:s.stopped?'Stop future work':null});
  if(p==='/api/tasks-workspace/r18/schedules/plans/plan-1/stop'){
   s.stops.push(req.postDataJSON());s.stopped=true;
   return s.stops.length===1?send(null,503):send({id:'plan-1',state:'STOPPED',revision:2});
  }
  if(p.endsWith('/status'))return send({enabled:false});
  return send([]);
 });
 return s;
}
const overview='/api/tasks-workspace/r14/operations/overview';
for(const [device,viewport] of [['desktop',{width:1440,height:960}],['mobile',{width:390,height:844}]]){
 test(device+' employee task list first, scoped filtering and fourteen workflow links',async({page})=>{
  await page.setViewportSize(viewport);
  const s=await mock(page,{mode:'employee'});await page.goto('/tasks/my-day');
  const root=page.getByTestId('clean-task-employee');
  await expect(root.getByRole('heading',{name:'My Tasks',exact:true})).toBeVisible();
  await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
  await expect(root.getByRole('button',{name:'Export workload CSV'})).toHaveCount(0);
  await expect(root.getByTestId('task-table-viewport')).toBeVisible();
  await root.getByLabel('Search tasks',{exact:true}).fill('Private scoped task 13');
  await expect(root.getByText('Private scoped task 13',{exact:true})).toBeVisible();
  await expect(root.getByText('Private scoped task 0',{exact:true})).toHaveCount(0);
  await expect.poll(()=>s.calls.filter(c=>c.p===overview).at(-1)?.query.search).toBe('Private scoped task 13');
  await root.getByRole('button',{name:'Reset filters'}).click();
  await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
  const tablist=root.getByRole('tablist',{name:'Task workspace sections'});
  const workflowTab=tablist.getByRole('tab',{name:'Workflows',exact:true});
  await workflowTab.click();
  await expect(workflowTab).toHaveAttribute('aria-selected','true');
  const workflowPanel=root.getByRole('tabpanel',{name:'Workflows',exact:true});
  await expect(workflowPanel).toBeVisible();
  const links=workflowPanel.getByRole('link',{name:'Open workspace',exact:true});
  await expect(links).toHaveCount(14);
  expect((await links.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href')))).sort()).toEqual(source.map(p=>link(p,'employee')).sort());
  await workflowTab.press('ArrowRight');
  await expect(tablist.getByRole('tab',{name:'Verification & readiness',exact:true})).toBeFocused();
  await expect(root.getByRole('tabpanel',{name:'Verification & readiness',exact:true})).toBeVisible();
  await tablist.getByRole('tab',{name:'Verification & readiness',exact:true}).press('ArrowLeft');
  await expect(workflowTab).toBeFocused();
  await expect(links).toHaveCount(14);
  expect(s.calls.filter(c=>c.p===overview).every(c=>c.query.mode==='employee')).toBeTruthy();
  expect(s.calls.some(c=>c.p.startsWith('/api/pems/r14/'))).toBeFalsy();
 });
}
test('management reports export the current scope and clear data when access is revoked',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/reports');
 const root=page.getByTestId('clean-task-reports');
 await expect(root.getByRole('heading',{name:'Current portfolio by workflow'})).toBeVisible();
 await expect(root.getByRole('link',{name:'Open workflow',exact:true})).toHaveCount(14);
 const [download]=await Promise.all([page.waitForEvent('download'),root.getByRole('button',{name:'Export workload CSV'}).click()]);
 expect(download.suggestedFilename()).toBe('r19.csv');
 await root.getByRole('tab',{name:'Worklist',exact:true}).click();
 await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
 s.revoked=true;await root.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Current operational access unavailable or revoked')).toBeVisible();
 await expect(page.getByText('Private scoped task 0',{exact:true})).toHaveCount(0);
});
for(const [mode,path,view] of [['management','/tasks/reports','reports'],['employee','/tasks/my-day','employee'],['review','/tasks/reviews','review']]){
 test('R27 '+mode+' performance preserves scoped filters and clears revoked data',async({page})=>{
  const s=await mock(page,{mode});await page.goto(path);
  const root=page.getByTestId('clean-task-'+view);
  await root.getByRole('tab',{name:'Task performance',exact:true}).click();
  const panel=root.getByTestId('task-productivity');
  await expect(panel.getByText('Authorized productivity fixture',{exact:true})).toBeVisible();
  await expect(panel.getByText('75%',{exact:true}).first()).toBeVisible();
  await panel.getByLabel('Performance from date').fill('2026-12-01');
  await panel.getByLabel('Performance to date').fill('2026-12-05');
  await panel.getByRole('combobox',{name:'Performance breakdown'}).click();
  await page.getByRole('option',{name:'Seller',exact:true}).click();
  await panel.getByRole('button',{name:'Apply',exact:true}).click();
  await expect.poll(()=>s.calls.filter(c=>c.p==='/api/tasks-workspace/r27/overview').at(-1)?.query).toMatchObject({mode,from:'2026-12-01',to:'2026-12-05',groupBy:'seller'});
  await expect(panel.getByText('Authorized productivity fixture',{exact:true})).toBeVisible();
  if(mode==='management'){
   const [download]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Export performance CSV'}).click()]);
   expect(download.suggestedFilename()).toBe('retailops-task-performance-2026-12-01_2026-12-05.csv');
   expect(s.calls.filter(c=>c.p==='/api/tasks-workspace/r27/export').at(-1).query).toMatchObject({mode,groupBy:'seller',from:'2026-12-01'});
  }else await expect(panel.getByRole('button',{name:'Export performance CSV'})).toHaveCount(0);
  s.revoked=true;await panel.getByRole('button',{name:'Refresh performance'}).click();
  await expect(page.getByText('Current operational access unavailable or revoked')).toBeVisible();
  await expect(page.getByText('Authorized productivity fixture',{exact:true})).toHaveCount(0);
 });
}
test('review queue starts with server review bucket and never offers a management export',async({page})=>{
 const s=await mock(page,{mode:'review'});await page.goto('/tasks/reviews');
 const root=page.getByTestId('clean-task-review');
 await expect(root.getByRole('heading',{name:'Work requiring review'})).toBeVisible();
 await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
 await expect(root.getByRole('link',{name:'Review',exact:true})).toHaveCount(14);
 expect(s.calls.find(c=>c.p===overview)?.query).toMatchObject({mode:'review',bucket:'REVIEW'});
 await expect(root.getByRole('button',{name:'Export workload CSV'})).toHaveCount(0);
});
test('disabled canonical workspace does not silently load retained task screens',async({page})=>{
 await mock(page,{mode:'employee',enabled:false});await page.goto('/tasks/my-day');
 await expect(page.getByText('Task workspace is unavailable',{exact:true})).toBeVisible();
 await expect(page.getByTestId('clean-task-employee')).toHaveCount(0);
});
test('malformed status is a service error rather than a feature-disabled response',async({page})=>{
 const s=await mock(page,{mode:'employee'});
 await page.route('**/api/tasks-workspace/r14/operations/status',r=>r.fulfill({status:200,json:{success:true,data:{}}}));
 await page.goto('/tasks/my-day');
 await expect(page.getByText('Operational console unavailable',{exact:true})).toBeVisible();
 await expect(page.getByText('Task workspace status could not be verified.',{exact:true})).toBeVisible();
 expect(s.calls.filter(c=>c.p===overview)).toHaveLength(0);
});
test('disabled recurrence does not misreport an empty schedule history',async({page})=>{
 const s=await mock(page,{mode:'management'});
 await page.route('**/api/tasks-workspace/r18/schedules/status',r=>r.fulfill({status:200,json:{success:true,data:{enabled:false,automaticAdmission:false}}}));
 await page.goto('/tasks/schedules');
 await expect(page.getByText('Recurring admission is disabled',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'New schedule',exact:true})).toBeDisabled();
 await expect(page.getByText('No approved schedules',{exact:true})).toHaveCount(0);
 expect(s.calls.filter(c=>c.p==='/api/tasks-workspace/r18/schedules/plans')).toHaveLength(0);
});
test('template studio separates saved templates and searchable workflow catalogue',async({page})=>{
 await mock(page);await page.goto('/tasks/templates');
 const root=page.getByTestId('canonical-library');
 await expect(root.getByText('Reviewed management SOP',{exact:true})).toBeVisible();
 await expect(root.getByRole('button',{name:'Open version'})).toBeVisible();
 await expect(root.getByRole('button',{name:'Existing templates'})).toHaveCount(0);
 await root.getByRole('tab',{name:'Workflow catalogue'}).click();
 await expect(root.locator('[data-testid^="profile-"]')).toHaveCount(14);
 await root.getByLabel('Search workflow profiles').fill('BUY_BOX_RECOVERY');
 await expect(root.locator('[data-testid^="profile-"]')).toHaveCount(1);
 await expect(root.getByTestId('profile-BUY_BOX_RECOVERY')).toBeVisible();
});
test('specialist assignment can select sellers beyond the first page',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/management?mode=manager');
 const root=page.getByTestId('r4-management-workspace');
 await expect(root.getByText('Published management workflows')).toBeVisible();
 await root.getByRole('combobox',{name:'Assigned seller scope'}).click();
 await expect(page.getByRole('button',{name:'Next seller page'})).toBeEnabled();
 await page.getByRole('button',{name:'Next seller page'}).click();
 await expect(page.locator('.ant-select-dropdown:visible').getByText('Second page seller (s51)',{exact:true})).toBeVisible();
 await page.locator('.ant-select-dropdown:visible').getByText('Second page seller (s51)',{exact:true}).click();
 expect(s.calls.some(c=>c.p==='/api/tasks-workspace/sellers'&&c.query.page==='2')).toBeTruthy();
 expect(s.calls.filter(c=>c.p==='/api/tasks-workspace/sellers').every(c=>c.query.page&&c.query.limit)).toBeTruthy();
});
test('schedule stop retries the original command instead of generating a duplicate request',async({page})=>{
 const s=await mock(page);await page.goto('/tasks/schedules');
 await page.locator('.r18-page').getByRole('button',{name:'Open',exact:true}).click();
 await page.getByLabel('Stop reason').fill('Stop future work');
 await page.getByRole('button',{name:'Stop future assignments'}).click();
 await expect(page.getByText('Stop outcome not confirmed. Retry the same command.')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.getByRole('button',{name:'Retry same stop command'})).toBeVisible();
 await page.getByRole('button',{name:'Retry same stop command'}).click();
 await expect(page.getByText('Stopped: Stop future work')).toBeVisible();
 expect(s.stops).toHaveLength(2);expect(s.stops[1]).toEqual(s.stops[0]);
});


test('master templates preview and save without another workbook upload',async({page})=>{
 await mock(page);
 const policy=Object.fromEntries(['assignment','schedule','deadlines','sources','evidence','completion','review','escalation'].map(k=>[k,null]));
 const profiles=PROFILE_LIST.map(p=>({...p,action:'CREATE',definition:{schemaVersion:1,profileKey:p.profileKey,name:p.name,description:'',priority:p.sourcePriority,source:null,policy,activities:p.sourceRows.filter(n=>n!==43).map(n=>({key:'ROW_'+n,title:'Reviewed activity '+n,instructions:'SOP instructions for '+n,required:false,outputKind:'TEXT',dependsOn:[],alternativeGroup:null}))}}));
 const selected=profiles.find(p=>p.profileKey==='BUY_BOX_RECOVERY');
 const result={createdCount:14,unchangedCount:0,profiles:profiles.map(p=>({profileKey:p.profileKey,templateId:'template-'+p.profileKey,versionId:'version-'+p.profileKey,activityCount:p.definition.activities.length,sourceRowCount:p.sourceRows.length}))};
 const sends=[],reply=(route,data)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data})});
 await page.route('**/api/tasks-workspace/core/master/preview',route=>reply(route,{summary:{profileCount:14,activityCount:91,rowCount:92},profiles,canCommit:true,previewHash:'a'.repeat(64)}));
 await page.route('**/api/tasks-workspace/core/master/prepare',route=>{sends.push(route.request().postDataJSON());return reply(route,result);});
 await page.route('**/api/tasks-workspace/core/templates/template-BUY_BOX_RECOVERY?*',route=>reply(route,{isCanonical:true,canonicalProfileKey:'BUY_BOX_RECOVERY',latestCanonicalVersionId:'version-BUY_BOX_RECOVERY'}));
 await page.route('**/api/tasks-workspace/core/templates/template-BUY_BOX_RECOVERY/versions/version-BUY_BOX_RECOVERY/source',route=>reply(route,{source:null}));
 await page.route('**/api/tasks-workspace/core/templates/template-BUY_BOX_RECOVERY/versions/version-BUY_BOX_RECOVERY',route=>reply(route,{id:'version-BUY_BOX_RECOVERY',templateId:'template-BUY_BOX_RECOVERY',status:'DRAFT',version:1,revision:0,definition:selected.definition,readiness:{policyComplete:false,missingPolicy:[]}}));
 await page.goto('/tasks/templates');
 await page.getByRole('button',{name:'Prepare all 14 templates',exact:true}).click();
 const master=page.getByTestId('master-template-setup');
 await expect(master.getByRole('heading',{name:'Prepare all 14 templates'})).toBeVisible();
 await expect(master.locator('.cts-master-profile')).toHaveCount(14);
 await expect(master.locator('input[type=file]')).toHaveCount(0);
 await master.getByRole('button',{name:'Save all 14 templates',exact:true}).click();
 await expect(master.getByRole('heading',{name:'Templates saved',exact:true})).toBeVisible();
 await expect(master.getByRole('button',{name:'Open template',exact:true})).toHaveCount(14);
 expect(sends).toHaveLength(1);expect(sends[0].previewHash).toBe('a'.repeat(64));
 await master.locator('.cts-import-result').filter({hasText:'Buy Box recovery'}).getByRole('button',{name:'Open template'}).click();
 const editor=page.getByTestId('canonical-editor');
 await expect(editor.getByLabel('Template name')).toHaveValue(selected.definition.name);
 await expect(editor.getByRole('button',{name:'Save template',exact:true})).toBeVisible();
 await editor.getByRole('button',{name:/^2 Activities$/}).click();
 await expect(editor.getByLabel('Activity 1 title')).toHaveValue(selected.definition.activities[0].title);
 await expect(editor.getByLabel('Activity 1 output type')).toHaveCount(0);
 await editor.getByRole('button',{name:'Extra activity settings',exact:true}).click();
 await expect(editor.getByLabel('Activity 1 output type')).toBeVisible();
});

test('template-driven modal preserves worklist context and retries the exact activity update',async({page})=>{
 await mock(page,{mode:'employee'});
 const calls=[];let update=null,revoked=false;
 const task={id:'task-1',profileKey:'BUY_BOX_RECOVERY',title:'Private scoped task 1',priority:'P2',status:'IN_PROGRESS',revision:3,dueAtUtc:'2026-12-04T12:00:00Z',assignedTo:'worker',reviewerId:'reviewer',versionId:'r5-v',verificationProviderEnabled:false};
 const activities=[{key:'ROW_21',title:'Buy Box analysis',instructions:'Check the exact intended seller offer.',required:true},{key:'ROW_23',title:'Support ticket',instructions:'Use the specialist case controls.',required:false}];
 const assignedSellers=[{id:'s1',name:'Seller 1'},{id:'s2',name:'Seller 2'}];
 const ruleItems=[
  {catalogId:'catalog-1',sellerId:'s1',sellerName:'Seller 1',brand:'Fion',asin:'B012345678',sku:'Assigned product SKU'},
  {catalogId:'catalog-2',sellerId:'s2',sellerName:'Seller 2',brand:'Myli',asin:'B012345678',sku:'Second seller SKU'},
 ];
 const reply=(route,data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status===200,data,error:status===503?'Unknown save result':'Access denied'})});
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/activities',route=>{
   const body=route.request().postDataJSON();calls.push(body);
   if(calls.length===1)return reply(route,null,503);
   update={id:'update-1',activityKey:body.activityKey,versionId:'r5-v',revision:1,taskRevision:body.taskRevision,status:body.status,note:body.note,actorId:'worker',createdAtUtc:'2026-12-04T08:00:00Z'};
   return reply(route,update);
 });
 await page.route('**/api/tasks-workspace/detail/tasks/task-1?*',route=>revoked?reply(route,null,403):reply(route,{task,mode:'employee',template:{id:'r5',versionId:'r5-v',version:1,sourceTaskId:'DLY-002',name:'Buy Box recovery'},sellers:assignedSellers,ruleItems,activities:activities.map(a=>({...a,update:a.key===update?.activityKey?update:null})),canUpdate:true,workflowAvailable:true}));
 await page.route('**/api/tasks-workspace/r5/buy-box/tasks/task-1?*',route=>reply(route,{task,sellers:[{id:'s1',name:'Seller 1'}],summary:{total:0,openItems:0,verified:0,escalated:0,excluded:0},items:[],pagination:{total:0,page:1,limit:50},businessOutcome:'AWAITING_VERIFICATION',submitted:null,reviews:[],escalations:[]}));
 await page.goto('/tasks/my-day');
 const row=page.getByRole('row').filter({has:page.getByText('Private scoped task 1',{exact:true})});
 await row.getByRole('link',{name:'Open',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByText('Check the exact intended seller offer.',{exact:true})).toBeVisible();
 const products=dialog.getByRole('table',{name:'ASINs and SKUs assigned to this task'});
 await expect(products.getByRole('cell',{name:'B012345678'})).toHaveCount(2);
 await expect(products.getByRole('rowgroup').filter({hasText:'Seller 1 · Fion'})).toContainText('Assigned product SKU');
 await expect(products.getByRole('rowgroup').filter({hasText:'Seller 2 · Myli'})).toContainText('Second seller SKU');
 await expect(products.getByRole('cell',{name:'Assigned product SKU'})).toBeVisible();
 await expect(page.getByTestId('r5-task-frame')).toBeAttached();
 await expect(dialog.getByText('Automatic recovery proof is unavailable')).toBeVisible();
 await expect(page).toHaveURL(/\/tasks\/my-day/);
 await dialog.getByRole('textbox',{name:'Activity work note'}).fill('Checked the seller offer; investigation is ongoing.');
 await dialog.getByRole('button',{name:'Save activity update',exact:true}).click();
 await expect(dialog.getByText('Save not confirmed. Retry the same update.')).toBeVisible();
 await dialog.getByRole('button',{name:'Retry same save',exact:true}).click();
 await expect.poll(()=>calls.length).toBe(2);
 expect(calls[1]).toEqual(calls[0]);
 await expect(dialog.getByRole('button',{name:'Save activity update',exact:true})).toBeDisabled();
 await dialog.getByRole('button',{name:'Next',exact:true}).click();
 await expect(dialog.getByText('Use the specialist case controls.',{exact:true})).toBeVisible();
 revoked=true;
 await dialog.getByRole('button',{name:'Refresh task'}).click();
 await expect(dialog.getByText('You no longer have access to this task.')).toBeVisible();
 await expect(products).toHaveCount(0);
 await expect(dialog.getByText('Assigned product SKU',{exact:true})).toHaveCount(0);
 await expect(dialog.getByText('Use the specialist case controls.',{exact:true})).toHaveCount(0);
});

test('R23 creation modal resolves seller owner and supervisor and retries the exact command',async({page})=>{
 const reply=(route,data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status===200,data,error:status===503?'Command outcome unconfirmed':undefined})});
 await mock(page);
 const template={id:'r4-v',templateId:'r4-template',name:'Daily check template',version:1,profileKey:'MANAGEMENT_REQUEST',scope:'SELLER',dynamicRouting:false,priority:'P2',description:'Inspect the seller inventory status.',criteria:'Record the current inventory result.',minimumEvidence:0,activities:2};
 await page.route('**/api/tasks-workspace/r23/templates?*',route=>reply(route,{templates:[template],pagination:{page:1,limit:25,total:1}}));
 await page.route('**/api/tasks-workspace/r23/routing?*',route=>reply(route,{sellers:[{id:'s1',name:'First page seller'}],routes:[{assigneeId:'worker',assigneeName:'Assigned employee',reviewerId:'reviewer',reviewerName:'Direct supervisor'}]}));
 const commands=[];
 await page.route('**/api/tasks-workspace/r23/create',route=>{
  commands.push(route.request().postDataJSON());
  return commands.length===1?reply(route,null,503):reply(route,{id:'created-task',versionId:template.id,assigneeId:'worker',reviewerId:'reviewer',status:'ASSIGNED'});
 });
 await page.goto('/tasks/operations');
 await page.getByRole('button',{name:'Create task',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Create task'});
 await modal.getByRole('combobox').nth(0).click();await page.getByText('Daily check template (v1)',{exact:true}).click();
 await modal.getByRole('combobox').nth(1).click();await page.getByText('First page seller (s1)',{exact:true}).click();
 await modal.getByRole('combobox').nth(1).press('Escape');
 await expect(modal.getByText('Direct supervisor',{exact:true})).toBeVisible();
 await modal.locator('input[type="datetime-local"]').fill(new Date(Date.now()+86400000).toISOString().slice(0,16));
 const firstResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks-workspace/r23/create'&&r.request().method()==='POST');
 await modal.getByRole('button',{name:'Create task',exact:true}).click();
 expect((await firstResponse).status()).toBe(503);
 await expect.poll(()=>commands.length).toBe(1);
 await expect(modal.getByText('Creation result not confirmed',{exact:true})).toBeVisible();
 const retry=modal.getByTestId('r23-create-submit');
 await expect(retry).toBeVisible();
 await expect(retry).toHaveAccessibleName('Retry same request');
 await expect(retry).toBeEnabled();
 await expect(retry).toHaveAttribute('aria-busy','false');
 await retry.click();
 await expect(modal).toHaveCount(0);
 expect(commands).toHaveLength(2);expect(commands[1]).toEqual(commands[0]);expect(commands[0]).toMatchObject({mode:'TEMPLATE',versionId:'r4-v',sellerIds:['s1'],assigneeId:'worker',reviewerId:'reviewer'});
 await expect(page.getByText('Task created',{exact:true})).toBeVisible();
});

const r24Reply=(route,data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status===200,data,error:status===503?'Upload outcome unconfirmed':status===403?'Access revoked':undefined})});
function r24Task(mode){
 const task={id:'task-1',profileKey:'BUY_BOX_RECOVERY',title:'Private scoped task 1',priority:'P2',status:mode==='review'?'SUBMITTED':'IN_PROGRESS',revision:3,dueAtUtc:'2026-12-04T12:00:00Z',assignedTo:'worker',reviewerId:'reviewer',versionId:'r5-v'};
 return {task,mode,template:{id:'r5',versionId:'r5-v',version:1,sourceTaskId:'DLY-002',name:'Buy Box recovery'},sellers:[{id:'s1',name:'Seller 1'}],activities:[{key:'ROW_21',title:'Buy Box analysis',instructions:'Attach the source report.',required:true,update:null}],canUpdate:mode==='employee',workflowAvailable:false};
}
function r24Files(mode,files=[]){
 return {taskId:'task-1',mode,taskRevision:3,files,canUpload:mode==='employee',scannerConfigured:true,formats:['pdf','png','csv','xlsx','docx'],maxFileBytes:20*1048576,maxTaskBytes:100*1048576,maxFiles:50,maxRoundFiles:20,totalFiles:files.length,totalBytes:files.reduce((n,f)=>n+f.size,0),roundFiles:files.length,requirements:{sharedMinimum:1,sharedCount:files.length,requiredFiles:0,combinedCount:files.length}};
}
test('R24 employee uploads evidence with exact retry and activity linkage',async({page})=>{
 await mock(page,{mode:'employee'});
 const bytes=Buffer.from('asin,orders\nTEST,42\n'),commands=[];let saved=false;
 const file={id:'file-1',name:'seller-report.csv',mime:'text/csv',size:bytes.length,activityKey:'ROW_21',createdAtUtc:'2026-12-04T08:00:00Z',sealedRevision:null,canWithdraw:true};
 await page.route('**/api/tasks-workspace/detail/tasks/task-1?*',route=>r24Reply(route,r24Task('employee')));
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence?*',route=>r24Reply(route,r24Files('employee',saved?[file]:[])));
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence',route=>{
  const body=route.request().postDataBuffer().toString('utf8');commands.push(body);
  if(commands.length===1)return r24Reply(route,null,503);
  saved=true;return r24Reply(route,file);
 });
 await page.goto('/tasks/my-day');
 await page.getByRole('row').filter({has:page.getByText('Private scoped task 1',{exact:true})}).getByRole('link',{name:'Open',exact:true}).click();
 const panel=page.getByTestId('task-evidence-panel');
 await expect(panel.getByText('Proof files still required')).toBeVisible();
 await panel.getByRole('button',{name:'Use selected activity'}).click();
 await panel.locator('input[type=file]').setInputFiles({name:file.name,mimeType:file.mime,buffer:bytes});
 await panel.getByRole('button',{name:'Upload files',exact:true}).click();
 await expect(panel.getByRole('button',{name:'Retry same upload'})).toBeVisible();
 await panel.getByRole('button',{name:'Retry same upload'}).click();
 await expect(panel.locator('.te-files').getByText(file.name,{exact:true})).toBeVisible();
 await expect(panel.getByText('Required proof files attached')).toBeVisible();
 expect(commands).toHaveLength(2);
 const requestId=body=>/name="requestId"\r\n\r\n([^\r\n]+)/.exec(body)?.[1];
 expect(requestId(commands[0])).toBeTruthy();expect(requestId(commands[1])).toBe(requestId(commands[0]));
 expect(commands[0]).toContain('ROW_21');expect(commands[1]).toContain('ROW_21');expect(commands[0]).toContain('filename="seller-report.csv"');
});
test('R24 reviewer downloads sealed evidence and loses access after revocation',async({page})=>{
 await mock(page,{mode:'review'});
 const bytes=Buffer.from('asin,orders\nTEST,42\n');let revoked=false;
 const file={id:'file-1',name:'seller-report.csv',mime:'text/csv',size:bytes.length,activityKey:'ROW_21',createdAtUtc:'2026-12-04T08:00:00Z',sealedRevision:3,canWithdraw:false};
 await page.route('**/api/tasks-workspace/detail/tasks/task-1?*',route=>r24Reply(route,r24Task('review')));
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence?*',route=>r24Reply(route,r24Files('review',[file])));
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence/file-1?*',route=>revoked?r24Reply(route,null,403):route.fulfill({status:200,contentType:'application/octet-stream',headers:{'Content-Disposition':'attachment; filename="seller-report.csv"'},body:bytes}));
 await page.goto('/tasks/reviews');
 await page.getByRole('row').filter({has:page.getByText('Private scoped task 1',{exact:true})}).getByRole('link',{name:'Review',exact:true}).click();
 const panel=page.getByTestId('task-evidence-panel');await expect(panel.getByText(file.name,{exact:true})).toBeVisible();
 await expect(panel.locator('input[type=file]')).toHaveCount(0);await expect(panel.getByRole('button',{name:'Remove',exact:true})).toHaveCount(0);
 const [download]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Download',exact:true}).click()]);
 expect(download.suggestedFilename()).toBe(file.name);
 revoked=true;await panel.getByRole('button',{name:'Download',exact:true}).click();
 await expect(page.getByText('You no longer have access to this task.')).toBeVisible();
 await expect(page.getByText(file.name,{exact:true})).toHaveCount(0);
});

test('RS24 canonical task reconnect rechecks authorization and clears private evidence',async({page})=>{
 await mock(page,{mode:'employee'});
 let revoked=false,reads=0;
 await page.route('**/api/tasks-workspace/detail/tasks/task-1?*',route=>{
  reads++;
  return revoked?r24Reply(route,null,403):r24Reply(route,r24Task('employee'));
 });
 const file={id:'file-1',name:'Private reconnect proof.csv',mime:'text/csv',size:12,activityKey:'ROW_21',createdAtUtc:'2026-12-04T08:00:00Z',sealedRevision:3,canWithdraw:false};
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence?*',route=>r24Reply(route,r24Files('employee',[file])));
 await page.goto('/tasks/my-day');
 await page.getByRole('row').filter({has:page.getByText('Private scoped task 1',{exact:true})}).getByRole('link',{name:'Open',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByText(file.name,{exact:true})).toBeVisible();
 const before=reads;revoked=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(()=>reads).toBeGreaterThan(before);
 await expect(dialog.getByText('You no longer have access to this task.')).toBeVisible();
 await expect(dialog.getByText(file.name,{exact:true})).toHaveCount(0);
 await expect(dialog.getByText('Attach the source report.',{exact:true})).toHaveCount(0);
});

test('R25 internal template selects team and resolves current supervisor without a seller',async({page})=>{
 await mock(page);
 const template={id:'team-v',templateId:'team-template',name:'Internal operations',version:1,profileKey:'MANAGEMENT_REQUEST',scope:'TEAM',dynamicRouting:true,priority:'P2',description:'Inspect internal operations records.',criteria:'Record the verified work result.',minimumEvidence:0,activities:1};
 await page.route('**/api/tasks-workspace/r23/templates?*',route=>r24Reply(route,{templates:[template],pagination:{page:1,limit:25,total:1}}));
 await page.route('**/api/tasks-workspace/r25/teams?*',route=>r24Reply(route,{teams:[{id:'team1',name:'Operations team'}],pagination:{page:1,limit:25,total:1}}));
 let command;
 await page.route('**/api/tasks-workspace/r23/routing?*',route=>{const q=new URL(route.request().url()).searchParams;expect(q.get('teamId')).toBe('team1');expect(q.has('sellerIds')).toBe(false);return r24Reply(route,{team:{id:'team1',name:'Operations team'},sellers:[],routes:[{assigneeId:'worker',assigneeName:'Team employee',reviewerId:'reviewer',reviewerName:'Team supervisor'}]});});
 await page.route('**/api/tasks-workspace/r23/create',route=>{command=route.request().postDataJSON();return r24Reply(route,{id:'team-task',status:'ASSIGNED'});});
 await page.goto('/tasks/operations');
 await page.getByRole('button',{name:'Create task',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Create task'});
 await modal.getByRole('combobox').nth(0).click();await page.getByText('Internal operations (v1)',{exact:true}).click();
 await modal.getByRole('combobox',{name:'Internal team'}).click();
 await page.locator('.ant-select-dropdown:visible').getByText('Operations team',{exact:true}).click();
 await expect(modal.getByText('Team supervisor',{exact:true})).toBeVisible();
 await modal.locator('input[type="datetime-local"]').fill(new Date(Date.now()+86400000).toISOString().slice(0,16));
 await modal.getByRole('button',{name:'Create task',exact:true}).click();
 await expect(modal).toHaveCount(0);
 expect(command).toMatchObject({mode:'TEMPLATE',teamId:'team1',sellerIds:[],assigneeId:'worker',reviewerId:'reviewer'});
});


test('R26 task alerts show only current account notices, acknowledge privately and clear revoked records',async({page})=>{
 await mock(page,{mode:'review'});
 let read=false,revoked=false,command;
 const event={id:'101',taskId:'task-1',kind:'SLA_ESCALATED',audience:'SUPERVISOR',title:'Private overdue seller check',message:'Overdue task escalated',stage:'WORK',status:'IN_PROGRESS',deadline:'2026-12-04T12:00:00Z',assignedTo:'worker',createdAtUtc:'2026-12-04T13:00:00Z',mode:'review',canOpen:false,systemFirst:false};
 await page.route('**/api/tasks-workspace/r26/alerts?*',route=>r24Reply(route,{enabled:true,events:revoked?[]:[{...event,read}],hasMore:false,nextCursor:null,asOfUtc:'2026-12-04T13:01:00Z'}));
 await page.route('**/api/tasks-workspace/r26/alerts/101/read',route=>{command=route.request().postDataJSON();read=true;return r24Reply(route,{id:'101',read:true});});
 await page.goto('/tasks/reviews');
 await page.getByRole('button',{name:'Task alerts',exact:true}).click();
 const panel=page.getByTestId('task-attention-inbox');
 await expect(panel.getByText(event.title,{exact:true})).toBeVisible();
 await expect(panel.getByRole('button',{name:'Open task',exact:true})).toHaveCount(0);
 await panel.getByRole('button',{name:'Mark as read',exact:true}).click();
 await expect.poll(()=>command?.expectedRevision).toBe(0);
 expect(Object.keys(command).sort()).toEqual(['expectedRevision','requestId']);
 await expect(panel.getByText(event.title,{exact:true})).toBeVisible();
 await expect(panel.getByRole('button',{name:'Mark as read',exact:true})).toHaveCount(0);
 revoked=true;await panel.getByRole('button',{name:'Refresh task alerts',exact:true}).click();
 await expect(panel.getByText('No current alerts on this page',{exact:true})).toBeVisible();
 await expect(panel.getByText(event.title,{exact:true})).toHaveCount(0);
});

test('R28 saved management version publishes with exact retry then opens pinned assignment and automatic setup',async({page})=>{
 await mock(page);
 const {dailyOperationsStarter}=await import('../src/modules/tasks/utils/r4WorkflowStarter.mjs');
 const d=dailyOperationsStarter('admin',{calendarId:'calendar-28',timeZone:'Asia/Kolkata'});
 const v={id:'version-28',templateId:'template-28',name:d.name,version:1,status:'DRAFT',revision:0,profileKey:d.profileKey,definition:d,readiness:{policyComplete:true,missingPolicy:[]}};
 const calls=[];let published=false;
 const reply=(route,data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status===200,data,error:status===503?'Publication outcome unconfirmed':undefined})});
 await page.route('**/api/tasks-workspace/core/templates/template-28?*',r=>reply(r,{isCanonical:true,canonicalProfileKey:d.profileKey,latestCanonicalVersionId:v.id}));
 await page.route('**/api/tasks-workspace/core/templates/template-28/versions/version-28/source',r=>reply(r,{source:null}));
 await page.route('**/api/tasks-workspace/core/templates/template-28/versions/version-28',r=>reply(r,{...v,status:published?'PUBLISHED':'DRAFT',revision:published?1:0}));
 await page.route('**/api/tasks-workspace/r4/templates/template-28/versions/version-28/publish',r=>{
  calls.push(r.request().postDataJSON());published=true;
  return calls.length===1?reply(r,null,503):reply(r,{templateId:v.templateId,versionId:v.id,status:'PUBLISHED',revision:1});
 });
 await page.route('**/api/tasks-workspace/r4/calendars/calendar-28',r=>reply(r,{id:'calendar-28',name:'Approved working calendar',revision:1,timeZone:'Asia/Kolkata'}));
 await page.route('**/api/tasks-workspace/r23/routing?*',r=>{
  expect(new URL(r.request().url()).searchParams.get('versionId')).toBe(v.id);
  return reply(r,{sellers:[{id:'s1',name:'First page seller'}],routes:[{assigneeId:'worker',assigneeName:'Assigned employee',reviewerId:'reviewer',reviewerName:'Direct supervisor'}]});
 });
 await page.goto('/tasks/templates/template-28?version=version-28');
 const editor=page.getByTestId('canonical-editor');
 await expect(editor.getByLabel('Template name')).toHaveValue(d.name);
 await editor.getByRole('button',{name:/Review & history/}).click();
 await editor.getByRole('button',{name:'Publish template',exact:true}).click();
 await expect(editor.getByRole('button',{name:'Retry the same publication'})).toBeVisible();
 await editor.getByRole('button',{name:'Retry the same publication'}).click();
 await expect(editor.getByRole('button',{name:'Assign this template',exact:true})).toBeEnabled();
 expect(calls).toHaveLength(2);expect(calls[0]).toEqual(calls[1]);
 await editor.getByRole('button',{name:'Assign this template',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Create task'});
 await expect(modal.getByText(d.name+' (v1)',{exact:true})).toBeVisible();
 await expect(modal.getByRole('combobox').nth(0)).toBeDisabled();
 await modal.getByRole('combobox').nth(1).click();await page.getByText('First page seller (s1)',{exact:true}).click();
 await modal.getByRole('combobox').nth(1).press('Escape');
 await expect(modal.getByText('Direct supervisor',{exact:true})).toBeVisible();
 await modal.getByRole('button',{name:'Cancel',exact:true}).click();
 await editor.getByRole('button',{name:'Create custom task',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Create task'}).getByText('Task details',{exact:true})).toBeVisible();
 await page.getByRole('dialog',{name:'Create task'}).getByRole('button',{name:'Cancel',exact:true}).click();
 await editor.getByRole('button',{name:'Set automatic schedule',exact:true}).click();
 await expect(page).toHaveURL(/\/tasks\/schedules\?new=1&template=template-28&version=version-28/);
 const schedule=page.getByRole('dialog',{name:'Approve recurring workflow'});
 await expect(schedule.getByText(d.name+' / MANAGEMENT REQUEST',{exact:true})).toBeVisible();
 await expect(schedule.getByRole('combobox').nth(0)).toBeDisabled();
 await expect(schedule.locator('input[value="Approved working calendar / revision 1 / Asia/Kolkata"]')).toBeVisible();
});

test('R35 creation displays precise routing blockers and refreshes the selected scope without creating work',async({page})=>{
 await mock(page);
 const reply=(route,data)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data})});
 const template={id:'r5-v',templateId:'r5-template',name:'Buy Box recovery',version:1,profileKey:'BUY_BOX_RECOVERY',scope:'SELLER',dynamicRouting:true,priority:'P1',description:'Investigate reported Buy Box issues.',criteria:'Record corrections and evidence.',minimumEvidence:0,activities:6};
 await page.route('**/api/tasks-workspace/r23/templates?*',route=>reply(route,{templates:[template],pagination:{page:1,limit:25,total:1}}));
 let repaired=false,creates=0;
 await page.route('**/api/tasks-workspace/r23/routing?*',route=>{
  const q=new URL(route.request().url()).searchParams;
  expect(q.get('versionId')).toBe(template.id);
  return reply(route,{sellers:[{id:'s1',name:'First page seller'}],routes:repaired?[{assigneeId:'worker',assigneeName:'Assigned employee',reviewerId:'reviewer',reviewerName:'Direct supervisor'}]:[],...(repaired?{}:{diagnostics:{reasons:[{code:'NO_SUPERVISOR',message:'The employee has no direct supervisor mapping. Set their reporting supervisor in User Management.',count:1,examples:['Assigned employee']}]}})});
 });
 await page.route('**/api/tasks-workspace/r23/create',route=>{creates++;return reply(route,{id:'task-created',status:'ASSIGNED'});});
 await page.goto('/tasks/operations');
 await page.getByRole('button',{name:'Create task',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Create task'});
 await modal.getByRole('combobox').nth(0).click();await page.getByText('Buy Box recovery (v1)',{exact:true}).click();
 await modal.getByRole('combobox').nth(1).click();await page.getByText('First page seller (s1)',{exact:true}).click();
 await modal.getByRole('combobox').nth(1).press('Escape');
 await expect(modal.getByTestId('r35-routing-diagnostics')).toContainText('no direct supervisor mapping');
 await expect(modal.getByTestId('r35-routing-diagnostics')).toContainText('Assigned employee');
 await expect(modal.getByTestId('r23-create-submit')).toBeDisabled();
 repaired=true;
 await modal.getByRole('button',{name:'Refresh assignment',exact:true}).click();
 await expect(modal.getByText('Direct supervisor',{exact:true})).toBeVisible();
 await expect(modal.getByTestId('r35-routing-diagnostics')).toHaveCount(0);
 expect(creates).toBe(0);
});

for(const [path,endpoint,profile,policy] of [
 ['listing-optimization','r11/listing','LISTING_MANUAL',{allowedFields:['title'],recheckMinutes:15}],
 ['performance-monitoring','r12/performance','TOP_ASIN_MONITORING',{cohortPercent:80,rankMetric:'orderedRevenue',maxRangeDays:31,includeAds:true,includeTargets:false}],
 ['daily-business-reports','r13/reports','GMS_DAILY_REPORT',{profileKey:'GMS_DAILY_REPORT',lagDays:1,cutoffLocal:'10:00',distributionRequired:false}],
]){
 test('RS27 published supervisor-routed template opens canonical assignment from '+path,async({page})=>{
  const state=await mock(page);
  const reply=(route,data)=>route.fulfill({status:200,json:{success:true,data}});
  const version={id:'portfolio-v',templateId:'portfolio-template',name:'Portfolio workflow',version:1,revision:1,status:'PUBLISHED',profileKey:profile};
  await page.route('**/api/tasks-workspace/core/versions?*',route=>reply(route,{versions:[version],pagination:{total:1}}));
  await page.route('**/api/tasks-workspace/core/templates/portfolio-template/versions/portfolio-v',route=>reply(route,{definition:{policy:{assignment:{strategy:'SELLER_OWNER',assigneeIds:null},review:{routing:'SUPERVISOR',reviewerId:null}}}}));
  await page.route('**/api/tasks-workspace/'+endpoint+'/status',route=>reply(route,{enabled:true}));
  await page.route('**/api/tasks-workspace/'+endpoint+'/tasks?*',route=>reply(route,{tasks:[],pagination:{total:0}}));
  await page.route('**/api/tasks-workspace/'+endpoint+'/templates/portfolio-v/policy',route=>reply(route,{config:policy}));
  await page.goto('/tasks/'+path+'?mode=management');
  const workspace=page.locator('.r9-workspace');
  await workspace.getByRole('combobox').first().click();
  await page.getByText(/^Portfolio workflow .*PUBLISHED$/).click();
  await expect(workspace.getByText('Assign using the seller owner and current supervisor',{exact:true})).toBeVisible();
  await expect(workspace.getByRole('link',{name:'Open published template'})).toHaveAttribute('href','/tasks/templates/portfolio-template?version=portfolio-v');
  await expect(workspace.getByText('Assigned brand manager',{exact:true})).toHaveCount(0);
  expect(state.calls.filter(c=>c.method!=='GET'&&c.p.startsWith('/api/tasks-workspace/'))).toEqual([]);
 });
}
test('RS27 changing seller scope fences delayed assignment options and never creates work with the old owner',async({page})=>{
 await mock(page);
 const reply=(route,data)=>route.fulfill({status:200,json:{success:true,data}});
 const template={id:'rs27-v',templateId:'rs27-template',name:'Buy Box recurring workflow',version:1,profileKey:'BUY_BOX_RECOVERY',scope:'SELLER',dynamicRouting:true,priority:'P1',minimumEvidence:0,activities:6};
 await page.route('**/api/tasks-workspace/r23/templates?*',route=>reply(route,{templates:[template],pagination:{page:1,limit:25,total:1}}));
 await page.route('**/api/tasks-workspace/sellers?*',route=>reply(route,{sellers:[{Id:'s1',Name:'First page seller',Marketplace:'amazon.in'},{Id:'s2',Name:'Second seller',Marketplace:'amazon.in'}],pagination:{page:1,limit:50,total:2}}));
 let releaseOld,oldStarted=false,oldSettled=false,creates=[];
 const delayed=new Promise(resolve=>{releaseOld=resolve;});
 await page.route('**/api/tasks-workspace/r23/routing?*',async route=>{
  const ids=new URL(route.request().url()).searchParams.get('sellerIds');
  if(ids==='s1'){
   oldStarted=true;await delayed;
   try{await reply(route,{sellers:[{id:'s1',name:'First page seller'}],routes:[{assigneeId:'former',assigneeName:'Obsolete employee',reviewerId:'old-supervisor',reviewerName:'Obsolete supervisor'}]});}catch{/* Aborted stale request is expected. */}finally{oldSettled=true;}
   return;
  }
  expect(ids.split(',').sort()).toEqual(['s1','s2']);
  return reply(route,{sellers:[{id:'s1',name:'First page seller'},{id:'s2',name:'Second seller'}],routes:[{assigneeId:'worker',assigneeName:'Current employee',reviewerId:'reviewer',reviewerName:'Current supervisor'}]});
 });
 await page.route('**/api/tasks-workspace/r23/create',route=>{creates.push(route.request().postDataJSON());return reply(route,{id:'created',status:'ASSIGNED'});});
 await page.goto('/tasks/operations');
 await page.getByRole('button',{name:'Create task',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Create task'});
 await modal.getByRole('combobox').nth(0).click();await page.getByText('Buy Box recurring workflow (v1)',{exact:true}).click();
 const sellers=modal.getByRole('combobox').nth(1);
 await sellers.click();await page.getByText('First page seller (s1)',{exact:true}).click();
 await expect.poll(()=>oldStarted).toBe(true);
 await expect(modal.getByTestId('r23-create-submit')).toBeDisabled();
 await page.getByText('Second seller (s2)',{exact:true}).click();await sellers.press('Escape');
 await expect(modal.getByText('Current supervisor',{exact:true})).toBeVisible();
 releaseOld();await expect.poll(()=>oldSettled).toBe(true);
 await expect(modal.getByText('Obsolete supervisor',{exact:true})).toHaveCount(0);
 await expect(modal.getByText('Current supervisor',{exact:true})).toBeVisible();
 await modal.locator('input[type="datetime-local"]').fill(new Date(Date.now()+86400000).toISOString().slice(0,16));
 expect(creates).toHaveLength(0);
 await modal.getByTestId('r23-create-submit').click();
 await expect(modal).toHaveCount(0);
 expect(creates).toHaveLength(1);expect(creates[0]).toMatchObject({versionId:'rs27-v',sellerIds:['s1','s2'],assigneeId:'worker',reviewerId:'reviewer'});
});

test('R36 shared worklist renders names and scope for single-seller, group and internal tasks',async({page})=>{
 await page.setViewportSize({width:1600,height:960});
 await mock(page);await page.goto('/tasks/operations');
 const root=page.getByTestId('clean-task-management');
 const row=i=>root.getByRole('row').filter({has:page.getByText('Private scoped task '+i,{exact:true})});
 await expect(row(0).getByText('Seller 0',{exact:true})).toBeVisible();
 await expect(row(0).getByText('Assigned Manager',{exact:true})).toBeVisible();
 await expect(row(0).getByText('Review Supervisor',{exact:true})).toBeVisible();
 await expect(row(1).getByText('Group task · 3 sellers',{exact:true})).toBeVisible();
 await expect(row(1).getByText('Assigned Manager',{exact:true})).toHaveCount(2);
 await expect(row(8).getByText('Operations team',{exact:true})).toBeVisible();
 for(const i of [0,1,8]){
  await expect(row(i).getByText('worker',{exact:true})).toHaveCount(0);
  await expect(row(i).getByText('reviewer',{exact:true})).toHaveCount(0);
 }
});

test('R37 Rulesets uses canonical published task templates and exact seller routing',async({page})=>{
 const s=await mock(page,{ruleAccess:true});
 const calls=[];
 const template={id:'bb-v1',name:'Buy Box review',profileKey:'BUY_BOX_RECOVERY',version:1};
 const schema={sources:[{key:'AMAZON_CATALOG',label:'Amazon catalog',temporal:'current',
  fields:{buyBox:{type:'enum',label:'Buy Box ownership',values:['WON','LOST','UNKNOWN']}}}],
  actions:['REPORT','CREATE_TASK'],operators:{enum:['eq','ne']},limits:{sellers:100,rows:50000,sample:100},
  automaticDispatch:{enabled:true,kinds:['SCHEDULE','POST_SYNC'],postSyncSource:'AMAZON_CATALOG',postSyncSellerLimit:1,maxCalendarDays:90}};
 await page.route('**/api/rulesets-v2/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname,body=req.postData()?req.postDataJSON():null;
  calls.push({p,method:req.method(),body,query:Object.fromEntries(url.searchParams)});
  const send=(data,status=200)=>route.fulfill({status,json:{success:status<400,data,error:status===403?'Current access denied':undefined}});
  const paged=(key,rows)=>({[key]:rows,pagination:{page:1,limit:25,total:rows.length}});
  if(p.endsWith('/schema'))return send(schema);
  if(p.endsWith('/rules')&&req.method()==='GET')return send({...paged('rules',[]),summary:{total:0,active:0,paused:0,draft:0,needsPublication:0}});
  if(p.endsWith('/options/templates'))return send(paged('templates',[template]));
  if(p.endsWith('/options/sellers'))return send(paged('sellers',[{id:'s1',name:'First page seller'}]));
  if(p.endsWith('/preview'))return send({evaluated:1,matched:1,unmatched:0,unknown:0,
    sample:[{catalogId:'a1',sellerId:'s1',sellerName:'First page seller',asin:'B000000001',sku:'SKU-1',buyBox:'LOST'}],
    taskRouting:{ready:true,sellers:[{sellerId:'s1',sellerName:'First page seller',status:'READY',
      assignee:{id:'worker',name:'Account owner'},reviewer:{id:'reviewer',name:'Team lead'}}]}});
  return send(null,404);
 });
 await page.goto('/rule-sets');
 await expect(page.getByRole('heading',{name:'Rulesets',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Task automation rules',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Create task rule',exact:true}).click();
 const editor=page.getByRole('form',{name:'Create rule'});
 await editor.getByLabel('Rule name').fill('Daily Buy Box follow-up');
 await expect(editor.getByLabel('Action',{exact:true})).toHaveValue('CREATE_TASK');
 await editor.getByLabel('Seller scope').selectOption('SELECTED');
 const seller=editor.getByRole('combobox',{name:'Sellers',exact:true});
 await seller.fill('First page');
 await page.getByRole('option',{name:/First page seller/}).click();
 await seller.press('Escape');
 await editor.getByLabel('Condition field').selectOption('buyBox');
 await editor.getByLabel('Condition value').selectOption('LOST');
 await editor.getByRole('button',{name:'Choose task template'}).click();
 await editor.getByRole('radio',{name:'Buy Box review (version 1)'}).click();
 await editor.getByRole('button',{name:'Preview matches'}).click();
 await expect(editor.getByRole('region',{name:'Task assignments'})).toContainText('Account owner');
 await expect(editor.getByRole('region',{name:'Task assignments'})).toContainText('Team lead');
 expect(calls.some(c=>c.p.endsWith('/options/sellers')&&c.query.search==='First page')).toBe(true);
 expect(calls.find(c=>c.p.endsWith('/preview')).body).toMatchObject({action:'CREATE_TASK',sellerIds:['s1'],task:{templateVersionId:'bb-v1'}});
 expect(calls.filter(c=>c.method==='POST').every(c=>c.p.endsWith('/preview'))).toBe(true);
 expect(s.calls.some(c=>c.p==='/api/rulesets'||c.p==='/api/tasks-workspace/r18/schedules/plans')).toBe(false);
 await page.route('**/api/tasks-workspace/r18/schedules/status',route=>route.fulfill({json:{success:true,data:{enabled:true,automaticAdmission:true,ongoingSupported:true,portfolioSupported:true,runtimeMode:'OPEN'}}}));
 await page.goto('/rule-sets?view=task-automation');
 await expect(page.getByRole('button',{name:'Recurring workflows',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Create recurring workflow',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Rule directory',exact:true})).toHaveCount(0);
 await expect.poll(()=>s.calls.some(c=>c.p==='/api/tasks-workspace/r18/schedules/plans'&&c.query.scope==='ALL_ASSIGNED')).toBe(true);
 await page.route('**/api/rulesets-v2/schema',route=>route.fulfill({json:{success:true,data:{...schema,actions:['REPORT']}}}));
 await page.goto('/rule-sets?mode=new&action=create-tasks');
 await expect(page.getByRole('heading',{name:'Rule access unavailable'})).toBeVisible();
});

test('first task page defers heavy follow-up and verification projections until opened',async({page})=>{
 const s=await mock(page,{mode:'employee'});
 await page.goto('/tasks/my-day');
 const root=page.getByTestId('clean-task-employee');
 await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
 expect(s.calls.filter(c=>c.p===overview).map(c=>c.query.section)).toEqual(['workload']);
 await root.getByRole('tab',{name:'Follow-ups',exact:true}).click();
 await expect(root.getByText('Approved artifact delivery',{exact:true})).toBeVisible();
 expect(s.calls.filter(c=>c.p===overview).at(-1).query.section).toBe('queue');
 await root.getByRole('tab',{name:'Verification & readiness',exact:true}).click();
 const verificationPanel=root.getByRole('tabpanel',{name:'Verification & readiness',exact:true});
 const retryRow=verificationPanel.getByRole('row').filter({has:page.getByText('RETRY',{exact:true})});
 await expect(retryRow).toHaveCount(1);
 await expect(retryRow).toContainText('R5');
 await expect(retryRow).toBeVisible();
 expect(s.calls.filter(c=>c.p===overview).at(-1).query.section).toBe('verification');
 await root.getByRole('tab',{name:'Worklist',exact:true}).click();
 await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
 await expect.poll(()=>s.calls.filter(c=>c.p===overview).at(-1)?.query.section).toBe('workload');
});
test('busy task reads show an actionable error and retry successfully',async({page})=>{
 await mock(page,{mode:'employee'});
 let fail=true;
 await page.route('**/api/tasks-workspace/r14/operations/overview?*',async route=>{
  if(fail){fail=false;return route.fulfill({status:503,json:{success:false,code:'TASKS_READ_BUSY',error:'Task data is busy with another operation. Please refresh shortly.'}});}
  await route.fallback();
 });
 await page.goto('/tasks/my-day');
 const root=page.getByTestId('clean-task-employee');
 await expect(root.getByText('Current task data unavailable',{exact:true})).toBeVisible();
 await expect(root.getByText('Task data is busy with another operation. Please refresh shortly.',{exact:true})).toBeVisible();
 await root.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(root.getByText('Private scoped task 0',{exact:true})).toBeVisible();
});

const specialistCalls=s=>s.calls.filter(c=>/^\/api\/(tasks-workspace|pems)\/r(4|5|6|7|8|9|10|11|12|13)\//.test(c.p));
test('workflow directory opens the actual Buy Box work area, filters, saves local actions and resets',async({page})=>{
 const s=await mock(page,{mode:'management'});
 await page.goto('/tasks/operations?view=workflows');
 const panel=page.getByRole('tabpanel',{name:'Workflows',exact:true});
 const links=panel.getByRole('link',{name:/^Preview work area:/});
 await expect(links).toHaveCount(14);
 expect((await links.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href')))).sort())
   .toEqual(demoProfiles.map(p=>workflowDemoUrl(p.key,'management')).sort());
 await panel.getByRole('link',{name:/Preview work area: BUY BOX RECOVERY/i}).click();
 const preview=page.getByTestId('workflow-demo-preview'),work=page.getByTestId('r5-task-frame');
 await expect(preview.getByRole('heading',{name:'Buy Box monitoring and recovery',exact:true})).toBeVisible();
 await expect(preview.getByText('DEMO DATA',{exact:true})).toBeVisible();
 await expect(work.getByRole('button',{name:'Export filtered',exact:true})).toBeVisible();
 await expect(work.getByRole('columnheader',{name:'Recorded sold by',exact:true})).toBeVisible();
 await expect(work.getByText('Demo Competitor A',{exact:true})).toHaveCount(3);
 const search=work.getByLabel('Search affected ASINs');
 await search.fill('DEMOASIN02');await search.press('Enter');
 await expect(work.getByRole('button',{name:'DEMOASIN01',exact:true})).toHaveCount(0);
 await expect(work.getByRole('button',{name:'DEMOASIN02',exact:true})).toBeVisible();
 await work.getByRole('button',{name:'Clear filters',exact:true}).click();
 await work.getByRole('button',{name:'DEMOASIN01',exact:true}).click();
 const drawer=page.getByRole('dialog',{name:'ASIN DEMOASIN01',exact:true});
 await expect(drawer.getByText('Demo data only',{exact:true})).toBeVisible();
 await expect(drawer.getByText('Open on Amazon',{exact:true})).toHaveCount(0);
 await drawer.getByPlaceholder('Explain the cause or action taken. If cause cannot be identified, state why (min 5 chars).').fill('Demo price correction note');
 await drawer.getByRole('button',{name:'Save item action',exact:true}).click();
 await expect(work.getByText('Demo price correction note',{exact:true})).toBeVisible();
 const downloadPromise=page.waitForEvent('download');
 await work.getByRole('button',{name:'Export filtered',exact:true}).click();
 expect((await downloadPromise).suggestedFilename()).toBe('demo-buy-box-affected.xlsx');
 await preview.getByRole('button',{name:'Reset demo',exact:true}).click();
 await expect(work.getByRole('button',{name:'DEMOASIN01',exact:true})).toBeVisible();
 await expect(work.getByText('Demo price correction note',{exact:true})).toHaveCount(0);
 expect(specialistCalls(s)).toHaveLength(0);
 expect(s.calls.filter(c=>c.p.startsWith('/api/tasks-workspace/')&&c.method!=='GET')).toHaveLength(0);
 await preview.getByRole('link',{name:'Workflow directory',exact:true}).click();
 await expect(page.getByRole('tab',{name:'Workflows',exact:true})).toHaveAttribute('aria-selected','true');
 await expect(page.getByRole('link',{name:/^Preview work area:/})).toHaveCount(14);
});
const actualControls={
 TOP_ASIN_MONITORING:['Full monitoring population','Review row'],
 BUY_BOX_RECOVERY:['Affected ASINs','Record resolution'],
 ASP_RECONCILIATION:['Approved vs observed prices','Observe'],
 OOS_REPLENISHMENT:['Affected seller ASINs','Submit monitored incidents'],
 DF_ORDER_OPERATIONS:['DEMO-DF-001','Stage'],
 PO_LIFECYCLE:['DEMO-PO-001','Timeline'],
 SUPPORT_CASES:['DEMO-CASE-001','View / record'],
 SELLER_COMMUNICATION:['DEMO-THREAD-001','View / record'],
 MANAGEMENT_REQUEST:['Assignment brief','Save draft'],
 LISTING_MANUAL:['title','Create manual field diff'],
 LISTING_BULK:['title','Import normalized CSV'],
 GMS_ANALYSIS:['Seller total','Review row'],
 ADS_WALLET_REPORT:['Wallet observation','Record wallet'],
 GMS_DAILY_REPORT:['Assigned brand coverage','Compose brand report']
};
for(const profile of demoProfiles){
 test('actual specialist work area: '+profile.key+' renders its own controls without live calls',async({page})=>{
   const s=await mock(page,{mode:'employee'});
   await page.goto(workflowDemoUrl(profile.key,'employee'));
   const preview=page.getByTestId('workflow-demo-preview'),work=page.getByTestId('workflow-real-work-area');
   const [label,control]=actualControls[profile.key];
   await expect(preview.getByRole('heading',{name:profile.title,exact:true})).toBeVisible();
   await expect(work.getByText(label,{exact:true}).first()).toBeVisible();
   await expect(work.getByRole('button',{name:control,exact:true}).first()).toBeVisible();
   expect(specialistCalls(s)).toHaveLength(0);
   expect(s.calls.filter(c=>c.p.startsWith('/api/tasks-workspace/')&&c.method!=='GET')).toHaveLength(0);
 });
}
test('shared live workspace provides separate manual and bulk demo variants even when disabled',async({page})=>{
 await mock(page,{mode:'employee'});
 await page.goto('/tasks/listing-optimization?mode=employee');
 const entry=page.getByRole('region',{name:'Workflow previews'});
 await expect(entry.getByRole('link',{name:'Preview Manual listing optimization',exact:true})).toBeVisible();
 await expect(entry.getByRole('link',{name:'Preview Bulk listing optimization',exact:true})).toBeVisible();
 await entry.getByRole('link',{name:'Preview Bulk listing optimization',exact:true}).click();
 await expect(page.getByTestId('workflow-demo-preview').getByRole('heading',{name:'Bulk listing optimization',exact:true})).toBeVisible();
});
test('preview URL rejects restricted profiles, wrong workspace keys, and mixed live task identity',async({page})=>{
 const s=await mock(page,{mode:'employee',permissionList:['tasks_view','tasks_execute']});
 for(const url of [workflowDemoUrl('ADS_WALLET_REPORT'),'/tasks/buy-box?preview=LISTING_MANUAL','/tasks/buy-box?preview=BUY_BOX_RECOVERY&task=private-task','/tasks/buy-box?preview=BUY_BOX_RECOVERY&preview=BUY_BOX_RECOVERY']){
   await page.goto(url);
   await expect(page.getByText('Workflow preview unavailable',{exact:true})).toBeVisible();
   await expect(page.getByTestId('workflow-demo-preview')).toHaveCount(0);
 }
 expect(specialistCalls(s)).toHaveLength(0);
});

test('R37 Rulesets RS22 seller failure queue filters and opens the original occurrence',async({page})=>{
 await mock(page,{ruleAccess:true});
 const calls=[];
 const schema={sources:[{key:'AMAZON_CATALOG',label:'Amazon catalog',fields:{}}],actions:['REPORT'],operators:{},limits:{sellers:100,rows:50000,sample:100},automaticDispatch:{enabled:true,kinds:['SCHEDULE']}};
 await page.route('**/api/rulesets-v2/**',route=>route.fulfill({json:{success:true,data:new URL(route.request().url()).pathname.endsWith('/schema')?schema:{rules:[],pagination:{page:1,limit:25,total:0},summary:{total:0,active:0,paused:0,draft:0,needsPublication:0}}}}));
 const seller={sellerId:'s1',sellerName:'Blocked seller fixture',state:'BLOCKED',diagnostic:'OWNER_AMBIGUOUS',attempts:0,escalationStatus:'MANAGER_REVIEW',escalationReason:'NO_AUTHORIZED_SUPERVISOR'};
 const occurrence={id:'occ-original',localDate:'2026-12-08',state:'COMPLETE',blocked:1,assigned:0,pending:0,deferred:0,tasks:0};
 const rule={id:'pa_fixture',profileKey:'MANAGEMENT_REQUEST',ruleName:'Daily operations',sellerScope:'ALL_ASSIGNED',state:'STOPPED',revision:1};
 let denied=false,actions=[];
 await page.route('**/api/tasks-workspace/r18/schedules/**',route=>{
  const url=new URL(route.request().url()),path=url.pathname,query=Object.fromEntries(url.searchParams);calls.push({path,query,method:route.request().method(),body:route.request().postData()?route.request().postDataJSON():null});
  const send=(data,status=200)=>route.fulfill({status,json:{success:status<400,data,...(status===403&&{error:'Current access denied',code:'TASKS_CORE_FORBIDDEN'})}});
  if(path.endsWith('/status'))return send({enabled:true,automaticAdmission:true,portfolioSupported:true,escalationsSupported:true,runtimeMode:'OPEN'});
  if(path.endsWith('/plans'))return send({plans:[rule],pagination:{page:1,limit:25,total:1}});
  if(path.endsWith('/actions')&&route.request().method()==='POST'){
   if(denied)return send(null,403);
   const body=route.request().postDataJSON();actions=[{action:'REVIEWED',attempts:0,reason:body.reason,actorId:'manager',createdAtUtc:'2026-12-09T05:00:00Z'}];
   return send({action:'REVIEWED',runId:occurrence.id,sellerId:seller.sellerId,taskId:null});
  }
  if(path.endsWith('/failures')){
   if(denied)return send(null,403);
   return send({escalationsSupported:true,resolutionSupported:true,summary:{blocked:1,retry:0,deferred:0},profiles:[{key:'MANAGEMENT_REQUEST',label:'Priority Based Tasks'}],
    failures:query.state==='RETRY'?[]:[{...seller,actions,planRevision:rule.revision,planId:rule.id,runId:occurrence.id,profileKey:rule.profileKey,ruleName:rule.ruleName,localDate:occurrence.localDate}],
    pagination:{page:1,limit:25,total:query.state==='RETRY'?0:1}});
  }
  if(path.endsWith('/plans/'+rule.id))return send({...rule,config:{frequency:'DAILY',localTime:'10:00',calendarRevision:1,startDate:'2026-12-01',reason:'Reviewed fixture'},slots:[occurrence],
   pagination:{page:1,limit:25,total:1},workRunId:occurrence.id,work:[seller],workState:query.workState||'ALL',workPagination:{page:1,limit:50,total:1}});
  return send(null,404);
 });
 await page.goto('/rule-sets?view=task-automation');
 await page.getByRole('button',{name:'Seller failure queue',exact:true}).click();
 const queue=page.getByRole('region',{name:'Seller failure queue',exact:true});
 await expect(queue.getByText(seller.sellerName,{exact:true})).toBeVisible();
 await expect(queue.getByText('MANAGER REVIEW',{exact:true})).toBeVisible();
 await expect(queue.getByRole('button',{name:'Recover seller',exact:true})).toHaveCount(0);
 await queue.getByRole('button',{name:'Record review',exact:true}).click();
 const confirmation=queue.getByRole('group',{name:'Confirm seller failure action'});
 await expect(confirmation).toBeVisible();
 expect(calls.filter(c=>c.path.endsWith('/actions'))).toHaveLength(0);
 await confirmation.getByRole('textbox',{name:'Failure action reason'}).fill('Owner mapping requires management review');
 await confirmation.getByRole('button',{name:'Confirm failure action',exact:true}).click();
 await expect(queue.getByText('Manager review recorded.',{exact:true})).toBeVisible();
 await expect(queue.getByRole('button',{name:'Record review',exact:true})).toHaveCount(0);
 expect(calls.find(c=>c.path.endsWith('/actions')).body).toMatchObject({expectedRevision:1,expectedAttempts:0,action:'REVIEWED',reason:'Owner mapping requires management review'});
 await queue.getByText('1 recorded action(s)',{exact:true}).click();
 await expect(queue.getByText('Owner mapping requires management review',{exact:true})).toBeVisible();
 await queue.getByRole('button',{name:'Inspect occurrence',exact:true}).click();
 await expect.poll(()=>calls.some(c=>c.path.endsWith('/plans/'+rule.id)&&c.query.runId===occurrence.id&&c.query.workState==='BLOCKED')).toBe(true);
 const drawer=page.getByRole('dialog',{name:'Task rule history'});
 await expect(drawer.getByText(seller.sellerName,{exact:true})).toBeVisible();
 await drawer.getByRole('button',{name:'Close',exact:true}).click();
 const status=queue.getByRole('combobox',{name:'Failure status'});
 await expect(drawer).toBeHidden();
 await expect(status).toBeEnabled();
 await status.selectOption({label:'Pending retry'});
 await expect(status).toHaveValue('RETRY');
 await expect.poll(()=>calls.some(c=>c.path.endsWith('/failures')&&c.query.state==='RETRY')).toBe(true);
 await expect(queue.getByText(seller.sellerName,{exact:true})).toHaveCount(0);
 denied=true;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Your current task management access is unavailable.',{exact:true})).toBeVisible();
 await expect(page.getByText(seller.sellerName,{exact:true})).toHaveCount(0);
});

async function rs24ManagementTask(page,mode){
 await mock(page,{mode});
 const state={
  task:{id:'task-8',profileKey:'MANAGEMENT_REQUEST',title:'Private scoped task 8',priority:'P2',category:'GENERAL',
   status:mode==='review'?'SUBMITTED':'IN_PROGRESS',revision:3,versionId:'r4-v',assignedTo:'worker',reviewerId:'reviewer',
   deliverableKind:'TEXT',deliverableLabel:'Work summary',objective:'Record the checked inventory status',
   acceptanceCriteria:'Provide the actual observed inventory result',dueAtUtc:'2026-12-04T12:00:00Z',
   output:{value:'Saved inventory result'},blocker:null,minimumEvidence:0,scope:{id:'team1',name:'Operations team'}},
  submissions:[{id:'sealed-1',revision:3,output:{value:'SEALED MANAGEMENT RESULT'},submittedAtUtc:'2026-12-03T12:00:00Z',hash:'a'.repeat(64)}],
  reviews:[],events:[],calls:[],denied:false,loseFirst:false
 };
 const reply=(r,data,status=200)=>r.fulfill({status,json:{success:status===200,data,error:status===403?'Current permission revoked':status===503?'Command outcome uncertain':undefined}});
 await page.route('**/api/tasks-workspace/detail/tasks/task-8?*',r=>state.denied?reply(r,null,403):reply(r,{
  task:{...state.task},mode,scope:state.task.scope,sellers:[],activities:[],workflowAvailable:true,canUpdate:false,
  template:{id:'r4-template',versionId:'r4-v',version:1,sourceTaskId:'DLY-009',name:'Management SOP'}
 }));
 await page.route('**/api/tasks-workspace/detail/tasks/task-8/evidence?*',r=>reply(r,{
  ...r24Files(mode),taskId:'task-8',taskRevision:state.task.revision,requirements:{sharedMinimum:0,sharedCount:0,requiredFiles:0,combinedCount:0}
 }));
 await page.route('**/api/tasks-workspace/r4/tasks/task-8',r=>state.denied?reply(r,null,403):reply(r,{
  task:state.task,sellers:[],submissions:state.submissions,reviews:state.reviews,events:state.events,evidence:[]
 }));
 await page.route('**/api/tasks-workspace/r4/tasks/task-8/reviews',r=>{
  const b=r.request().postDataJSON();
  const prior=state.calls.find(x=>x.requestId===b.requestId);
  state.calls.push(b);
  if(prior)return reply(r,{taskId:'task-8',status:state.task.status,revision:state.task.revision,replayed:true});
  expect(b.expectedRevision).toBe(state.task.revision);
  expect(b.submissionId).toBe('sealed-1');
  state.task={...state.task,status:b.decision==='REWORK'?'REWORK':'APPROVED',revision:state.task.revision+1};
  state.reviews.unshift({id:'review-1',decision:b.decision,feedback:b.feedback,reviewedAtUtc:'2026-12-04T08:00:00Z'});
  return state.loseFirst?reply(r,null,503):reply(r,{taskId:'task-8',status:state.task.status,revision:state.task.revision});
 });
 await page.goto(mode==='review'?'/tasks/reviews':'/tasks/my-day');
 await page.getByRole('row').filter({has:page.getByText('Private scoped task 8',{exact:true})}).getByRole('link',{name:mode==='review'?'Review':'Open',exact:true}).click();
 const panel=page.getByTestId('r4-detail');
 await expect(panel.getByText('SEALED MANAGEMENT RESULT',{exact:true})).toBeVisible();
 return {state,panel};
}
test('RS24 management reconnect preserves unsaved employee input and requires current revision',async({page})=>{
 const {state,panel}=await rs24ManagementTask(page,'employee');
 const input=panel.getByPlaceholder('Record the actual deliverable or work result');
 await input.fill('Unsaved employee correction');
 state.task={...state.task,revision:4,output:{value:'New server inventory result'}};
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(panel.getByText('Task revision changed. Review the current record before saving or deciding.')).toBeVisible();
 await expect(input).toHaveValue('Unsaved employee correction');
 page.once('dialog',d=>d.dismiss());
 await panel.getByRole('button',{name:'Load latest revision'}).click();
 await expect(input).toHaveValue('Unsaved employee correction');
 page.once('dialog',d=>d.accept());
 await panel.getByRole('button',{name:'Load latest revision'}).click();
 await expect(input).toHaveValue('New server inventory result');
 await expect(panel.getByText('Task revision changed. Review the current record before saving or deciding.')).toHaveCount(0);
 expect(state.calls).toHaveLength(0);
});
test('RS24 management review replays the exact committed rework command and retains sealed history',async({page})=>{
 const {state,panel}=await rs24ManagementTask(page,'review');
 state.loseFirst=true;
 await panel.getByPlaceholder('Feedback for correction (required for rework)').fill('Include the revised inventory evidence');
 await panel.getByRole('button',{name:'Return for rework'}).click();
 await expect(panel.getByRole('button',{name:'Retry command'})).toBeVisible();
 await panel.getByRole('button',{name:'Retry command'}).click();
 await expect(panel.getByText('Include the revised inventory evidence',{exact:false})).toBeVisible();
 expect(state.calls).toHaveLength(2);
 expect(state.calls[0]).toEqual(state.calls[1]);
 expect(state.calls[0]).toMatchObject({decision:'REWORK',submissionId:'sealed-1',expectedRevision:3});
 await expect(panel.getByText('SEALED MANAGEMENT RESULT',{exact:true})).toBeVisible();
 await expect(panel.getByRole('button',{name:'Approve submitted work'})).toHaveCount(0);
 expect(state.reviews).toHaveLength(1);
});

test('RS24 Buy Box review retries the original command after an approved revision replaces the review panel',async({page})=>{
 await mock(page,{mode:'review'});
 let task={...r24Task('review').task,verificationProviderEnabled:false};
 const commands=[],reviews=[];
 let submission={id:'sealed-buybox-1',revision:3};
 const send=(r,data,status=200)=>r.fulfill({status,json:{success:status===200,data,error:status===503?'Response unconfirmed':undefined}});
 await page.route('**/api/tasks-workspace/detail/tasks/task-1?*',r=>send(r,{...r24Task('review'),task,workflowAvailable:true}));
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence?*',r=>send(r,r24Files('review')));
 await page.route('**/api/tasks-workspace/r5/buy-box/tasks/task-1?*',r=>send(r,{
   task,sellers:[{id:'s1',name:'Seller 1'}],summary:{total:0,openItems:0,verified:0,escalated:0,excluded:0,historicalVerifiedRecovery:0},
   items:[],pagination:{total:0,page:1,limit:50},businessOutcome:'AWAITING_VERIFICATION',submitted:submission,reviews,escalations:[]
 }));
 await page.route('**/api/tasks-workspace/r5/buy-box/tasks/task-1/reviews',r=>{
   const body=r.request().postDataJSON();
   commands.push(body);
   if(commands.length===1){
     expect(body).toMatchObject({expectedRevision:3,submissionId:'sealed-buybox-1',decision:'APPROVE_WORK'});
     task={...task,status:'APPROVED',revision:4};
     reviews.push({id:'review-1',decision:'APPROVE_WORK',feedback:body.feedback,createdAtUtc:'2026-12-04T08:00:00Z'});
     // Simulate a newer view where the prior submission is no longer available to the review controls.
     submission=null;
     return send(r,null,503);
   }
   expect(body).toEqual(commands[0]);
   return send(r,{taskId:task.id,revision:4,status:'APPROVED',decision:'APPROVE_WORK',replayed:true,businessOutcome:'UNCHANGED_REQUIRES_SYSTEM_PROOF'});
 });
 await page.goto('/tasks/reviews');
 await page.getByRole('row').filter({has:page.getByText('Private scoped task 1',{exact:true})}).getByRole('link',{name:'Review',exact:true}).click();
 const frame=page.getByTestId('r5-task-frame');
 await frame.getByRole('button',{name:'Accept submitted work',exact:true}).click();
 await expect(frame.getByRole('button',{name:'Retry same command',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Refresh task',exact:true}).click();
 await expect(frame.getByRole('button',{name:'Accept submitted work',exact:true})).toHaveCount(0);
 await frame.getByRole('button',{name:'Retry same command',exact:true}).click();
 await expect(frame.getByRole('button',{name:'Retry same command',exact:true})).toHaveCount(0);
 await expect(frame.getByText('APPROVE WORK',{exact:true})).toBeVisible();
 await expect(frame.getByText('AWAITING VERIFICATION',{exact:true})).toBeVisible();
 expect(commands).toHaveLength(2);
 expect(reviews).toHaveLength(1);
});

test('R37 Rulesets recurring history retries a failed read and opens only the currently authorized canonical task',async({page})=>{
 await mock(page,{ruleAccess:true});
 const planId='pa_0123456789abcdef01234567',runId='occ-rs26';
 const schema={sources:[{key:'AMAZON_CATALOG',label:'Amazon catalog',fields:{}}],actions:['REPORT'],operators:{},limits:{sellers:100,rows:50000,sample:100},automaticDispatch:{enabled:true,kinds:['SCHEDULE']}};
 await page.route('**/api/rulesets-v2/**',route=>r24Reply(route,new URL(route.request().url()).pathname.endsWith('/schema')?schema:{rules:[],pagination:{page:1,limit:25,total:0},summary:{total:0,active:0,paused:0,draft:0,needsPublication:0}}));
 const plan={id:planId,profileKey:'BUY_BOX_RECOVERY',ruleName:'Recurring offer checks',sellerScope:'ALL_ASSIGNED',revision:0,state:'ACTIVE'};
 const occurrence={id:runId,localDate:'2026-12-08',state:'COMPLETE',assigned:1,tasks:1,blocked:0,pending:0,deferred:0};
 const seller={sellerId:'s1',sellerName:'Assigned seller fixture',state:'ASSIGNED',assigneeName:'Employee One',reviewerName:'Supervisor One',taskId:'task-1',attempts:1};
 let historyFailed=true,taskDenied=false;
 const reads=[];
 await page.route('**/api/tasks-workspace/r18/schedules/**',route=>{
  const url=new URL(route.request().url());
  if(url.pathname.endsWith('/status'))return r24Reply(route,{enabled:true,automaticAdmission:true,portfolioSupported:true,runtimeMode:'OPEN'});
  if(url.pathname.endsWith('/plans'))return r24Reply(route,{plans:[plan],pagination:{page:1,limit:25,total:1}});
  if(url.pathname.endsWith('/plans/'+planId)){
   if(historyFailed){historyFailed=false;return r24Reply(route,null,503);}
   return r24Reply(route,{...plan,config:{frequency:'DAILY',localTime:'10:00',calendarRevision:1,startDate:'2026-12-01',reason:'Reviewed fixture'},
    slots:[occurrence],pagination:{page:1,limit:25,total:1},workRunId:runId,work:[seller],workPagination:{page:1,limit:50,total:1}});
  }
  return r24Reply(route,null,404);
 });
 await page.route('**/api/tasks-workspace/detail/tasks/task-1?*',route=>{
  reads.push(new URL(route.request().url()).searchParams.get('mode'));
  return taskDenied?r24Reply(route,null,403):r24Reply(route,r24Task('management'));
 });
 await page.route('**/api/tasks-workspace/detail/tasks/task-1/evidence?*',route=>r24Reply(route,r24Files('management')));
 await page.goto('/rule-sets?view=task-automation');
 await page.locator('.r18-page').getByRole('button',{name:'Open',exact:true}).click();
 const history=page.getByRole('dialog',{name:'Task rule history'});
 await history.getByRole('button',{name:'Retry history',exact:true}).click();
 await expect(history.getByText(seller.sellerName,{exact:true})).toBeVisible();
 await expect(history.getByText('Employee One',{exact:true})).toBeVisible();
 await expect(history.getByText('Supervisor One',{exact:true})).toBeVisible();
 await history.getByRole('button',{name:'Open task',exact:true}).click();
 const task=page.getByRole('dialog',{name:/Task details/});
 await expect(task.getByRole('heading',{name:'Private scoped task 1'})).toBeVisible();
 await expect(task.getByText('Attach the source report.',{exact:true})).toBeVisible();
 expect(reads.every(mode=>mode==='management')).toBe(true);
 taskDenied=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(task.getByText('You no longer have access to this task.',{exact:true})).toBeVisible();
 await expect(task.getByText('Attach the source report.',{exact:true})).toHaveCount(0);
 await expect(task.getByRole('heading',{name:'Private scoped task 1'})).toHaveCount(0);
});
