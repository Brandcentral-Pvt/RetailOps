import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';

// Browser cases run the actual RetailOps application shell, with synthetic
// network responses. Real SQL, migration guards and ACL are covered separately.
const actors={
  manager:{Id:'manager',_id:'manager',firstName:'Ops',lastName:'Manager',role:{name:'operations_manager'},
    permissions:['tasks_view','tasks_manage','tasks_execute','tasks_approve']},
  worker:{Id:'worker',_id:'worker',firstName:'Assigned',lastName:'Employee',role:{name:'employee'},
    permissions:['tasks_view','tasks_execute']},
  colleague:{Id:'colleague',_id:'colleague',firstName:'Peer',lastName:'Recipient',role:{name:'employee'},
    permissions:['tasks_view','tasks_execute']},
};
const task=()=>({id:'task-1',title:'Management priorities',category:'GENERAL',status:'IN_PROGRESS',
  reviewerId:'reviewer',assignedTo:'worker',revision:4,priority:'P1',
  dueAtUtc:'2026-12-08T09:00:00.000Z',versionId:'version-1',objective:'Confirm supplier delivery date',
  acceptanceCriteria:'Provide actual confirmation to the named manager',
  deliverableKind:'TEXT',deliverableLabel:'Confirmed status',minimumEvidence:0,output:{value:'Pending'},
  blocker:null,draftRevision:1,businessOutcome:'NOT_VERIFIED'});
const calendar=()=>({id:'cal-ci',name:'Operations Calendar',timeZone:'Asia/Kolkata',revision:1,
  definition:{name:'Operations Calendar',timeZone:'Asia/Kolkata',
    workingDays:[1,2,3,4,5],startLocal:'09:00',endLocal:'18:00',closedDates:['2026-12-03']},
  hash:'f'.repeat(64)});
