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
   if(p==='/api/pems/r9/df/status')return send({enabled,
     profileKey:'DF_ORDER_OPERATIONS',labelGeneratorInstalled:false,
     carrierHandoverVerified:false});
   if(p==='/api/pems/r9/df/tasks'&&method==='GET')
     return send({tasks:mode!=='review'||['SUBMITTED','APPROVED'].includes(state.task.status)
       ?[state.task]:[],pagination:{page:1,limit:25,hasMore:false}});
   if(p==='/api/pems/r9/df/tasks/df-task'&&method==='GET')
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
   if(p==='/api/pems/r9/df/tasks/df-task/submission')
     return send({complete:!!state.submitted,submission:state.submitted,
       rows:state.items.map(x=>({orderId:x.id,
         externalOrderId:x.externalOrderId,shipmentId:x.shipmentId,
         state:x.state,terminal:x.terminal,exceptionOpen:x.exceptionOpen,
         nextAction:x.nextAction,nextFollowUpAtUtc:x.nextFollowUpAtUtc,
         sourcePath:x.sourcePath,labelCutoff:x.labelCutoff})),
       businessDelivered:false});
   if(p==='/api/pems/r9/df/tasks/df-task/commands'&&method==='POST'){
     state.task={...state.task,status:{
       ACCEPT:'ACCEPTED',START:'IN_PROGRESS',RESTART_REWORK:'IN_PROGRESS',
       SUBMIT:'SUBMITTED'
     }[body.action],revision:state.task.revision+1};
     if(body.action==='SUBMIT')state.submitted={
       id:'submission1',revision:state.task.revision,snapshotHash:'a'.repeat(64)};
     return send({taskId:'df-task',status:state.task.status,revision:state.task.revision,
       submissionId:state.submitted?.id,physicallyDelivered:false});
   }
   if(p==='/api/pems/r9/df/tasks/df-task/orders'&&method==='POST'){
     state.items=body.orders.map((x,i)=>({
       ...row(String.fromCharCode(65+i)),
       sourcePath:x.sourcePath,externalOrderId:x.externalOrderId,
       shipmentId:x.shipmentId,sourceReceipt:x.sourceReceipt
     }));
     state.task.revision++;
     return send({registered:state.items.length,revision:state.task.revision,
       records:state.items.map(x=>({orderId:x.id,bindingId:x.bindingId}))});
   }
   if(p==='/api/pems/r9/df/tasks/df-task/stages'&&method==='POST'){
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
   if(p==='/api/pems/r9/df/tasks/df-task/label-batches'&&method==='POST'){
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
   if(p==='/api/pems/r9/df/tasks/df-task/label-batches/batch-r9')
     return send({batch:{batchReference:'BATCH-1',attempted:2,succeeded:1,
       failed:1,sourcePath:'BRAND_CENTRAL',warehouseId:'WH1'},
       sourceIntegrated:false,
       results:[{id:'success',externalOrderId:'DF-ORDER-A',shipmentId:'SHIP-A',
         outcome:'SUCCEEDED',receipt:'label-receipt-a',cutoff:'BEFORE_CUTOFF',
         note:'Label downloaded outside the RetailOps app'}],
       pagination:{page:1,limit:50,total:2}});
   if(p.startsWith('/api/pems/r9/df/tasks/df-task/orders/')&&p.endsWith('/timeline')){
     const id=p.split('/')[7];
     const x=state.items.find(x=>x.id===id);
     return send({order:x||state.items[0],
       progress:{state:x?.state||'IN_PROGRESS',stages:x?.stages||{}},
       events:state.events[id]||[],
       pagination:{page:1,limit:50,total:(state.events[id]||[]).length},
       externalActionPerformedByRetailOps:false});
   }
   if(p==='/api/pems/r9/df/tasks/df-task/manifests'&&method==='POST'){
     state.manifests=[{id:'manifest-r9',sellerId:'s1',marketplace:'amazon.in',
       sourceAccountId:'account1',externalManifestId:body.manifest.externalManifestId,
       warehouseId:'WH1',carrier:'Carrier_A',method:'MANUAL_SCAN',state:'OPEN',
       sourceReceipt:body.manifest.externalReceipt}];
     state.task.revision++;
     return send({manifestId:'manifest-r9',revision:state.task.revision,
       manifestClosed:false,externalManifestCreatedByRetailOps:false});
   }
   if(p==='/api/pems/r9/df/tasks/df-task/manifests/manifest-r9/close'&&method==='POST'){
     state.manifests[0]={...state.manifests[0],state:'CLOSED'};
     state.task.revision++;
     return send({manifestClosedReported:true,revision:state.task.revision,
       carrierDeliveryConfirmed:false,businessDelivered:false});
   }
   if(p==='/api/pems/r9/df/tasks/df-task/reviews'&&method==='POST'){
     state.task={...state.task,status:body.decision==='APPROVE_WORK'?
       'APPROVED':'REWORK',revision:state.task.revision+1};
     state.reviews=[{id:'review1',decision:body.decision,
       feedback:body.feedback,reviewedAtUtc:clock()}];
     return send({status:state.task.status,revision:state.task.revision,
       shipmentsDeliveredByReview:false});
   }
   if(p==='/api/pems/core/versions')return send({versions:[{
     id:'v9',templateId:'template9',name:'Reviewed DF Work',version:1,
     profileKey:'DF_ORDER_OPERATIONS',status:versionStatus,revision:0,
     readiness:{policyComplete:true}
   }]});
   if(p.startsWith('/api/pems/core/templates/template9/versions/'))
     return send({definition:{policy:{assignment:{assigneeIds:['worker']},
       review:{reviewerId:'reviewer'}}}});
   if(p==='/api/pems/r9/df/templates/v9/policy')return send({config:{
     timeZone:'Asia/Kolkata',downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,
     terminalCondition:'READY_FOR_PICKUP'
   }});
   if(p==='/api/pems/r9/df/templates/v9/publish'&&method==='POST')
     return send({status:'PUBLISHED'});
   if(p==='/api/pems/r9/df/assignments'&&method==='POST')
     return send({id:'df-task',revision:1,status:'ASSIGNED'});
   if(p==='/api/pems/core/options')return send({users:[
     {id:'worker',name:'Assigned brand manager',canExecute:true},
     {id:'reviewer',name:'Independent reviewer',canReview:true}
   ]});
   if(p==='/api/pems/sellers')return send({sellers:[{
     Id:'s1',Name:'Seller one',Marketplace:'amazon.in'
   }]});
   if(p==='/api/pems/r4/status')return send({enabled:false});
   if(p==='/api/pems/r5/buy-box/status')return send({enabled:false});
   if(p==='/api/pems/r6/oos-work/status')return send({enabled:false});
   if(p==='/api/pems/r7/asp/status')return send({enabled:false});
   if(p==='/api/pems/r8/coordination/status')return send({enabled:false});
   return send([]);
 });
 return state;
}
