import {registerTaskDetailFixture} from './fixtures/canonical-task-detail.mjs';
import {test,expect} from '@playwright/test';
const people={
 employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',
   role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']},
 review:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Reviewer',
   role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']},
 management:{Id:'admin',_id:'admin',firstName:'Operations',lastName:'Admin',
   role:{name:'super_admin'},
   permissions:['tasks_view','tasks_manage','tasks_approve','tasks_execute']}
};
const task=()=>({id:'df-task',title:'DLY-005 Direct Fulfilment Source Orders',
 status:'ASSIGNED',revision:1,versionId:'v9',
 assignedTo:'worker',reviewerId:'reviewer',
 dueAtUtc:new Date(Date.now()+4*3600000).toISOString()});
const clock=(minutes=0)=>new Date(Date.now()+minutes*60000).toISOString();
const local=(minutes=0)=>clock(minutes).slice(0,16);
const order=(which='A')=>({
 sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'account1',
 externalOrderId:'DF-ORDER-'+which,shipmentId:'SHIP-'+which,
 warehouseId:'WH1',carrier:'Carrier_A',sourcePath:'BRAND_CENTRAL',
 printerReady:false,qzTrayReady:false,observedAtUtc:clock(-60),
 processingDueAtUtc:clock(400),
 sourceReceipt:'real-portal-order-'+which,sourceProvenance:'MANUAL_PORTAL'
});
const row=(which='A')=>({
 id:'order-'+which,bindingId:'binding-'+which,
 sellerId:'s1',marketplace:'amazon.in',sourceAccountId:'account1',
 externalOrderId:'DF-ORDER-'+which,shipmentId:'SHIP-'+which,
 warehouseId:'WH1',carrier:'Carrier_A',sourcePath:'BRAND_CENTRAL',
 printerReady:false,qzTrayReady:false,observedAtUtc:clock(-60),
 processingDueAtUtc:clock(400),sourceReceipt:'real-portal-order-'+which,
 stages:{invoice:false,label:false,print:false,pack:false,rtd:false,
   manifest:false,pickup:false,dispatch:false},
 state:'IN_PROGRESS',terminal:false,exceptionOpen:false,
 labelCutoff:null,manifestId:null,eventCount:0
});
async function mock(page,{mode='employee',enabled=true,versionStatus='PUBLISHED'}={}){
 const user=people[mode];
 const state={
   task:task(),items:[],batches:[],manifests:[],
   submitted:null,reviews:[],events:{},calls:[]
 };
 await page.addInitScript(actor=>{
   localStorage.setItem('authToken','r9-browser-contract');
   localStorage.setItem('user',JSON.stringify(actor));
   localStorage.setItem('retailops_onboarding_complete','true');
   sessionStorage.setItem('landing.myday','1');
 },user);
 await page.route('**/socket.io/**',route=>route.abort());
 await page.route('**/api/**',route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname,method=req.method();
   const body=method==='GET'?null:req.postDataJSON();
   state.calls.push({method,path:p,body,query:u.search});
   const send=(value,status=200)=>route.fulfill({status,contentType:'application/json',
     body:JSON.stringify({success:status<400,data:value})});
   if(p==='/api/auth/me')return send(user);
   if(p==='/api/tasks-workspace/r9/df/status')return send({enabled,
     profileKey:'DF_ORDER_OPERATIONS',labelGeneratorInstalled:false,
     carrierHandoverVerified:false});
   if(p==='/api/tasks-workspace/r9/df/tasks'&&method==='GET')
     return send({tasks:mode!=='review'||['SUBMITTED','APPROVED'].includes(state.task.status)
       ?[state.task]:[],pagination:{page:1,limit:25,hasMore:false}});
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task'&&method==='GET')
     return send({task:state.task,
       config:{timeZone:'Asia/Kolkata',downloadCutoffLocal:'13:30',
         maxLabelsPerBatch:50,workdays:[1,2,3,4,5,6],
         terminalCondition:'READY_FOR_PICKUP',
         primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',
         manifestCloseRule:'AFTER_DISPATCH',
         sourceProvenances:['MANUAL_PORTAL','EXTERNAL_FILE',
           'WAREHOUSE_ATTESTATION','CARRIER_RECEIPT']},
       sellers:[{id:'s1',marketplace:'amazon.in'}],
       items:state.items,pagination:{page:1,limit:50,total:state.items.length},
       batches:state.batches,manifests:state.manifests,submitted:state.submitted,
       reviews:state.reviews,
       pageSummary:{
         terminal:state.items.filter(x=>x.terminal).length,
         exceptions:state.items.filter(x=>x.exceptionOpen).length,
         incomplete:state.items.filter(x=>!x.terminal&&!x.exceptionOpen).length,
         lateLabels:state.items.filter(x=>x.labelCutoff==='AT_OR_AFTER_CUTOFF').length
       },invoiceGeneratedByRetailOps:false,labelGeneratedByRetailOps:false});
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/submission')
     return send({complete:!!state.submitted,submission:state.submitted,
       rows:state.items.map(x=>({orderId:x.id,
         externalOrderId:x.externalOrderId,shipmentId:x.shipmentId,
         state:x.state,terminal:x.terminal,exceptionOpen:x.exceptionOpen,
         nextAction:x.nextAction,nextFollowUpAtUtc:x.nextFollowUpAtUtc,
         sourcePath:x.sourcePath,labelCutoff:x.labelCutoff})),
       businessDelivered:false});
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/commands'&&method==='POST'){
     state.task={...state.task,status:{
       ACCEPT:'ACCEPTED',START:'IN_PROGRESS',RESTART_REWORK:'IN_PROGRESS',
       SUBMIT:'SUBMITTED'
     }[body.action],revision:state.task.revision+1};
     if(body.action==='SUBMIT')state.submitted={
       id:'submission1',revision:state.task.revision,snapshotHash:'a'.repeat(64)};
     return send({taskId:'df-task',status:state.task.status,revision:state.task.revision,
       submissionId:state.submitted?.id,physicallyDelivered:false});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/orders'&&method==='POST'){
     state.items=body.orders.map((x,i)=>({
       ...row(String.fromCharCode(65+i)),
       sourcePath:x.sourcePath,externalOrderId:x.externalOrderId,
       shipmentId:x.shipmentId,sourceReceipt:x.sourceReceipt
     }));
     state.task.revision++;
     return send({registered:state.items.length,revision:state.task.revision,
       records:state.items.map(x=>({orderId:x.id,bindingId:x.bindingId}))});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/stages'&&method==='POST'){
     const e=body.evidence;
     const key={INVOICE_RECORDED:'invoice',PRINT_CONFIRMED:'print',
       PACKED_CONFIRMED:'pack',RTD_RECORDED:'rtd',
       MANIFEST_ASSOCIATED:'manifest',PICKUP_READY_RECORDED:'pickup',
       DISPATCH_RECORDED:'dispatch'}[e.eventType];
     state.items=state.items.map(x=>x.id===e.orderId?{
       ...x,stages:{...x.stages,...(key?{[key]:true}:{})},
       manifestId:e.manifestId||x.manifestId,
       state:e.eventType==='EXCEPTION_RECORDED'?'EXCEPTION':x.state,
       exceptionOpen:e.eventType==='EXCEPTION_RECORDED'?true:x.exceptionOpen,
       eventCount:x.eventCount+1
     }:x);
     state.events[e.orderId]=[...(state.events[e.orderId]||[]),{
       id:'event-'+state.task.revision,type:e.eventType,eventType:e.eventType,
       occurredAtUtc:e.occurredAtUtc,recordedAtUtc:clock(),
       sourceProvenance:e.sourceProvenance,staffKind:e.staffKind,
       performedBy:e.performedBy,note:e.note,externalReceipt:e.externalReceipt,
       actorId:'worker'
     }];
     state.task.revision++;
     return send({revision:state.task.revision,carrierHandoverIndependentlyVerified:false});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/label-batches'&&method==='POST'){
     const batchId='batch-r9';
     for(const result of body.batch.items){
       state.items=state.items.map(x=>x.id===result.orderId?{
         ...x,stages:{...x.stages,
           ...(result.outcome==='SUCCEEDED'?{label:true}:{})},
         state:result.outcome==='FAILED'?'EXCEPTION':x.state,
         exceptionOpen:result.outcome==='FAILED',
         labelCutoff:result.outcome==='SUCCEEDED'?'BEFORE_CUTOFF':null,
         eventCount:x.eventCount+1
       }:x);
     }
     state.batches=[{id:batchId,batchReference:body.batch.batchReference,
       sourcePath:'BRAND_CENTRAL',sellerId:'s1',warehouseId:'WH1',
       attempted:body.batch.items.length,
       succeeded:body.batch.items.filter(x=>x.outcome==='SUCCEEDED').length,
       failed:body.batch.items.filter(x=>x.outcome==='FAILED').length,
       recordedAtUtc:body.batch.recordedAtUtc}];
     state.task.revision++;
     return send({batchId,revision:state.task.revision,
       attempted:state.batches[0].attempted,succeeded:state.batches[0].succeeded,
       failed:state.batches[0].failed,printed:0,packed:0,dispatched:0});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/label-batches/batch-r9')
     return send({batch:{batchReference:'BATCH-1',attempted:2,succeeded:1,
       failed:1,sourcePath:'BRAND_CENTRAL',warehouseId:'WH1'},
       sourceIntegrated:false,
       results:[{id:'success',externalOrderId:'DF-ORDER-A',shipmentId:'SHIP-A',
         outcome:'SUCCEEDED',receipt:'label-receipt-a',cutoff:'BEFORE_CUTOFF',
         note:'Label downloaded outside the RetailOps app'}],
       pagination:{page:1,limit:50,total:2}});
   if(p.startsWith('/api/tasks-workspace/r9/df/tasks/df-task/orders/')&&p.endsWith('/timeline')){
     const id=p.split('/')[8];
     const x=state.items.find(x=>x.id===id);
     return send({order:x||state.items[0],
       progress:{state:x?.state||'IN_PROGRESS',stages:x?.stages||{}},
       events:state.events[id]||[],
       pagination:{page:1,limit:50,total:(state.events[id]||[]).length},
       externalActionPerformedByRetailOps:false});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/manifests'&&method==='POST'){
     state.manifests=[{id:'manifest-r9',sellerId:'s1',marketplace:'amazon.in',
       sourceAccountId:'account1',externalManifestId:body.manifest.externalManifestId,
       warehouseId:'WH1',carrier:'Carrier_A',method:'MANUAL_SCAN',state:'OPEN',
       sourceReceipt:body.manifest.externalReceipt}];
     state.task.revision++;
     return send({manifestId:'manifest-r9',revision:state.task.revision,
       manifestClosed:false,externalManifestCreatedByRetailOps:false});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/manifests/manifest-r9/close'&&method==='POST'){
     state.manifests[0]={...state.manifests[0],state:'CLOSED'};
     state.task.revision++;
     return send({manifestClosedReported:true,revision:state.task.revision,
       carrierDeliveryConfirmed:false,businessDelivered:false});
   }
   if(p==='/api/tasks-workspace/r9/df/tasks/df-task/reviews'&&method==='POST'){
     state.task={...state.task,status:body.decision==='APPROVE_WORK'?
       'APPROVED':'REWORK',revision:state.task.revision+1};
     state.reviews=[{id:'review1',decision:body.decision,
       feedback:body.feedback,reviewedAtUtc:clock()}];
     return send({status:state.task.status,revision:state.task.revision,
       shipmentsDeliveredByReview:false});
   }
   if(p==='/api/tasks-workspace/core/versions')return send({versions:[{
     id:'v9',templateId:'template9',name:'Reviewed DF Work',version:1,
     profileKey:'DF_ORDER_OPERATIONS',status:versionStatus,revision:0,
     readiness:{policyComplete:true}
   }]});
   if(p.startsWith('/api/tasks-workspace/core/templates/template9/versions/'))
     return send({definition:{policy:{assignment:{assigneeIds:['worker']},
       review:{reviewerId:'reviewer'}}}});
   if(p==='/api/tasks-workspace/r9/df/templates/v9/policy')return send({config:{
     timeZone:'Asia/Kolkata',downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,
     terminalCondition:'READY_FOR_PICKUP'
   }});
   if(p==='/api/tasks-workspace/r9/df/templates/v9/publish'&&method==='POST')
     return send({status:'PUBLISHED'});
   if(p==='/api/tasks-workspace/r9/df/assignments'&&method==='POST')
     return send({id:'df-task',revision:1,status:'ASSIGNED'});
   if(p==='/api/tasks-workspace/core/options')return send({users:[
     {id:'worker',name:'Assigned brand manager',canExecute:true},
     {id:'reviewer',name:'Independent reviewer',canReview:true}
   ]});
   if(p==='/api/tasks-workspace/sellers')return send({sellers:[{
     Id:'s1',Name:'Seller one',Marketplace:'amazon.in'
   }],pagination:{page:1,limit:50,total:1,hasMore:false}});
   if(p==='/api/tasks-workspace/r4/status')return send({enabled:false});
   if(p==='/api/tasks-workspace/r5/buy-box/status')return send({enabled:false});
   if(p==='/api/tasks-workspace/r6/oos-work/status')return send({enabled:false});
   if(p==='/api/tasks-workspace/r7/asp/status')return send({enabled:false});
   if(p==='/api/tasks-workspace/r8/coordination/status')return send({enabled:false});
   return send([]);
 });
 await registerTaskDetailFixture(page,{getTask:()=>state.task,profileKey:"DF_ORDER_OPERATIONS",sourceTaskId:"DLY-005",mode:mode,enabled:enabled});
 return state;
}

