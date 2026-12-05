import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';
const users={employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']},
 review:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Reviewer',role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']}};
const clock=(minutes=0)=>new Date(Date.now()+minutes*60000).toISOString();
const source={sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'account1',externalPoId:'PO-100',externalLineId:'1',asin:'B000000001',fcCode:'ISK3',currency:'INR',orderedQuantity:20,approvedUnitMinor:12345,approvedPriceRef:'price-reference',priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH',sourceObservedAtUtc:clock(-60),poCloseAtUtc:clock(400),sourceReceipt:'source-reference',sourceBatchHash:'a'.repeat(64)};
const row={id:'line1',...source,progress:{acceptedQuantity:0,invoicedQuantity:0,priceDisputeOpen:false,externalClosed:false,exceptionOpen:false,fullyInvoiced:false,invoiceReady:false},checkpoint:{receive:'ON_TIME'},confirmationCheckpoint:null};
async function mock(page,{mode='employee',enabled=true,submitted=false}={}){
 const user=users[mode],state={task:{id:'po-task',title:'DLY-006 purchase orders',status:submitted?'SUBMITTED':'IN_PROGRESS',revision:4,assignedTo:'worker',reviewerId:'reviewer',dueAtUtc:clock(240)},lines:submitted?[{...row,progress:{...row.progress,acceptedQuantity:20,invoicedQuantity:20,fullyInvoiced:true}}]:[],batches:[],followups:[],calls:[]};
 await page.addInitScript(actor=>{localStorage.setItem('authToken','r10-browser-contract');localStorage.setItem('user',JSON.stringify(actor));localStorage.setItem('retailops_onboarding_complete','true');sessionStorage.setItem('landing.myday','1');},user);
 await page.route('**/socket.io/**',r=>r.abort());
 await page.route('**/api/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname,method=req.method(),body=method==='GET'?null:req.postDataJSON();
   state.calls.push({p,method,body});
   const send=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify({success:status<400,data})});
   const root='/api/tasks-workspace/r10/po';
   if(p==='/api/auth/me')return send(user);
   if(p===root+'/status')return send({enabled,profileKey:'PO_LIFECYCLE'});
   if(p===root+'/tasks'&&method==='GET')return send({tasks:[state.task],pagination:{hasMore:false}});
   if(p===root+'/tasks/po-task'&&method==='GET')return send({task:state.task,lines:state.lines,batches:state.batches,followups:state.followups,portfolio:[{Id:'s1',Marketplace:'amazon.in'}],config:{},pagination:{page:1,limit:50,total:state.lines.length}});
   if(p===root+'/tasks/po-task/lines'&&method==='POST'){
     state.lines=body.lines.map(x=>({...row,...x}));state.task.revision++;
     state.batches=[{id:'batch1',createdAtUtc:clock(),results:[{index:0,result:'NEW_PREPARED'}]}];return send({revision:state.task.revision});
   }
   if(p===root+'/tasks/po-task/lines/line1/timeline')return send({line:state.lines[0],events:[],progress:state.lines[0].progress});
   if(p===root+'/tasks/po-task/submission')return send({complete:true,rows:state.lines,followups:[],submission:{id:'submission1',revision:4,snapshotHash:'b'.repeat(64)}});
   if(p===root+'/tasks/po-task/reviews'&&method==='POST'){state.task.status='APPROVED';state.task.revision++;return send({status:'APPROVED',invoiceVerified:false});}
   if(p.endsWith('/status'))return send({enabled:false});
   return send([]);
 });
 await registerTaskDetailFixture(page,{getTask:()=>state.task,profileKey:"PO_LIFECYCLE",sourceTaskId:"DLY-006",mode:mode,enabled:enabled});
 return state;
}
test('PO route remains off until reviewed activation',async({page})=>{
 await mock(page,{enabled:false});await page.goto('/tasks/purchase-orders');
 await expect(page.getByText('PO lifecycle is not enabled',{exact:true})).toBeVisible();
});
test('employee sees PO board, imports exact source and opens read-only evidence timeline on narrow screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const s=await mock(page);await page.goto('/tasks/purchase-orders?mode=employee&task=po-task');
 await expect(page.getByText('Current PO lines (0)',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Import source lines'}).click();
 await page.locator('label.r9-field').filter({hasText:'Source records JSON'}).locator('textarea').fill(JSON.stringify([source]));
 await page.getByRole('button',{name:'Validate and register lines'}).click();
 await expect(page.getByText('PO-100',{exact:true})).toBeVisible();
 expect(s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/lines'))?.body.lines[0]).toMatchObject(source);
 await page.getByRole('button',{name:'Timeline',exact:true}).click();
 await expect(page.getByText('Record actual external evidence',{exact:true})).toBeVisible();
});
test('reviewer approves exact sealed snapshot and cannot import or mutate PO milestones',async({page})=>{
 const s=await mock(page,{mode:'review',submitted:true});await page.goto('/tasks/purchase-orders?mode=review&task=po-task');
 await expect(page.getByText('Exact immutable submitted snapshot',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Import source lines'})).toHaveCount(0);
 await page.getByRole('button',{name:'Approve work',exact:true}).click();
 await expect.poll(()=>s.calls.find(x=>x.method==='POST'&&x.p.endsWith('/reviews'))?.body).toMatchObject({submissionId:'submission1',decision:'APPROVE_WORK',expectedRevision:4});
});
