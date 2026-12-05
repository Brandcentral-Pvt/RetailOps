import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';
const people={
  employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',
    role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']},
  reviewer:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Manager',
    role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']},
  manager:{Id:'admin',_id:'admin',firstName:'Operations',lastName:'Manager',
    role:{name:'super_admin'},permissions:['tasks_view','tasks_manage','tasks_execute','tasks_approve']}
};
const task=()=>({id:'asp-task',title:'ASP Monitoring & Price Check',status:'ASSIGNED',
  reviewStatus:'NOT_REVIEWED',revision:1,assignedTo:'worker',reviewerId:'reviewer',
  dueAtUtc:'2026-12-15T10:00:00.000Z'});
const item=()=>({id:'item1',sellerId:'s1',marketplace:'amazon.in',asin:'B000000001',
  catalogId:'a1',approvedPrice:'100.00',observedPrice:null,delta:null,
  status:null,baselineId:'baseline1',approvedVersion:'AC-2026-12',
  taxBasis:'INCLUSIVE',unitBasis:'EACH',effectiveAtUtc:'2026-12-01T00:00:00.000Z',
  accountingReceipt:'accounting-approval-01',documentHash:'a'.repeat(64)});
async function fixture(page,mode='employee',{enabled=true}={}){
  const actor=people[mode],data={
    task:task(),item:item(),submitted:null,reviews:[],handoffs:[],rechecks:[],calls:[]
  };
  await page.addInitScript(u=>{
    localStorage.setItem('authToken','r7-contract');
    localStorage.setItem('user',JSON.stringify(u));
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',route=>route.abort());
  await page.route('**/api/**',route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname,method=req.method();
    const body=method==='GET'?null:req.postDataJSON();
    data.calls.push({path:p,method,body});
    const send=(value,status=200)=>route.fulfill({
      status,contentType:'application/json',body:JSON.stringify({success:status<400,data:value})
    });
    if(p==='/api/auth/me')return send(actor);
    if(p==='/api/tasks-workspace/r7/asp/status')return send({enabled,
      profileKey:'ASP_RECONCILIATION',accountingProviderCertified:false,
      livePriceRecheckCertified:false,marketplaceWriteEnabled:false});
    if(p==='/api/tasks-workspace/r7/asp/tasks'&&method==='GET')return send({
      tasks:mode!=='reviewer'||['SUBMITTED','APPROVED'].includes(data.task.status)
        ?[data.task]:[],
      pagination:{page:1,limit:25,hasMore:false}});
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/sealed-sheet'&&method==='GET')
      return send({taskId:'asp-task',submission:data.submitted,complete:!!data.submitted,
        rows:[data.item],reviewable:data.task.status==='SUBMITTED',
        businessCorrectionVerified:false});
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task'&&method==='GET')return send({
      task:data.task,sellers:[{id:'s1',marketplace:'amazon.in'}],
      policy:{currency:'INR',tolerancePaise:500,taxBasis:'INCLUSIVE',unitBasis:'EACH',
        observationSources:['BRAND_CENTRAL','RETAILOPS']},
      items:[data.item],pagination:{page:1,limit:50,total:1},
      pageSummary:{EXCEPTION:data.item.status==='EXCEPTION'?1:0},
      submitted:data.submitted,reviews:data.reviews,handoffs:data.handoffs,
      rechecks:data.rechecks,liveAccountingConnected:false,autoPriceWrite:false,
      certifiedCorrection:false});
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/commands'&&method==='POST'){
      const next={ACCEPT:'ACCEPTED',START:'IN_PROGRESS',RESTART_REWORK:'IN_PROGRESS',
        SUBMIT:'SUBMITTED'};
      data.task={...data.task,status:next[body.action],revision:data.task.revision+1};
      if(body.action==='SUBMIT')data.submitted={id:'sealed1',revision:data.task.revision};
      return send({status:data.task.status,revision:data.task.revision,
        submissionId:data.submitted?.id});
    }
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/observations'&&method==='POST'){
      const diff=Math.round(Number(body.observation.price)*100)-10000;
      data.item={...data.item,observedPrice:body.observation.price,
        delta:(diff/100).toFixed(2),
        status:Math.abs(diff)>500?'EXCEPTION':'IN_TOLERANCE',
        caseId:Math.abs(diff)>500?'case1':null,
        observedReceipt:body.observation.receiptId,
        observedSource:body.observation.source};
      data.task={...data.task,revision:data.task.revision+1};
      return send({classification:data.item.status,revision:data.task.revision});
    }
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/reviews'&&method==='POST'){
      data.reviews=body.decisions.map((d,i)=>({...d,id:'review'+i}));
      data.task={...data.task,status:body.decisions.some(d=>d.decision==='RETURN_REWORK')
        ?'REWORK':'APPROVED',revision:data.task.revision+1};
      return send({status:data.task.status,revision:data.task.revision,
        businessCorrectionsVerified:0});
    }
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/handoffs'&&method==='POST'){
      data.handoffs.push({id:'handoff1',itemId:'item1',caseId:'case1',state:'REQUESTED',
        ownerId:'worker',recipientName:body.recipientName,
        externalReference:body.externalReference,expectedPaise:10000,
        deadlineAtUtc:body.dueAtUtc});
      data.task.revision++;
      return send({id:'handoff1',state:'REQUESTED',revision:data.task.revision,
        externalMessageSent:false});
    }
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/handoffs/handoff1/report'&&method==='POST'){
      data.handoffs[0]={...data.handoffs[0],state:'CORRECTION_REPORTED',
        latestReceipt:body.receiptId};
      data.task.revision++;
      return send({state:'CORRECTION_REPORTED',revision:data.task.revision,
        independentlyVerified:false});
    }
    if(p==='/api/tasks-workspace/r7/asp/tasks/asp-task/handoffs/handoff1/recheck'&&method==='POST'){
      data.rechecks.push({id:'recheck1',itemId:'item1',handoffId:'handoff1',
        pricePaise:10500,status:'RECHECK_REPORTED_WITHIN_TOLERANCE',
        receipt:body.observation.receiptId,observedAtUtc:body.observation.observedAtUtc});
      data.task.revision++;
      return send({status:'RECHECK_REPORTED_WITHIN_TOLERANCE',
        independentlyVerified:false,priceCaseClosed:false});
    }
    if(p==='/api/tasks-workspace/core/versions')return send({versions:[{
      id:'v7',templateId:'t7',name:'Reviewed ASP version',version:1,
      profileKey:'ASP_RECONCILIATION',status:'PUBLISHED',revision:1
    }]});
    if(p==='/api/tasks-workspace/core/templates/t7/versions/v7')return send({
      definition:{policy:{assignment:{assigneeIds:['worker']},
        review:{reviewerId:'reviewer'}}}
    });
    if(p==='/api/tasks-workspace/r7/asp/templates/v7/policy')return send({
      config:{currency:'INR',taxBasis:'INCLUSIVE',unitBasis:'EACH',tolerancePaise:500}
    });
    if(p==='/api/tasks-workspace/core/options')return send({users:[
      {id:'worker',name:'Brand manager',canExecute:true},
      {id:'reviewer',name:'Line manager',canReview:true}
    ]});
    if(p==='/api/tasks-workspace/sellers')return send({sellers:[
      {Id:'s1',Name:'Price seller',Marketplace:'amazon.in'}
    ],pagination:{page:1,limit:50,total:1,hasMore:false}});
    if(p==='/api/tasks-workspace/r7/asp/templates/v7/baselines'&&method==='POST')
      return send({imported:body.rows.length,immutable:true});
    if(p==='/api/tasks-workspace/r7/asp/assignments'&&method==='POST')
      return send({id:'asp-task',status:'ASSIGNED',revision:1});
    if(p==='/api/tasks-workspace/r4/status')return send({enabled:false});
    if(p==='/api/tasks-workspace/r5/buy-box/status')return send({enabled:false});
    if(p==='/api/tasks-workspace/r6/oos-work/status')return send({enabled:false});
    return send([]);
  });
 await registerTaskDetailFixture(page,{getTask:()=>data.task,profileKey:"ASP_RECONCILIATION",sourceTaskId:"DLY-003",mode:mode,enabled:enabled});
  return data;
}
test('employee records ASP evidence and submits an exception without automatic price correction',async({page})=>{
 const data=await fixture(page,'employee');
 await page.goto('/tasks/asp?mode=employee');
 await expect(page.getByRole('heading',{name:'ASP monitoring and price reconciliation'})).toBeVisible();
 await page.getByText('ASP Monitoring & Price Check',{exact:true}).click();
 await page.getByRole('button',{name:'Accept work'}).click();
 await page.getByRole('button',{name:'Start comparison'}).click();
 await page.getByRole('button',{name:'Observe'}).click();
 const form=page.getByTestId('r7-source-form');
 await form.getByPlaceholder('0.00').fill('105.01');
 await form.locator('label.r7-field').filter({hasText:'Price source'})
   .locator('.ant-select').click();
 await page.getByText('BRAND CENTRAL',{exact:true}).last().click();
 await form.locator('input[type="datetime-local"]').fill('2026-12-03T10:00');
 await form.locator('label.r7-field').filter({hasText:'Portal or report receipt'})
   .locator('input').fill('brand-report-101');
 await form.locator('label.r7-field').filter({hasText:'Source evidence notes'})
   .locator('textarea').fill('Source report confirms the displayed marketplace ASP');
 await form.getByRole('button',{name:'Record ASP observation'}).click();
 await expect(page.getByText('₹5.01',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Submit sealed dispute sheet'}).click();
 await expect(page.getByTestId('r7-task-frame').getByText('SUBMITTED',{exact:true})).toBeVisible();
 expect(data.task.status).toBe('SUBMITTED');
 expect(data.calls.some(x=>x.body?.observation?.providerProof)).toBe(false);
});
test('line manager reviews a mismatched row without claiming price correction',async({page})=>{
 const data=await fixture(page,'reviewer');
 data.task.status='SUBMITTED';data.submitted={id:'sealed1'};
 data.item={...data.item,status:'EXCEPTION',observedPrice:'105.01',
   delta:'5.01',caseId:'case1'};
 await page.goto('/tasks/asp?mode=review');
 await page.getByText('ASP Monitoring & Price Check',{exact:true}).click();
 const panel=page.getByTestId('r7-review');
 await expect(panel).toBeVisible();
 await panel.locator('.ant-select').click();
 await page.getByText('Approve dispute',{exact:true}).last().click();
 await panel.getByRole('button',{name:'Record reviewed dispute rows'}).click();
 await expect(page.getByTestId('r7-task-frame').getByText('APPROVED',{exact:true})).toBeVisible();
 expect(data.reviews[0].decision).toBe('APPROVE_DISPUTE');
 expect(data.calls.filter(x=>x.path.includes('/reviews')&&x.method==='POST')
   .every(x=>!x.body?.marketplacePriceUpdated)).toBe(true);
});
test('manager imports attributable approved prices without a guessed source',async({page})=>{
 const data=await fixture(page,'manager');
 await page.goto('/tasks/asp?mode=management');
 await page.locator('label.r7-field').filter({hasText:/^DLY-003 canonical template version/})
   .locator('.ant-select').click();
 await page.getByText('Reviewed ASP version v1 (PUBLISHED)').click();
 const input=page.locator('label.r7-field')
   .filter({hasText:'Accounting Central approved-price JSON rows'}).locator('textarea');
 await input.fill(JSON.stringify([{
   sellerId:'s1',marketplace:'amazon.in',catalogId:'a1',asin:'B000000001',
   price:'100.00',currency:'INR',taxBasis:'INCLUSIVE',unitBasis:'EACH',
   effectiveAtUtc:'2026-12-01T00:00:00.000Z',
   approvedVersion:'AC-2026-12',accountingReceipt:'source-approval-01',
   documentHash:'a'.repeat(64)
 }]));
 await page.getByRole('button',{name:'Import immutable approved baseline rows'}).click();
 const call=data.calls.find(x=>x.path==='/api/tasks-workspace/r7/asp/templates/v7/baselines'
   &&x.method==='POST');
 expect(call.body.rows[0].accountingReceipt).toBe('source-approval-01');
 expect(call.body.rows[0].documentHash).toHaveLength(64);
});
test('disabled R7 workflow does not expose pricing tasks',async({page})=>{
 await fixture(page,'employee',{enabled:false});
 await page.goto('/tasks/asp?mode=employee');
 await expect(page.getByText('Canonical ASP reconciliation is disabled')).toBeVisible();
 await expect(page.getByTestId('r7-task-list')).toHaveCount(0);
});
test('mobile ASP comparisons are horizontally scrollable without hiding source identity',async({page})=>{
 await fixture(page,'employee');
 await page.setViewportSize({width:390,height:844});
 await page.goto('/tasks/asp?mode=employee');
 await page.getByText('ASP Monitoring & Price Check',{exact:true}).click();
 await expect(page.getByTestId('r7-asp-task')).toBeVisible();
 await expect(page.getByText('B000000001')).toBeVisible();
 await expect(page.locator('.ant-table-content').first()).toBeVisible();
});