const options=[{id:'colleague',name:'Peer Recipient',role:'Employee'},{id:'worker',name:'Assigned Employee',role:'Employee'}];
async function setup(page,actorName='worker'){
  const actor=actors[actorName],state={task:task(),handoffs:[],writes:[],calendar:calendar()};
  await page.addInitScript(user=>{
    localStorage.setItem('authToken','r4-coordination-synthetic');
    localStorage.setItem('user',JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',route=>route.abort());
  await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname,method=req.method();
    const body=method==='GET'?null:req.postDataJSON();
    if(method!=='GET')state.writes.push({path,method,body});
    const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
    const ok=data=>send({success:true,data});
    if(path==='/api/auth/me')return ok(actor);
    if(path==='/api/tasks-workspace/r4/status')return ok({enabled:true,admissionReady:true});
    if(path==='/api/tasks-workspace/r4/calendars/status')return ok({enabled:true,forecastOnly:true,automaticAdmission:false});
    if(path==='/api/tasks-workspace/r4/tasks')return ok({tasks:actorName==='colleague'?[]:[state.task],
      pagination:{page:1,limit:25,total:1}});
    if(path==='/api/tasks-workspace/r4/tasks/task-1')return ok({task:state.task,sellers:[{id:'s1',marketplace:'amazon.in'}],
      evidence:[],submissions:[],reviews:[],events:[]});
    if(path==='/api/tasks-workspace/r4/tasks/task-1/handoffs'&&method==='GET')
      return ok({handoffs:state.handoffs,pagination:{page:1,limit:25,total:state.handoffs.length}});
    if(path==='/api/tasks-workspace/r4/tasks/task-1/eligible-people')return ok({people:options});
    if(path==='/api/tasks-workspace/r4/tasks/task-1/handoffs'&&method==='POST'){
      state.handoffs.push({id:'handoff-1',taskId:'task-1',revision:0,state:'REQUESTED',
        requestedBy:actor.Id,...body.handoff});
      state.task={...state.task,revision:state.task.revision+1};
      return ok({id:'handoff-1',state:'REQUESTED',revision:0,taskRevision:state.task.revision});
    }
    if(path==='/api/tasks-workspace/r4/handoffs/inbox'){
      return ok({items:[{handoffId:'handoff-1',taskId:'task-1',title:'Scoped assignment',
        requestedAction:'Confirm supplier delivery date',recipientKind:'INTERNAL',
        recipientUserId:'colleague',ownerId:'worker',requestedBy:'worker',
        state:'REQUESTED',revision:0,dueAtUtc:'2026-12-08T09:00:00.000Z',
        nextAction:'Send the confirmation to the BM',reason:'Needs supplier information'}]});
    }
    if(path==='/api/tasks-workspace/r4/handoffs/handoff-1/transitions')return ok({
      id:'handoff-1',state:body.toState,revision:body.expectedRevision+1,taskRevision:state.task.revision+1});
    if(path==='/api/tasks-workspace/r4/calendars'&&method==='GET')
      return ok({calendars:[state.calendar],pagination:{page:1,limit:25,total:1}});
    if(path==='/api/tasks-workspace/r4/calendars/cal-ci/versions')
      return ok({calendarId:'cal-ci',revision:1,versions:[{id:'version-1',revision:1,hash:'f'.repeat(64),
        createdAtUtc:'2026-12-02T10:00:00.000Z'}]});
    if(path==='/api/tasks-workspace/r4/calendars/preview'){
      return ok({calendarId:'cal-ci',calendarRevision:1,timeZone:'Asia/Kolkata',frequency:body.policy.frequency,
        occurrences:[{occurrenceKey:'schedule:2026-12-03',localDate:'2026-12-03',atUtc:'2026-12-03T04:30:00.000Z',
          disposition:'DEFERRED',reason:'CALENDAR_CLOSED'}]});
    }
    if(path==='/api/pems/replacement/employee/status')return ok({enabled:false});
    if(path==='/api/pems/replacement/oversight/status')return ok({enabled:false});
    if(path==='/api/pems/my-day')return ok({actionable:[],reviews:[],waiting:[],doneToday:[]});
    if(path==='/api/pems/instances')return ok({instances:[],pagination:{total:0}});
    if(path==='/api/pems/templates')return ok({templates:[],pagination:{total:0}});
    return ok([]);
  });
 await registerTaskDetailFixture(page,{getTask:()=>state.task,profileKey:"MANAGEMENT_REQUEST",sourceTaskId:"DLY-009",mode:actorName==='manager'?'management':'employee',enabled:true});
  return state;
}

test('employee creates a real accountable handoff inside the management task frame',async({page})=>{
  const state=await setup(page,'worker');
  await page.goto('/tasks/management?mode=employee');
  await page.locator('.r4-task-row').click();
  await expect(page.getByTestId('r4-handoffs')).toBeVisible();
  await page.getByRole('button',{name:'Request a handoff'}).click();
  await page.getByPlaceholder('What specifically must the recipient do?')
    .fill('Confirm the supplier delivery date directly');
  await page.getByRole('combobox',{name:/Authorized recipient/}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Peer Recipient'}).click();
  await page.locator('.r4-handoff-new input[type=datetime-local]').fill('2026-12-08T15:00');
  await page.getByRole('textbox',{name:/Next action after handoff/})
    .fill('Send the confirmed delivery date to the manager');
  await page.getByRole('textbox',{name:/Why the handoff is needed/})
    .fill('Only this colleague can confirm the supplier information');
  await page.getByRole('button',{name:'Create accountable handoff'}).click();
  await expect(page.getByText('Confirm the supplier delivery date directly')).toBeVisible();
  expect(state.writes.find(x=>x.path.endsWith('/handoffs'))?.body.handoff.recipient)
    .toEqual({kind:'INTERNAL',userId:'colleague'});
});

test('recipient inbox shows only assigned handoff and accepts it without exposing the parent brief',async({page})=>{
  const state=await setup(page,'colleague');
  await page.goto('/tasks/management?mode=handoffs');
  await expect(page.getByTestId('r4-handoff-inbox')).toBeVisible();
  await expect(page.getByText('Confirm supplier delivery date')).toBeVisible();
  await expect(page.getByText('Provide actual confirmation to the named manager')).toHaveCount(0);
  await page.getByRole('button',{name:'ACCEPTED'}).click();
  const action=state.writes.find(x=>x.path==='/api/tasks-workspace/r4/handoffs/handoff-1/transitions');
  expect(action?.body.toState).toBe('ACCEPTED');
});

test('manager previews the explicitly configured calendar without scheduling work',async({page})=>{
  const state=await setup(page,'manager');
  await page.goto('/tasks/management?mode=calendar');
  await expect(page.getByTestId('r4-business-calendars')).toBeVisible();
  await page.getByRole('combobox',{name:/Saved calendar/}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Operations Calendar'}).click();
  await page.locator('.r4-calendar input[type=time]').last().fill('10:00');
  await page.getByRole('combobox',{name:/Missed run handling/}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Record missed, no backfill'}).click();
  await page.locator('.r4-calendar input[type=date]').fill('2026-12-02');
  await page.getByRole('button',{name:'Preview approved occurrence dates'}).click();
  await expect(page.locator('.r4-calendar-table')).toContainText('CALENDAR_CLOSED');
  const preview=state.writes.find(x=>x.path==='/api/tasks-workspace/r4/calendars/preview');
  expect(preview.body.policy.timeZone).toBe('Asia/Kolkata');
  expect(state.writes.some(x=>x.path.includes('/assignments')||x.path.includes('/occurrences'))).toBe(false);
});

for(const width of [390,768,1366,1920]){
  test(`coordination workspaces fit the actual app shell at ${width}px`,async({page},testInfo)=>{
    await page.setViewportSize({width,height:width===390?844:1000});
    await setup(page,'manager');
    await page.goto('/tasks/management?mode=calendar');
    await expect(page.getByTestId('r4-business-calendars')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width+1);
    await page.screenshot({path:testInfo.outputPath(`calendar-${width}.png`),fullPage:true});
  });
}