async function fillField(scope,name,value){
 const label=scope.locator('label.r9-field').filter({hasText:name}).last();
 const control=await label.locator('textarea').count()?
   label.locator('textarea'):label.locator('input');
 await control.fill(value);
}
test('R9 is default-off and does not expose fabricated order or carrier activity',async({page})=>{
 await mock(page,{enabled:false});
 await page.goto('/tasks/df-orders?mode=employee');
 await expect(page.getByText('Canonical Direct Fulfilment order processing is disabled')).toBeVisible();
 await expect(page.getByTestId('r9-task-list')).toHaveCount(0);
});
test('operations chooses explicitly reviewed 13:30, workdays, batch cap and terminal policy',async({page})=>{
 const state=await mock(page,{mode:'management',versionStatus:'DRAFT'});
 await page.goto('/tasks/df-orders?mode=management');
 const manager=page.getByTestId('r9-manager');
 await expect(manager).toBeVisible();
 await manager.locator('label.r9-field')
   .filter({hasText:'Reviewed canonical DLY-005 template version'})
   .locator('.ant-select').click();
 await page.getByText('Reviewed DF Work v1 (DRAFT)',{exact:true}).click();
 await fillField(manager,'Reviewed operational IANA timezone','Asia/Kolkata');
 await fillField(manager,'Reviewed local download cutoff HH:MM','13:30');
 await fillField(manager,'Maximum portal labels per batch (1 to 50)','50');
 await manager.locator('label.r9-field').filter({hasText:'Explicit operational workdays'})
   .locator('.ant-select').click();
 await page.getByText('Mon',{exact:true}).last().click();
 await manager.locator('label.r9-field').filter({hasText:'Approved accepted terminal condition'})
   .locator('.ant-select').click();
 await page.getByText('READY FOR PICKUP',{exact:true}).last().click();
 await manager.locator('label.r9-field').filter({hasText:'Approved source evidence types'})
   .locator('.ant-select').click();
 await page.getByText('MANUAL PORTAL',{exact:true}).last().click();
 await page.getByText('WAREHOUSE ATTESTATION',{exact:true}).last().click();
 await page.getByText('CARRIER RECEIPT',{exact:true}).last().click();
 await fillField(manager,'Escalation fallback queue','DF_OPERATIONS_ESCALATION');
 await manager.getByRole('button',{name:'Publish approved DF processing policy'}).click();
 const request=state.calls.find(x=>x.method==='POST'&&
   x.path==='/api/tasks-workspace/r9/df/templates/v9/publish');
 expect(request?.body.processing).toMatchObject({
   timeZone:'Asia/Kolkata',downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,
   terminalCondition:'READY_FOR_PICKUP',manifestCloseRule:'AFTER_DISPATCH',
   printerPrerequisite:'EXPLICIT_CONFIRMATION'
 });
});
test('employee registers real redacted order and records invoice without marking print or dispatch',async({page})=>{
 const state=await mock(page);
 await page.goto('/tasks/df-orders?mode=employee');
 await page.getByText('DLY-005 Direct Fulfilment Source Orders',{exact:true}).click();
 await page.getByRole('button',{name:'Accept DF work'}).click();
 await page.getByRole('button',{name:'Start DF processing'}).click();
 await page.getByRole('button',{name:'Register source orders'}).click();
 const form=page.getByTestId('r9-source-import');
 await form.locator('textarea').fill(JSON.stringify([order('A')]));
 await form.getByRole('button',{name:'Admit and pin exact source shipments'}).click();
 await expect(page.getByText('DF-ORDER-A',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Stage'}).click();
 const stage=page.getByTestId('r9-stage-form');
 await stage.locator('label.r9-field').filter({hasText:'Actual recorded milestone'})
   .locator('.ant-select').click();
 await page.getByText('Invoice recorded',{exact:true}).last().click();
 await stage.locator('label.r9-field').filter({hasText:'Evidence provenance'})
   .locator('.ant-select').click();
 await page.getByText('MANUAL PORTAL',{exact:true}).last().click();
 await fillField(stage,'Person / warehouse / carrier reference','Brand manager');
 await fillField(stage,'External event timestamp',local(-20));
 await fillField(stage,'External source confirmation or receipt','real-portal-invoice-A');
 await fillField(stage,'What happened and which evidence confirms it?',
   'Invoice was recorded in the actual source portal and the receipt was saved');
 await stage.getByRole('button',{name:'Record externally evidenced milestone'}).click();
 expect(state.items[0].stages.invoice).toBe(true);
 expect(state.items[0].stages.print).toBe(false);
 expect(state.items[0].stages.pack).toBe(false);
 expect(state.items[0].stages.dispatch).toBe(false);
 expect(state.calls.some(x=>x.method==='POST'&&
   x.body?.customerAddress!==undefined)).toBe(false);
});
test('source label batch retains one successful receipt and an accountable failed-order follow-up',async({page})=>{
 const state=await mock(page);
 state.task.status='IN_PROGRESS';
 state.items=[row('A'),row('B')].map(x=>({
   ...x,stages:{...x.stages,invoice:true}
 }));
 await page.goto('/tasks/df-orders?mode=employee');
 await page.getByText('DLY-005 Direct Fulfilment Source Orders',{exact:true}).click();
 await page.getByRole('button',{name:'Label download batch'}).click();
 const dialog=page.getByTestId('r9-label-batch');
 await fillField(dialog,'External label batch reference','real-label-batch-001');
 await fillField(dialog,'Batch recorded at',local(-5));
 await dialog.getByText(/DF-ORDER-A/).click();
 await dialog.getByText(/DF-ORDER-B/).click();
 const first=page.getByTestId('r9-label-order-A');
 await first.locator('label.r9-field').filter({hasText:'Actual external download outcome'})
   .locator('.ant-select').click();
 await page.getByText('Downloaded with external receipt',{exact:true}).last().click();
 await fillField(first,'Source outcome timestamp',local(-15));
 await fillField(first,'Per-order source outcome notes',
   'Source receipt confirms label A was downloaded externally');
 await fillField(first,'Actual label-download receipt','source-label-a-100');
 const second=page.getByTestId('r9-label-order-B');
 await second.locator('label.r9-field').filter({hasText:'Actual external download outcome'})
   .locator('.ant-select').click();
 await page.getByText('External download failed',{exact:true}).last().click();
 await fillField(second,'Source outcome timestamp',local(-12));
 await fillField(second,'Per-order source outcome notes',
   'External portal failed the second shipment label download');
 await fillField(second,'Failure reason/code','PORTAL_DOWNLOAD_FAILURE');
 await fillField(second,'Employee next action',
   'Retry source portal label after resolving the reported issue');
 await fillField(second,'Future follow-up for failed order',local(180));
 await dialog.getByRole('button',{name:'Record 2 per-order label outcomes'}).click();
 expect(state.batches).toMatchObject([{attempted:2,succeeded:1,failed:1}]);
 expect(state.items.find(x=>x.id==='order-A').stages.label).toBe(true);
 expect(state.items.find(x=>x.id==='order-A').stages.print).toBe(false);
 expect(state.items.find(x=>x.id==='order-B').exceptionOpen).toBe(true);
 const posted=state.calls.find(x=>x.path.endsWith('/label-batches')&&x.method==='POST');
 expect(posted.body.batch.items.map(x=>x.outcome)).toEqual(['SUCCEEDED','FAILED']);
 expect(posted.body.batch.items[1].nextAction).toBeTruthy();
});
test('reviewer accepts exact sealed DF order work without inferring delivery',async({page})=>{
 const state=await mock(page,{mode:'review'});
 state.task.status='SUBMITTED';
 state.submitted={id:'submission1',revision:8,snapshotHash:'a'.repeat(64)};
 state.items=[{...row('A'),state:'EVIDENCED_TERMINAL',terminal:true,
   stages:{invoice:true,label:true,print:true,pack:true,rtd:true,
     manifest:true,pickup:true,dispatch:false}}];
 await page.goto('/tasks/df-orders?mode=review');
 await page.getByText('DLY-005 Direct Fulfilment Source Orders',{exact:true}).click();
 const panel=page.getByTestId('r9-independent-review');
 await expect(panel).toBeVisible();
 await expect(panel.getByText('DF-ORDER-A')).toBeVisible();
 await panel.getByRole('button',{name:'Accept evidenced work'}).click();
 await expect(page.getByTestId('r9-df-task').getByText('APPROVED',{exact:true})).toBeVisible();
 expect(state.reviews[0].decision).toBe('APPROVE_WORK');
 expect(state.calls.filter(c=>c.path.endsWith('/reviews')&&c.method==='POST')
   .every(c=>c.body?.businessDelivered!==true)).toBe(true);
});
test('390px DF order board keeps shipment identity and horizontal stage evidence scroll',async({page})=>{
 const state=await mock(page);
 state.items=[row('A')];
 await page.setViewportSize({width:390,height:844});
 await page.goto('/tasks/df-orders?mode=employee');
 await page.getByText('DLY-005 Direct Fulfilment Source Orders',{exact:true}).click();
 await expect(page.getByTestId('r9-df-task')).toBeVisible();
 await expect(page.getByText('DF-ORDER-A')).toBeVisible();
 await expect(page.locator('.ant-table-content').first()).toBeVisible();
});
