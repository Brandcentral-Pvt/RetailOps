import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import * as XLSX from 'xlsx';

const actors={
  employee:{Id:'worker',_id:'worker',firstName:'Assigned',lastName:'BM',
    role:{name:'employee'},permissions:['tasks_view','tasks_execute']},
  reviewer:{Id:'reviewer',_id:'reviewer',firstName:'Independent',lastName:'Reviewer',
    role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']},
  manager:{Id:'admin',_id:'admin',firstName:'Operations',lastName:'Admin',
    role:{name:'super_admin'},permissions:['tasks_view','tasks_manage','tasks_execute','tasks_approve']},
};
const item=()=>({id:'item-a',sellerId:'s1',marketplace:'amazon.in',catalogId:'catalog-a',
  asin:'B000000001',brand:'Brand A',sellerName:'Synthetic seller',sku:'SKU-A1',currentPrice:199.5,channelPrice:null,stockLevel:0,availabilityStatus:'Unavailable',availability:'Out of stock',recordedSoldBy:'Recorded merchant',proofStatus:'PENDING',remarks:'Check stock with seller',outcome:'OPEN',baselineObservationId:'candidate-a',
  verifiedProofId:null,incidentId:null,disposition:null,suspectedCause:null,
  verificationState:null,attemptCount:0,verificationDeadline:null});
const task=()=>({id:'task-r5',title:'Buy Box Monitoring & Recovery',status:'ASSIGNED',
  reviewStatus:'NOT_REVIEWED',assignedTo:'worker',reviewerId:'reviewer',revision:1,
  dueAtUtc:'2026-12-05T09:00:00.000Z',versionId:'r5-version',policyHash:'a'.repeat(64),
  verificationDelayMinutes:10,trustedProofRequired:true,verificationProviderEnabled:false});
const versions=[{id:'r5-version',templateId:'tpl-r5',name:'Buy Box Recovery Policy',
  version:1,status:'DRAFT',revision:0,profileKey:'BUY_BOX_RECOVERY',
  readiness:{policyComplete:true,missingPolicy:[]}}];
function matchingItems(state,{search,stock}){
  const rows=state.items??[state.item];
  return rows.filter(row=>
    (!search||[row.asin,row.sku,row.sellerName].some(value=>value?.includes(search)))&&
    (!stock||(stock==='OUT_OF_STOCK'&&row.stockLevel===0)||(stock==='IN_STOCK'&&row.stockLevel>0)));
}
async function setup(page,role='employee',overrides={}){
  const actor=actors[role],state={actor,task:task(),item:item(),actions:[],reads:[],writes:[],
    submitted:null,reviews:[],escalations:[],versions:structuredClone(versions),...overrides};
  await page.addInitScript(user=>{
    localStorage.setItem('authToken','synthetic-r5-token');
    localStorage.setItem('user',JSON.stringify(user));
    localStorage.setItem('retailops_onboarding_complete','true');
    sessionStorage.setItem('landing.myday','1');
  },actor);
  await page.route('**/socket.io/**',r=>r.abort());
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    const payload=method==='GET'?null:path.endsWith('/bulk-update')?request.postData():request.postDataJSON();
    if(method==='GET')state.reads.push(path);else state.writes.push({path,method,payload});
    const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
    const ok=data=>send({success:true,data});
    const rejected=(status,code,error)=>send({success:false,code,error},status);
    if(path==='/api/auth/me')return ok(actor);
    if (path === '/api/pems/r15/cutover/status') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{mode:'COMPATIBLE',epoch:0,installed:true}})});
    if(path==='/api/tasks-workspace/r14/operations/status')return ok({enabled:true,canManage:role==='manager',canReview:role==='reviewer'});
    if(path==='/api/tasks-workspace/r14/operations/overview')return ok({mode:'employee',asOfUtc:new Date().toISOString(),runtime:{mode:'OPEN'},profiles:[{profileKey:'BUY_BOX_RECOVERY',sourceTaskId:'DLY-002',label:'Buy Box recovery',state:'CONFIGURED',counts:{total:1,openCount:1,awaitingReview:0,approved:0},link:'/tasks/buy-box?mode=employee'}],rows:[],counts:{total:1,openCount:1,awaitingReview:0,approved:0,overdue:0,routingRequired:0},pagination:{total:0},actions:[],actionCounts:{total:0,overdue:0,unowned:0},actionPagination:{total:0},verification:[]});
    if(path==='/api/tasks-workspace/r5/buy-box/status')return ok({enabled:true,
      profileKey:'BUY_BOX_RECOVERY',trustedProofAdapter:false,admissionReady:true});
    if(path==='/api/tasks-workspace/r5/buy-box/tasks'&&method==='GET'){
      return ok({tasks:role==='manager'||role==='employee'||(role==='reviewer'&&state.task.status==='SUBMITTED')
        ?[{id:state.task.id,status:state.task.status,revision:state.task.revision,
          title:state.task.title,reviewerId:state.task.reviewerId,
          dueAtUtc:state.task.dueAtUtc}]:[],pagination:{page:1,limit:25,total:1}});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5/export'&&method==='POST'){
      const matches=matchingItems(state,payload.filters);
      const rows=payload.itemIds?matches.filter(row=>payload.itemIds.includes(row.id)):matches;
      const values=[['ASIN','Seller'],...rows.map(row=>[row.asin,row.sellerName])];
      const {format}=payload,fileName='buy-box-affected-task-r5.'+format;
      if(format==='json')return ok({format,fileName,count:rows.length,data:rows});
      if(format==='csv')return ok({format,fileName,count:rows.length,data:values.map(row=>row.join(',')).join('\r\n')});
      const workbook=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet(values),'Affected ASINs');
      return ok({format,fileName,count:rows.length,encoding:'base64',data:XLSX.write(workbook,{type:'base64',bookType:'xlsx'})});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5'&&method==='GET'){
      const matched=matchingItems(state,Object.fromEntries(url.searchParams));
      const currentPage=Number(url.searchParams.get('page')||1),limit=Number(url.searchParams.get('limit')||50);
      return ok({task:state.task,sellers:[{id:'s1',marketplace:'amazon.in',name:'Synthetic seller'}],
        summary:{needsAction:state.item.outcome==='OPEN'&&!state.actions.length?1:0,total:1,pinnedTotal:2,historicalVerifiedRecovery:state.item.outcome==='VERIFIED'?2:1,openItems:state.item.outcome==='OPEN'?1:0,
          verified:state.item.outcome==='VERIFIED'?1:0,
          escalated:state.item.outcome==='ESCALATED'?1:0,excluded:0},
        items:matched.slice((currentPage-1)*limit,currentPage*limit),pagination:{page:currentPage,limit,total:matched.length},
        submitted:state.submitted,reviews:state.reviews,
        escalations:state.escalations,businessOutcome:state.item.outcome==='VERIFIED'?'VERIFIED_RESOLVED':'AWAITING_VERIFICATION'});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5/items/item-a'&&method==='GET')
      return ok({itemId:'item-a',opening:{id:'candidate-a',diagnostic:'FRESHNESS_NOT_ESTABLISHED',
        observedAtUtc:null},actions:state.actions,attempts:[]});
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5/bulk-update'&&method==='POST'){
      expect(request.headers()['content-type']).toContain('multipart/form-data');
      expect(payload).toContain('resolution.xlsx');
      state.actions.push({id:'bulk-action'});state.item={...state.item,remarks:'Stock confirmed by seller',actionId:'bulk-action'};state.task={...state.task,revision:state.task.revision+1};
      return ok({updatedCount:1,skippedCount:0,errorCount:0,remainingActions:0,revision:state.task.revision,errors:[]});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5/actions'&&method==='POST'){
      if(!state.task.status||state.task.status!=='IN_PROGRESS')return rejected(409,'TASKS_CORE_CONFLICT','Task not active');
      state.actions.push({...payload.item,id:'action-1',createdAtUtc:new Date().toISOString()});
      state.item={...state.item,disposition:payload.item.disposition,
        suspectedCause:payload.item.reason};
      state.task={...state.task,revision:state.task.revision+1};
      return ok({actionId:'action-1',revision:state.task.revision,status:'IN_PROGRESS'});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5/commands'&&method==='POST'){
      const next={ACCEPT:'ACCEPTED',START:'IN_PROGRESS',SUBMIT:'SUBMITTED',
        RESTART_REWORK:'IN_PROGRESS'}[payload.action];
      if(!next)return rejected(400,'TASKS_CONTRACT_INVALID','Unknown transition');
      if(payload.action==='SUBMIT'&&!state.actions.length)
        return rejected(400,'TASKS_CONTRACT_INVALID','Diagnose affected ASIN');
      state.task={...state.task,status:next,revision:state.task.revision+1};
      if(payload.action==='SUBMIT'){
        state.submitted={id:'submitted-1',revision:state.task.revision};
        state.item={...state.item,verificationState:'PENDING'};
      }
      return ok({taskId:state.task.id,status:next,revision:state.task.revision,jobCount:payload.action==='SUBMIT'?1:0});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/tasks/task-r5/reviews'&&method==='POST'){
      state.reviews.unshift({id:'review-r5',decision:payload.decision,feedback:payload.feedback,
        createdAtUtc:new Date().toISOString()});
      state.task={...state.task,status:payload.decision==='APPROVE_WORK'?'APPROVED':'REWORK',
        revision:state.task.revision+1};
      return ok({status:state.task.status,revision:state.task.revision,
        businessOutcome:'UNCHANGED_REQUIRES_SYSTEM_PROOF'});
    }
    if(path==='/api/tasks-workspace/core/versions')return ok({versions:state.versions,pagination:{page:1,limit:25,total:1}});
    if(path==='/api/tasks-workspace/core/templates/tpl-r5/versions/r5-version'){
      return ok({definition:{profileKey:'BUY_BOX_RECOVERY',name:'Buy Box Recovery Policy',priority:'P1',activities:[],policy:{
        assignment:{assigneeIds:['worker']},review:{reviewerId:'reviewer'},schedule:{frequency:'MANUAL'}}},...state.versions[0]});
    }
    if(path==='/api/tasks-workspace/core/options')return ok({users:[
      {id:'worker',name:'Assigned BM',canExecute:true,canReview:false},
      {id:'reviewer',name:'Independent Reviewer',canExecute:false,canReview:true},
    ],pagination:{page:1,limit:100,total:2}});
    if(path==='/api/tasks-workspace/sellers')return ok({sellers:[{
      Id:'s1',Name:'Synthetic seller',Marketplace:'amazon.in'},
      {Id:'s2',Name:'Other seller',Marketplace:'amazon.in'}],pagination:{page:1,limit:50,total:2,hasMore:false}});
    if(path==='/api/tasks-workspace/r5/buy-box/templates/r5-version/publish'&&method==='POST'){
      state.versions[0]={...state.versions[0],status:'PUBLISHED',revision:1};
      return ok({status:'PUBLISHED',revision:1});
    }
    if(path==='/api/tasks-workspace/r5/buy-box/templates/r5-version/policy'&&method==='GET')return ok({
      versionId:'r5-version',status:'PUBLISHED',config:{
        merchantMappings:[],catalogMonitoring:true},hash:'a'.repeat(64)});
    if(path==='/api/tasks-workspace/r5/buy-box/assignments'&&method==='POST')return ok({id:'new-task',revision:1,status:'ASSIGNED'});
    if(path==='/api/pems/replacement/employee/status')return ok({enabled:false});
    if(path==='/api/pems/replacement/oversight/status')return ok({enabled:false});
    if(path==='/api/tasks-workspace/r4/status')return ok({enabled:false});
    if(path==='/api/pems/my-day')return ok({actionable:[],waiting:[],doneToday:[],reviews:[]});
    if(path==='/api/pems/templates')return ok({templates:[],pagination:{total:0}});
    if(path==='/api/pems/instances')return ok({instances:[],pagination:{total:0}});
    return ok([]);
  });
 await registerTaskDetailFixture(page,{getTask:()=>state.task,profileKey:"BUY_BOX_RECOVERY",sourceTaskId:"DLY-002",mode:role==='reviewer'?'review':role==='manager'?'management':'employee',enabled:true});
  return state;
}
test('R5 is discoverable inside My Day without a sixth top-level Tasks section',async({page})=>{
  await setup(page,'employee');
  await page.goto('/tasks/my-day');
  const nav=page.getByRole('navigation',{name:'Tasks sections'});
  await expect(nav.getByRole('link')).toHaveCount(4);
  await page.getByRole('tab',{name:'Workflows',exact:true}).click();
  await page.getByRole('tabpanel',{name:'Workflows',exact:true}).getByRole('link',{name:'Open workspace',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Buy Box monitoring and recovery'})).toBeVisible();
});
test('employee cannot submit without a diagnosis and can submit without claiming recovery',async({page})=>{
  const state=await setup(page,'employee');
  await page.goto('/tasks/buy-box?mode=employee');
  await page.locator('.r5-task-entry').click();
  await expect(page.getByTestId('r5-task-frame')).toBeVisible();
  await expect(page.getByText('Automatic recovery proof is unavailable')).toBeVisible();
  await expect(page.getByText('Verified recovery',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Accept monitoring'}).click();
  await page.getByRole('button',{name:'Start monitoring'}).click();
  await expect(page.getByRole('button',{name:'Submit and schedule verification'})).toBeDisabled();
  await expect(page.getByText('1 affected ASIN(s) need a saved resolution action before submission.')).toBeVisible();
  await page.getByRole('button',{name:'Record resolution'}).first().click();
  await expect(page.getByText('FRESHNESS_NOT_ESTABLISHED')).toBeVisible();
  await page.getByRole('textbox',{name:'Action / remark (required)',exact:true})
    .fill('The merchant is not verified and needs investigation.');
  await page.getByRole('button',{name:'Save item action'}).click();
  await page.getByRole('button',{name:'Submit and schedule verification'}).click();
  await expect(page.getByText('SUBMITTED',{exact:false}).first()).toBeVisible();
  expect(state.item.outcome).toBe('OPEN');
  expect(state.item.verificationState).toBe('PENDING');
  expect(state.writes.filter(x=>x.path.endsWith('/commands')).map(x=>x.payload.action))
    .toEqual(['ACCEPT','START','SUBMIT']);
});
test('human approval leaves business outcome unchanged',async({page})=>{
  const state=await setup(page,'reviewer',{
    task:{...task(),status:'SUBMITTED',revision:4},submitted:{id:'submitted-1',revision:4}});
  await page.goto('/tasks/buy-box?mode=review');
  await page.locator('.r5-task-entry').click();
  await expect(page.getByText('Approval accepts the employee')).toBeVisible();
  await page.getByRole('button',{name:'Accept submitted work'}).click();
  expect(state.task.status).toBe('APPROVED');
  expect(state.item.outcome).toBe('OPEN');
  expect(state.writes.some(x=>x.path.endsWith('/reviews')&&x.payload.decision==='APPROVE_WORK')).toBe(true);
});
test('manager publishes a reusable Buy Box template without technical inputs',async({page})=>{
  const state=await setup(page,'manager');
  await page.goto('/tasks/buy-box?mode=manager');
  await expect(page.getByRole('heading',{name:'Buy Box task setup'})).toBeVisible();
  await page.getByRole('combobox',{name:'Buy Box template'}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'Buy Box Recovery Policy'}).click();
  await expect(page.locator('.r5-manager input[type=number]')).toHaveCount(0);
  await expect(page.getByPlaceholder('Exact merchant IDs')).toHaveCount(0);
  await expect(page.getByText('Live recovery verification is not connected')).toBeVisible();
  await page.getByRole('button',{name:'Publish template',exact:true}).click();
  await expect(page.getByText('Buy Box template published. You can now assign it to authorized sellers.')).toBeVisible();
  const sent=state.writes.find(x=>x.path.endsWith('/publish'));
  expect(sent?.payload.expectedRevision).toBe(0);
  expect(sent?.payload.verification).toBeUndefined();
});
for(const width of [390,768,1024,1366,1920]){
  test(`Buy Box ASIN monitoring is usable in the Tasks shell at ${width}px`,async({page},testInfo)=>{
    await page.setViewportSize({width,height:width===390?844:1000});
    await setup(page,'employee');
    await page.goto('/tasks/buy-box?mode=employee');
    await page.locator('.r5-task-entry').click();
    await expect(page.getByTestId('r5-task-frame')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    await page.screenshot({path:testInfo.outputPath(`r5-buybox-${width}.png`),fullPage:true});
  });
}

test('R38 affected ASIN workbench shows actual metadata, filters on the server and exports selected rows',async({page})=>{
 const state=await setup(page,'employee',{task:{...task(),status:'IN_PROGRESS',revision:3}});
 await page.goto('/tasks/buy-box?mode=employee');
 await page.locator('.r5-task-entry').click();
 const frame=page.getByTestId('r5-task-frame'),row=frame.getByRole('row').filter({has:page.getByRole('button',{name:'B000000001',exact:true})});
 await expect(row.getByText('Synthetic seller',{exact:true})).toBeVisible();
 await expect(row.getByText('₹199.50',{exact:true})).toBeVisible();
 await expect(row.getByText('Out of stock',{exact:true})).toBeVisible();
 await expect(row.getByText('Check stock with seller',{exact:true})).toBeVisible();
 await row.getByRole('checkbox').check();
 await expect(frame.getByText('1 selected',{exact:true})).toBeVisible();
 await frame.getByRole('combobox',{name:'Export format'}).click();
 await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'CSV'}).click();
 const [download]=await Promise.all([page.waitForEvent('download'),frame.getByRole('button',{name:'Export selected',exact:true}).click()]);
 expect(download.suggestedFilename()).toBe('buy-box-affected-task-r5.csv');
 expect(state.writes.find(w=>w.path.endsWith('/export')).payload).toMatchObject({format:'csv',itemIds:['item-a']});
 const search=frame.getByRole('searchbox',{name:'Search affected ASINs'});
 await search.fill('NO MATCH');await search.press('Enter');
 await expect(frame.getByText('0 matching ASINs',{exact:true})).toBeVisible();
 await expect(frame.getByText('No affected ASINs match these filters.',{exact:true})).toBeVisible();
 await expect(frame.locator('.r5-kpi').filter({hasText:'Pinned ASINs'}).locator('strong')).toHaveText('2');
 await expect(frame.locator('.r5-kpi').filter({hasText:'Affected ASINs'}).locator('strong')).toHaveText('1');
 await expect(frame.getByText('0 selected',{exact:true})).toBeVisible();
 await expect(frame.getByRole('button',{name:'Export filtered',exact:true})).toBeDisabled();
 await frame.getByRole('button',{name:'Clear filters',exact:true}).click();
 await expect(row.getByText('Synthetic seller',{exact:true})).toBeVisible();
 expect(state.writes.filter(w=>!w.path.endsWith('/export'))).toHaveLength(0);
});

test('R38 retains checked ASINs across pages and downloads only the requested Excel and JSON rows',async({page},testInfo)=>{
  const items=Array.from({length:52},(_,i)=>({
    ...item(),id:'item-'+i,asin:'B'+String(i+1).padStart(9,'0'),sku:'SKU-'+i,
    stockLevel:i===51?9:0,
  }));
  const state=await setup(page,'employee',{items});
  await page.goto('/tasks/buy-box?mode=employee');
  await page.locator('.r5-task-entry').click();
  const frame=page.getByTestId('r5-task-frame');
  await frame.getByRole('combobox',{name:'Filter stock'}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText('Zero quantity',{exact:true}).click();
  await expect(frame.getByText('51 matching ASINs',{exact:true})).toBeVisible();

  const rowFor=asin=>frame.getByRole('row').filter({has:page.getByRole('button',{name:asin,exact:true})});
  await rowFor(items[0].asin).getByRole('checkbox').check();
  await frame.locator('.ant-pagination-next').click();
  await expect(rowFor(items[50].asin)).toBeVisible();
  await frame.locator('thead').getByRole('checkbox').check();
  await expect(frame.getByText('2 selected',{exact:true})).toBeVisible();
  await frame.locator('.ant-pagination-prev').click();
  await expect(rowFor(items[0].asin).getByRole('checkbox')).toBeChecked();

  for(const [label,expected] of [
    ['Export selected',[items[0],items[50]]],
    ['Export filtered',items.slice(0,51)],
  ]){
    const [download]=await Promise.all([
      page.waitForEvent('download'),frame.getByRole('button',{name:label,exact:true}).click(),
    ]);
    expect(download.suggestedFilename()).toBe('buy-box-affected-task-r5.xlsx');
    const path=testInfo.outputPath(label+'.xlsx');
    await download.saveAs(path);
    const bytes=await readFile(path);
    expect(bytes.subarray(0,4).toString('hex')).toBe('504b0304');
    const book=XLSX.read(bytes,{type:'buffer'});
    expect(XLSX.utils.sheet_to_json(book.Sheets['Affected ASINs'],{header:1})).toEqual([
      ['ASIN','Seller'],...expected.map(row=>[row.asin,row.sellerName]),
    ]);
  }
  const requests=state.writes.filter(row=>row.path.endsWith('/export')).map(row=>row.payload);
  expect(requests).toHaveLength(2);
  expect([...requests[0].itemIds].sort()).toEqual([items[0].id,items[50].id].sort());
  expect(requests[1]).not.toHaveProperty('itemIds');
  for(const request of requests)expect(request).toMatchObject({format:'xlsx',filters:{stock:'OUT_OF_STOCK'}});

  await frame.getByRole('combobox',{name:'Export format'}).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText('JSON',{exact:true}).click();
  const [jsonDownload]=await Promise.all([
    page.waitForEvent('download'),frame.getByRole('button',{name:'Export selected',exact:true}).click(),
  ]);
  expect(jsonDownload.suggestedFilename()).toBe('buy-box-affected-task-r5.json');
  const jsonPath=testInfo.outputPath('selected.json');
  await jsonDownload.saveAs(jsonPath);
  expect(JSON.parse(await readFile(jsonPath,'utf8'))).toEqual([items[0],items[50]]);
  expect(state.writes.at(-1).payload).toMatchObject({format:'json',filters:{stock:'OUT_OF_STOCK'}});
});

test('R38 refreshes an open ASIN drawer while preserving its opening prices, stock and draft',async({page})=>{
  await page.clock.install();
  const firstImage='/catalog-fixtures/front.svg',secondImage='/catalog-fixtures/back.svg';
  await page.route('**/catalog-fixtures/*.svg',route=>route.fulfill({
    contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="navy"/></svg>',
  }));
  const state=await setup(page,'employee',{
    task:{...task(),status:'IN_PROGRESS'},
    item:{...item(),productTitle:'Cotton shirt',category:'Clothing',subCategory:'Shirts',priceType:'Sale',
      imageUrl:firstImage,images:JSON.stringify([firstImage,secondImage]),
      channelPrice:189,openingChannelPrice:189,openingCurrentPrice:199.5,openingStockLevel:0},
  });
  await page.goto('/tasks/buy-box?mode=employee');
  await page.locator('.r5-task-entry').click();
  await page.getByRole('button',{name:state.item.asin,exact:true}).click();
  const drawer=page.locator('.r5-detail');
  const field=label=>drawer.locator('.r5-detail-pair').filter({has:page.getByText(label,{exact:true})}).locator('strong');
  const note=drawer.getByRole('textbox',{name:'Action / remark (required)',exact:true});
  await expect(drawer.getByText('Cotton shirt',{exact:true})).toBeVisible();
  await expect(drawer.getByRole('img',{name:'Cotton shirt'})).toHaveAttribute('src',firstImage);
  await expect(drawer.locator('img')).toHaveCount(2);
  await expect(drawer.locator('img').last()).toHaveAttribute('src',secondImage);
  await expect(drawer.getByText('Clothing',{exact:true})).toBeVisible();
  await expect(drawer.getByText('Shirts',{exact:true})).toBeVisible();
  await expect(field('Price type')).toHaveText('Sale');
  await expect(drawer.getByRole('link',{name:'Open on Amazon'})).toHaveAttribute('href','https://www.amazon.in/dp/'+state.item.asin);
  await expect(field('Current catalog price')).toHaveText('₹199.50');
  await note.fill('Following up on the seller stock update');
  state.item={...state.item,currentPrice:0,channelPrice:175,stockLevel:5,remarks:'Warehouse restocked'};
  await page.clock.fastForward(30_000);
  await expect(field('Current catalog price')).toHaveText('₹0.00');
  await expect(field('Opening recorded price')).toHaveText('₹199.50');
  await expect(field('Uploaded channel price')).toHaveText('₹175.00');
  await expect(field('Opening channel price')).toHaveText('₹189.00');
  await expect(field('Recorded stock / opening stock')).toHaveText('5 / 0');
  await expect(drawer.getByText('Latest remarks: Warehouse restocked')).toBeVisible();
  await expect(note).toHaveValue('Following up on the seller stock update');
});

function resolutionWorkbook({task,item}){
  const headers=['Task ID','Item ID','Seller ID','Seller','ASIN','SKU','Brand','Current seller','Current price','Stock','Suspected cause','Action','Resolution remarks','Support case','Evidence confidence'];
  const row=[task.id,item.id,item.sellerId,item.sellerName,item.asin,item.sku,item.brand,item.recordedSoldBy,item.currentPrice,item.stockLevel,
    'INVENTORY','ACTION_TAKEN','Stock confirmed by seller','','OBSERVED_CONDITION'];
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([headers,row]),'Resolution Template');
  return XLSX.write(book,{type:'buffer',bookType:'xlsx'});
}

test('bulk workbook upload sends multipart and refreshes submission readiness',async({page})=>{
  const state=await setup(page,'employee',{task:{...task(),status:'IN_PROGRESS'}});
  await page.goto('/tasks/buy-box?mode=employee');
  await page.locator('.r5-task-entry').click();
  const frame=page.getByTestId('r5-task-frame'),submit=frame.getByRole('button',{name:'Submit and schedule verification'});
  await expect(submit).toBeDisabled();
  await frame.locator('input[type=file]').setInputFiles({name:'resolution.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:resolutionWorkbook(state)});
  await frame.getByRole('button',{name:'Apply resolution workbook'}).click();
  await expect(frame.getByText('Workbook processed: 1 updated, 0 skipped, 0 errors. 0 actions remaining.',{exact:true})).toBeVisible();
  await expect(submit).toBeEnabled();
});

test('uncertain workbook upload retries the identical file and revision and reports rejected rows',async({page})=>{
  const state=await setup(page,'employee',{task:{...task(),status:'IN_PROGRESS',revision:3}});
  const bytes=resolutionWorkbook(state),received=[];
  await page.route('**/api/tasks-workspace/r5/buy-box/tasks/task-r5/bulk-update',async route=>{
    const request=route.request();
    const contentType=request.headers()['content-type']||'';
    if(!contentType.startsWith('multipart/form-data;')){
      await route.fulfill({status:400,json:{success:false,error:'A multipart workbook is required.'}});
      return;
    }
    const form=await new Response(request.postDataBuffer(),{headers:{'Content-Type':contentType}}).formData();
    const file=form.get('bulkFile');
    received.push({name:file?.name,bytes:file?Buffer.from(await file.arrayBuffer()):null,
      revision:form.get('expectedRevision'),requestId:form.get('requestId')});
    if(received.length===1){
      await route.fulfill({status:503,json:{success:false,error:'Unable to confirm the upload.'}});
      return;
    }
    await route.fulfill({json:{success:true,data:{updatedCount:0,skippedCount:0,errorCount:1,
      remainingActions:1,revision:3,errors:[{row:2,asin:state.item.asin,seller:state.item.sellerId,error:'Item is no longer affected.'}]}}});
  });
  await page.goto('/tasks/buy-box?mode=employee');
  await page.locator('.r5-task-entry').click();
  const frame=page.getByTestId('r5-task-frame');
  const panel=frame.getByRole('region',{name:'Bulk resolution workbook',exact:true});
  const input=panel.getByLabel('Choose completed workbook',{exact:true});
  await expect(panel.getByRole('button',{name:'Selected (0)',exact:true})).toBeDisabled();
  await input.setInputFiles({name:'resolution.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:bytes});
  await panel.getByRole('button',{name:'Apply resolution workbook'}).click();
  await expect(panel.getByText('Upload result is uncertain. Retry the same workbook.',{exact:true})).toBeVisible();
  await expect(input).toBeDisabled();
  await expect(frame.getByRole('button',{name:'Submit and schedule verification'})).toBeDisabled();
  await panel.getByRole('button',{name:'Retry same workbook',exact:true}).click();
  const result=panel.getByRole('status');
  await expect(result).toContainText('Workbook processed: 0 updated, 0 skipped, 1 errors. 1 actions remaining.');
  const disclosure=result.locator('details'),row=disclosure.getByRole('listitem',{includeHidden:true});
  await expect(disclosure.locator('summary')).toHaveText('View row errors (1)');
  await expect(row).toBeHidden();
  await disclosure.locator('summary').click();
  await expect(row).toHaveText(`Row 2: ${state.item.asin} Item is no longer affected.`);
  await expect(row).toBeVisible();
  expect(received).toHaveLength(2);
  expect(received[0].requestId).toBeTruthy();
  expect(received[0]).toMatchObject({name:'resolution.xlsx',bytes,revision:'3'});
  expect(received[1]).toEqual(received[0]);
  await expect(panel.getByRole('button',{name:'Apply resolution workbook'})).toBeDisabled();
});
