import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import { test, expect } from '@playwright/test';

const users = {
  manager: { Id: 'manager', _id: 'manager', firstName: 'Operations', lastName: 'Manager',
    role: {name:'operations_manager'},permissions:['tasks_view','tasks_manage','tasks_approve','tasks_execute'] },
  worker: { Id: 'worker', _id: 'worker', firstName: 'Assigned', lastName: 'Employee',
    role:{name:'employee'},permissions:['tasks_view','tasks_execute'] },
  reviewer: { Id: 'reviewer', _id: 'reviewer', firstName: 'Independent', lastName: 'Reviewer',
    role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve'] },
};
const initialTask = () => ({
  id:'r4-task',templateId:'r4-template',versionId:'r4-version',status:'ASSIGNED',
  revision:1,assignedTo:'worker',reviewerId:'reviewer',title:'Management priorities',
  priority:'P1',dueAtUtc:'2026-12-03T11:00:00.000Z',category:'GENERAL',
  objective:'Confirm the supplier delivery status for this order',
  acceptanceCriteria:'Submit a clear verified delivery status report',
  deliverableKind:'TEXT',deliverableLabel:'Delivery status report',
  minimumEvidence:0,draftRevision:0,output:null,blocker:null,businessOutcome:'NOT_VERIFIED',
});
const version = { id:'r4-version',templateId:'r4-template',version:1,status:'PUBLISHED',name:'Management priorities',
  profileKey:'MANAGEMENT_REQUEST',revision:1,readiness:{policyComplete:true,missingPolicy:[]} };
const definition = { policy:{review:{reviewerId:'reviewer'},assignment:{assigneeIds:['worker']}} };
async function setup(page, role='worker', overrides={}) {
  const actor=users[role],state={task:initialTask(),events:[],requests:[],role,...overrides};
  await page.addInitScript(user=>{
    localStorage.setItem('authToken','r4-test-token');
    localStorage.setItem('user',JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',r=>r.abort());
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    const post=method==='GET'?null:request.postDataJSON();
    if(method!=='GET')state.requests.push({method,path,post});
    const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
    const ok=data=>send({success:true,data});
    if(path==='/api/auth/me')return ok(actor);
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if(path==='/api/tasks-workspace/r14/operations/status')return ok({enabled:true,canManage:role==='manager',canReview:role==='reviewer'});
    if(path==='/api/tasks-workspace/r14/operations/overview')return ok({mode:'employee',asOfUtc:new Date().toISOString(),runtime:{mode:'OPEN'},profiles:[{profileKey:'MANAGEMENT_REQUEST',sourceTaskId:'DLY-009',label:'Management requests',state:'CONFIGURED',counts:{total:1,openCount:1,awaitingReview:0,approved:0},link:'/tasks/management?mode=employee'}],rows:[],counts:{total:1,openCount:1,awaitingReview:0,approved:0,overdue:0,routingRequired:0},pagination:{total:0},actions:[],actionCounts:{total:0,overdue:0,unowned:0},actionPagination:{total:0},verification:[]});
    if(path==='/api/tasks-workspace/r4/status')return ok({enabled:true,profileKey:'MANAGEMENT_REQUEST',renderer:'MANAGEMENT_REQUEST_V1'});
    if(path==='/api/tasks-workspace/r4/tasks')return ok({tasks:role==='manager'?
      [state.task]:role==='reviewer'&&state.task.status==='SUBMITTED'?[state.task]:
      role==='worker'?[state.task]:[],pagination:{page:1,limit:25,hasMore:false}});
    if(path==='/api/tasks-workspace/r4/tasks/r4-task'&&method==='GET')return ok({
      task:state.task,sellers:[{id:'seller-1',marketplace:'amazon.in'}],
      evidence:state.evidence||[],submissions:state.submissions||[],
      reviews:state.reviews||[],events:state.events,
    });
    if(path==='/api/tasks-workspace/r4/tasks/r4-task/commands'&&method==='POST'){
      const newStatus={ACCEPT:'ACCEPTED',START:'IN_PROGRESS',RESTART_REWORK:'IN_PROGRESS',
        SAVE:'IN_PROGRESS',SUBMIT:'SUBMITTED'}[post.action];
      if(!newStatus)return send({success:false,error:'Unsupported command'},400);
      state.task={...state.task,status:newStatus,revision:state.task.revision+1,
        ...(post.action==='SAVE'?{output:post.output,blocker:post.blocker}:{}),
        ...(post.action==='SUBMIT'?{blocker:null}:{})};
      state.events.push({revision:state.task.revision,action:post.action,actorId:actor.Id,createdAtUtc:new Date().toISOString()});
      if(post.action==='SUBMIT')state.submissions=[{id:'submission-1',revision:state.task.revision,
        output:post.output||state.task.output,submittedAtUtc:new Date().toISOString(),hash:'a'.repeat(64)},...(state.submissions||[])];
      return ok({revision:state.task.revision,status:newStatus});
    }
    if(path==='/api/tasks-workspace/r4/tasks/r4-task/reviews'&&method==='POST'){
      state.task={...state.task,status:post.decision==='APPROVE'?'APPROVED':'REWORK',
        revision:state.task.revision+1};
      state.reviews=[{id:'review-1',decision:post.decision,feedback:post.feedback,reviewedAtUtc:new Date().toISOString()}];
      return ok({revision:state.task.revision,status:state.task.status});
    }
    if(path==='/api/tasks-workspace/r4/tasks/r4-task/evidence'&&method==='POST')return ok({revision:state.task.revision+1,evidenceId:'test-evidence'});
    if(path==='/api/tasks-workspace/core/versions')return ok({versions:[version],pagination:{total:1}});
    if(path==='/api/tasks-workspace/core/options')return ok({users:[
      {id:'worker',name:'Assigned Employee',role:'Employee',canExecute:true,canReview:false},
      {id:'reviewer',name:'Independent Reviewer',role:'Manager',canExecute:false,canReview:true},
    ],pagination:{page:1,limit:100,hasMore:false}});
    if(path==='/api/tasks-workspace/core/templates/r4-template/versions/r4-version')return ok({definition,...version});
    if(path==='/api/tasks-workspace/sellers')return ok({sellers:[{Id:'seller-1',Name:'Synthetic seller',Marketplace:'amazon.in'}],pagination:{page:1,limit:50,total:1,hasMore:false}});
    if(path==='/api/tasks-workspace/r4/assignments'&&method==='POST')return ok({id:'new-assignment',status:'ASSIGNED',revision:1});
    if(path==='/api/pems/replacement/employee/status')return ok({enabled:false});
    if(path==='/api/pems/replacement/oversight/status')return ok({enabled:false});
    if(path==='/api/pems/my-day')return ok({actionable:[],waiting:[],reviews:[],doneToday:[]});
    if(path==='/api/pems/instances')return ok({instances:[],pagination:{total:0}});
    if(path==='/api/pems/templates')return ok({templates:[],pagination:{total:0}});
    return ok([]);
  });
 await registerTaskDetailFixture(page,{getTask:()=>state.task,profileKey:"MANAGEMENT_REQUEST",sourceTaskId:"DLY-009",mode:role==='reviewer'?'review':role==='manager'?'management':'employee',enabled:true,sellers:[{id:'seller-1',name:'Synthetic seller'}]});
  return state;
}

test('R4 stays inside the existing Tasks shell and can open from My Day',async({page})=>{
  await setup(page,'worker');
  await page.goto('/tasks/my-day');
  const nav=page.getByRole('navigation',{name:'Tasks sections'});
  await expect(nav.getByRole('link')).toHaveCount(4);
  await expect(nav.getByRole('link',{name:'Task Templates'})).toHaveCount(0);
  await expect(nav.getByRole('link',{name:'Review Queue'})).toHaveCount(0);
  await page.getByRole('tab',{name:'Workflows',exact:true}).click();
  await page.getByRole('tabpanel',{name:'Workflows',exact:true}).getByRole('link',{name:'Open workspace',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Management requests'})).toBeVisible();
  await expect(page.getByTestId('r4-management-workspace')).toBeVisible();
});

test('employee executes a pinned request and submits the deliverable to review',async({page})=>{
  const state=await setup(page,'worker');
  await page.goto('/tasks/management?mode=employee');
  await expect(page.locator('.r4-task-row')).toHaveCount(1);
  await page.locator('.r4-task-row').click();
  await expect(page.getByText('Submit a clear verified delivery status report')).toBeVisible();
  await page.getByRole('button',{name:'Accept assignment'}).click();
  await page.getByRole('button',{name:'Start work'}).click();
  await page.getByPlaceholder('Record the actual deliverable or work result').fill('Supplier delivery confirmed for this order.');
  await page.getByRole('button',{name:'Save draft'}).click();
  await page.getByRole('button',{name:'Submit for independent review'}).click();
  await expect(page.locator('.r4-tag--blue').first()).toContainText('SUBMITTED');
  expect(state.requests.filter(r=>r.path.endsWith('/commands')).map(r=>r.post.action)).toEqual(['ACCEPT','START','SAVE','SUBMIT']);
  expect(state.requests.some(r=>r.post?.output?.value==='Supplier delivery confirmed for this order.')).toBe(true);
});

test('review is independent, scoped, and can return a sealed submission',async({page})=>{
  const state=await setup(page,'reviewer',{
    task:{...initialTask(),status:'SUBMITTED',revision:4,output:{value:'First delivery report'}},
    submissions:[{id:'submission-1',revision:4,output:{value:'First delivery report'},submittedAtUtc:'2026-12-02T10:00:00.000Z',hash:'a'.repeat(64)}],
  });
  await page.goto('/tasks/management?mode=review');
  await page.locator('.r4-task-row').click();
  await expect(page.getByRole('heading',{name:'Independent review'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Return for rework'})).toBeDisabled();
  await page.getByPlaceholder('Feedback for correction (required for rework)').fill('Please provide the updated delivery date.');
  await page.getByRole('button',{name:'Return for rework'}).click();
  expect(state.requests.some(x=>x.path.endsWith('/reviews')&&x.post.decision==='REWORK')).toBe(true);
});

test('manager explicitly assigns without manufacturing a recurring schedule',async({page})=>{
  const state=await setup(page,'manager');
  await page.goto('/tasks/management?mode=manager');
  await expect(page.getByRole('heading',{name:'Assign a management request'})).toBeVisible();
  await page.getByRole('combobox',{name:/Published template version/}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/Management priorities v1/}).click();
  await page.getByRole('combobox',{name:/Assignee/}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/Assigned Employee/}).click();
  await page.getByRole('combobox',{name:/Assigned seller scope/i}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/Synthetic seller/}).click();
  await page.getByPlaceholder('Describe the actual management request').fill('Prepare a review of inventory delivery status.');
  await page.getByPlaceholder('Describe what makes the deliverable acceptable').fill('Record the supplier confirmation and delivery date.');
  await page.getByPlaceholder('e.g. LMS course completion record').fill('Delivery status report');
  await page.locator('input[type=datetime-local]').fill('2026-12-05T15:00');
  await page.getByRole('button',{name:'Assign work',exact:true}).last().click();
  const created=state.requests.find(x=>x.path==='/api/tasks-workspace/r4/assignments');
  expect(created).toBeDefined();
  expect(created.post.sellerIds).toEqual(['seller-1']);
  expect(created.post.category).toBe('GENERAL');
  expect(created.post.dueAtUtc).toMatch(/Z$/);
});

for (const width of [390,768,1024,1366,1920]) {
  test(`R4 management task frame fits the real shell at ${width}px`,async({page},testInfo)=>{
    await page.setViewportSize({width,height:width===390?844:1000});
    await setup(page,'worker');await page.goto('/tasks/management?mode=employee');
    await page.locator('.r4-task-row').click();
    await expect(page.getByTestId('r4-detail')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    await page.screenshot({path:testInfo.outputPath(`r4-${width}.png`),fullPage:true});
  });
}
