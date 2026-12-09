// Isolated, in-memory transport for the exact specialist work renderers.
// No imports of tasksApi, fetch, storage, cookies, real providers or credentials.
// Only explicit methods are implemented; all others fail closed.
import {demoTaskId,demoCatalog,makeDemoWorkData,demoHash} from './workflowDemoData.mjs';

const refuse=(message='This action is not available in demo mode. No live operation was performed.')=>Object.assign(Error(message),{status:400,code:'DEMO_ONLY'});
const now=()=>new Date().toISOString();
const copy=value=>structuredClone(value);
const ok=data=>({success:true,data:copy(data)});
const mapFilter=(value,expected)=>!expected||(expected==='NOT_RECORDED'?!value:value===expected);
function buyBoxFilter(items,filters={}){
 const {sellerId,search,outcome,cause,disposition,proofStatus,stock,actionRequired}=filters;
 const query=String(search||'').trim().toLowerCase();
 return items.filter(x=>(!sellerId||x.sellerId===sellerId)&&
   (!query||[x.asin,x.sku,x.sellerName,x.brand,x.recordedSoldBy].some(v=>String(v||'').toLowerCase().includes(query)))&&
   mapFilter(x.outcome,outcome)&&mapFilter(x.suspectedCause,cause)&&mapFilter(x.disposition,disposition)&&mapFilter(x.proofStatus,proofStatus)&&
   (!stock||(stock==='UNKNOWN'?x.stockLevel==null:stock==='IN_STOCK'?x.stockLevel>0:x.stockLevel===0))&&
   (!actionRequired||(actionRequired==='YES'?x.needsAction===1:x.needsAction!==1)));
}
function paged(rows,filter={}){
 const page=Math.max(1,Number(filter.page)||1),limit=Math.min(100,Math.max(1,Number(filter.limit)||50));
 return {rows:rows.slice((page-1)*limit,page*limit),pagination:{page,limit,total:rows.length,hasMore:page*limit<rows.length}};
}
const find=(rows,key,id)=>{const row=rows.find(r=>r[key]===id);if(!row)throw refuse('This sample record does not exist in the current demo.');return row;};
const methodByProfile={
 BUY_BOX_RECOVERY:'r5',OOS_REPLENISHMENT:'r6',ASP_RECONCILIATION:'r7',SUPPORT_CASES:'r8',SELLER_COMMUNICATION:'r8',
 DF_ORDER_OPERATIONS:'r9',PO_LIFECYCLE:'r10',LISTING_MANUAL:'r11',LISTING_BULK:'r11',
 TOP_ASIN_MONITORING:'r12',GMS_ANALYSIS:'r12',ADS_WALLET_REPORT:'r13',GMS_DAILY_REPORT:'r13',MANAGEMENT_REQUEST:'r4'
};
export function makeWorkflowDemoApi(profileKey){
 const state=makeDemoWorkData(profileKey),prefix=methodByProfile[profileKey],history=new Map();
 let serial=0;
 function guard(id){if(id!==demoTaskId(profileKey))throw refuse('Demo mode accepts only the current sample task.');}
 const nextId=()=> 'demo-event-'+(++serial);
 function revision(body){
   if(state.task.status!=='IN_PROGRESS')throw refuse('Start the demo work first.');
   if(body.expectedRevision!==undefined&&body.expectedRevision!==state.task.revision)throw refuse('Sample revision changed. Refresh the demo and try again.');
 }
 function changed(){state.task.revision++;return ok({revision:state.task.revision,status:state.task.status,demo:true});}
 function append(id,event){if(!history.has(id))history.set(id,[]);history.get(id).push({id:nextId(),actorId:'Demo Brand Manager',recordedAtUtc:now(),createdAtUtc:now(),...copy(event)});}
 const events=id=>history.get(id)||[];
 const methods=Object.create(null);
 // Any shared seller picker mounted inside a specialist work area also
 // receives only the sample seller directory, never production accounts.
 methods.getSellers=(filter={})=>{
   const q=String(filter.search||'').trim().toLowerCase();
   const rows=state.portfolio.filter(s=>[s.Id,s.Name].some(value=>String(value).toLowerCase().includes(q)));
   const p=paged(rows,filter);
   return ok({sellers:p.rows,pagination:p.pagination});
 };
 methods[prefix+'Task']=(id,filters={})=>{
   guard(id);
   const result=copy(state);
   if(prefix==='r5'){
     const matched=buyBoxFilter(state.items,filters),p=paged(matched,filters);
     result.items=p.rows;result.pagination=p.pagination;
     result.summary={total:state.items.length,pinnedTotal:state.items.length,needsAction:state.items.filter(x=>x.needsAction===1).length,
       openItems:state.items.filter(x=>x.outcome==='OPEN').length,historicalVerifiedRecovery:0,verified:0,
       escalated:state.items.filter(x=>x.outcome==='ESCALATED').length,excluded:0,missingMerchantMappings:0};
   }else if(['r6','r7','r8','r9','r10','r12'].includes(prefix)){
     const name=prefix==='r10'?'lines':prefix==='r12'?'rows':'items';
     let rows=state[name].filter(r=>!filters.sellerId||filters.sellerId==='ALL'||(r.sellerId||r.data?.sellerId)===filters.sellerId);
     if(prefix==='r12'){
       const q=String(filters.search||'').toLowerCase();
       rows=rows.filter(r=>(!q||[r.data.sellerId,r.data.catalog?.asin,r.data.catalog?.sku,r.data.catalog?.brand].some(v=>String(v||'').toLowerCase().includes(q)))&&
         (!filters.filter||filters.filter==='ALL'||filters.filter==='PRIORITY'&&r.data.cohort?.state==='PRIORITY'||
          filters.filter==='FLAGGED'&&r.data.flags.length>0||filters.filter==='UNREVIEWED'&&!r.decision||
          filters.filter==='FOLLOW_UP'&&r.decision?.data.disposition==='FOLLOW_UP'||filters.filter==='SELLER'&&r.data.kind==='SELLER'));
     }
     const p=paged(rows,filters);result[name]=p.rows;result.pagination=p.pagination;
   }
   return ok(result);
 };
 // The actual employee controls are shown. Only draft work is practiced;
 // production submission, approval, provider verification and delivery remain
 // intentionally unavailable in the demo.
 methods[prefix+'Command']=(id,body)=>{
   guard(id);revision(body);
   if(prefix==='r4'&&body.action==='SAVE'){
     state.task.output=copy(body.output);state.task.blocker=body.blocker??null;
     state.events.push({revision:state.task.revision+1,action:'SAVE',createdAtUtc:now(),actorId:'Demo Brand Manager'});
     return changed();
   }
   throw refuse('Demo work stays in progress. Submission, approval and real task transitions are not performed here.');
 };
 if(prefix==='r5'){
   methods.r5ItemHistory=(id,itemId)=>{guard(id);find(state.items,'id',itemId);return ok({itemId,opening:{id:'demo-opening',diagnostic:'SYNTHETIC_CATALOG_OBSERVATION',observedAtUtc:null},actions:events(itemId),attempts:[]});};
   methods.r5Action=(id,body)=>{
     guard(id);revision(body);const x=body.item||{},r=find(state.items,'id',x.itemId);
     if(String(x.note||'').trim().length<5)throw refuse('Add a sample investigation note.');
     Object.assign(r,{suspectedCause:x.reason,evidenceLevel:x.evidenceLevel,disposition:x.disposition,note:x.note,remarks:x.note,caseReference:x.caseReference,needsAction:0,actionId:nextId()});
     append(r.id,{suspectedCause:x.reason,disposition:x.disposition,evidenceLevel:x.evidenceLevel,note:x.note,caseReference:x.caseReference});
     return changed();
   };
   methods.r5Export=async(id,body)=>{
     guard(id);const format=body.format;
     if(!['xlsx','csv','json'].includes(format))throw refuse('Choose an available demo export format.');
     const rows=buyBoxFilter(state.items,body.filters).filter(r=>!body.itemIds||body.itemIds.includes(r.id));
     const fields=['asin','sku','sellerName','brand','recordedSoldBy','currentPrice','channelPrice','stockLevel','outcome','proofStatus','suspectedCause','disposition','remarks'];
     const table=[['DEMO DATA ONLY',...fields.slice(1).map(x=>x.toUpperCase())],...rows.map(r=>fields.map(k=>r[k]??''))];
     table[0][0]='DEMO ASIN';
     const fileName='demo-buy-box-affected.'+format;
     if(format==='json')return ok({format,fileName,count:rows.length,data:rows.map(r=>({...r,demo:true}))});
     if(format==='csv'){
       const quote=v=>{let s=String(v);if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
       return ok({format,fileName,count:rows.length,data:table.map(r=>r.map(quote).join(',')).join('\r\n')});
     }
     const XLSX=await import('xlsx');
     const book=XLSX.utils.book_new();
     XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(table),'Affected ASINs');
     XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Demo item ID','ASIN','Suspected cause','Action','Remark'],...rows.map(r=>[r.id,r.asin,r.suspectedCause||'',r.disposition||'',''])]),'Resolution Template');
     XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['DEMO ONLY'],['All records are synthetic. Do not upload this workbook to a real task.'],['Bulk application is not enabled in this preview.']]),'Instructions');
     return ok({format,fileName,count:rows.length,encoding:'base64',data:XLSX.write(book,{type:'base64',bookType:'xlsx'})});
   };
 }
 if(prefix==='r6'){
   methods.r6Action=(id,body)=>{guard(id);revision(body);const x=body.item,r=find(state.items,'id',x.itemId);
     if(String(x.note||'').trim().length<5)throw refuse('Add a sample investigation note.');
     Object.assign(r,{disposition:x.disposition,sourceKey:x.sourceKey,note:x.note,etaDate:x.etaDate??null,followUpDate:x.followUpDate??null,externalReceipt:x.externalReceipt??null});return changed();};
   methods.r6ReconciliationStatus=()=>ok({enabled:false});
 }
 if(prefix==='r7'){
   methods.r7Observe=(id,body)=>{guard(id);revision(body);const x=body.observation,r=find(state.items,'id',x.itemId);
     const price=Number(x.price);if(!Number.isFinite(price)||price<0)throw refuse('Enter a valid sample ASP.');
     const compatible=x.taxBasis===r.taxBasis&&x.unitBasis===r.unitBasis;
     const delta=price-Number(r.approvedPrice);
     Object.assign(r,{observedPrice:price.toFixed(2),delta:compatible?delta.toFixed(2):null,status:!compatible?'UNAVAILABLE':Math.abs(delta)>5?'EXCEPTION':'IN_TOLERANCE',observedReceipt:x.receiptId,observedSource:x.source});
     return changed();};
 }
 if(prefix==='r8'){
   const isCase=profileKey==='SUPPORT_CASES',field=isCase?'caseId':'conversationId';
   function timeline(id,sourceId){
     guard(id);const r=find(state.items,field,sourceId);
     const scope={id:sourceId,subject:r.caseSubject||r.threadSubject,status:r.caseStatus||r.threadStatus,nextAction:r.caseNextAction||r.threadNextAction,
       response:r.response,responseDueAtUtc:r.responseDueAtUtc,underlyingIssueResolved:false};
     return ok({[isCase?'case':'conversation']:scope,events:events(sourceId),linkedIssues:[],externalDeliveryConfirmed:false,pagination:{page:1,limit:50,total:events(sourceId).length}});
   }
   function record(id,sourceId,body){
     guard(id);revision(body);const r=find(state.items,field,sourceId),e=body.event;
     append(sourceId,{...e,type:e.eventType});
     if(isCase){r.caseNextAction=e.nextAction;r.caseNextFollowUpAtUtc=e.nextFollowUpAtUtc;}
     else{r.threadNextAction=e.nextAction;r.threadNextFollowUpAtUtc=e.nextFollowUpAtUtc;}
     return changed();
   }
   methods[isCase?'r8CaseTimeline':'r8ConversationTimeline']=timeline;
   methods[isCase?'r8CaseEvent':'r8ConversationEvent']=record;
   methods.r8FindExisting=(id)=>{guard(id);return ok({found:false,record:null,reuseRequiresCurrentOwner:true,verifiedExternalDelivery:false});};
 }
 if(prefix==='r9'){
   methods.r9Timeline=(id,orderId)=>{guard(id);const order=find(state.items,'id',orderId);return ok({order,progress:{state:order.state},events:events(orderId)});};
   methods.r9BatchDetails=(id,batchId)=>{guard(id);const batch=find(state.batches,'id',batchId);return ok({batch:{...batch,attempted:batch.succeeded+batch.failed},sourceIntegrated:false,
      results:state.items.slice(0,3).map((r,i)=>({id:'demo-label-result-'+i,externalOrderId:r.externalOrderId,shipmentId:r.shipmentId,outcome:i===2?'FAILED':'SUCCEEDED',note:'Illustrative label attempt',receipt:i===2?null:'DEMO-LABEL-RECEIPT',failureCode:i===2?'DEMO_UNAVAILABLE':null}))});};
   methods.r9Stage=(id,body)=>{guard(id);revision(body);const e=body.evidence,r=find(state.items,'id',e.orderId);
     const milestone={INVOICE_RECORDED:['invoice',null],PRINT_CONFIRMED:['print','label'],PACKED_CONFIRMED:['pack','print'],RTD_RECORDED:['rtd','pack']};
     if(Object.hasOwn(milestone,e.eventType)){const [key,dep]=milestone[e.eventType];if(dep&&!r.stages[dep])throw refuse('Complete the preceding sample stage first.');r.stages[key]=true;}
     else if(e.eventType==='EXCEPTION_RECORDED'){r.exceptionOpen=true;r.nextAction=e.nextAction;r.nextFollowUpAtUtc=e.nextFollowUpAtUtc;r.exceptionOwnerId='Demo Brand Manager';}
     else if(e.eventType==='EXCEPTION_CLEARED'){r.exceptionOpen=false;}
     else throw refuse('Preview only: manifest, pickup and dispatch confirmation are not simulated.');
     append(r.id,e);state.pageSummary.exceptions=state.items.filter(x=>x.exceptionOpen).length;state.pageSummary.incomplete=state.items.length-state.pageSummary.exceptions;return changed();};
 }
 if(prefix==='r10'){
   methods.r10Timeline=(id,lineId)=>{guard(id);const line=find(state.lines,'id',lineId);return ok({line,progress:line.progress,events:events(lineId)});};
   methods.r10Event=(id,lineId,body)=>{guard(id);revision(body);const r=find(state.lines,'id',lineId),e=body.evidence;
     if(e.kind==='SELLER_ACCEPTED'){if(!Number.isInteger(e.quantity)||e.quantity<0||e.quantity>r.orderedQuantity)throw refuse('Sample accepted quantity must be within ordered quantity.');r.progress.acceptedQuantity=e.quantity;}
     else if(e.kind==='PRICE_DISPUTED')r.progress.priceDisputeOpen=true;
     else if(e.kind==='EXCEPTION_RAISED'){r.progress.exceptionOpen=true;r.progress.exceptionOwnerId=e.ownerId;r.progress.nextFollowUpAtUtc=e.dueAtUtc;}
     else throw refuse('This PO milestone is inspectable, but not simulated in the preview.');
     append(lineId,e);return changed();};
 }
 if(prefix==='r11'){
   methods.r11Catalog=(id,filter={})=>{guard(id);const q=String(filter.search||'').toLowerCase(),rows=demoCatalog().filter(x=>(!filter.sellerId||x.sellerId===filter.sellerId)&&(!q||[x.asin,x.sku].some(v=>v.toLowerCase().includes(q))));const p=paged(rows,filter);return ok({items:p.rows,pagination:p.pagination});};
   methods.r11Source=(id,batchId)=>{guard(id);const batch=find(state.batches,'id',batchId);return ok({sourceText:'DEMO ONLY,SKU,ASIN\n'+batch.batch.rows.map(r=>'Synthetic,'+r.sku+','+r.asin).join('\n')});};
   methods.r11Event=(id,batchId,body)=>{guard(id);revision(body);const b=find(state.batches,'id',batchId),e=body.evidence;
     if(e.kind==='SUBMITTED_EXTERNAL'){if(b.progress.approval!=='APPROVED')throw refuse('The sample diff requires approval before recording submission.');b.progress.submittedAtUtc=e.occurredAtUtc;}
     else if(e.kind==='FOLLOW_UP'){const p=find(b.progress.rows,'rowNo',e.rowNo);p.followup={ownerId:e.ownerId,dueAtUtc:e.dueAtUtc,nextAction:e.nextAction};}
     else if(e.kind==='PROCESSING_RESULT'){const p=find(b.progress.rows,'rowNo',e.rowNo);p.processing=e.outcome;p.fieldErrors=e.fieldErrors||[];}
     else throw refuse('Live listing observation or verification is not simulated.');
     b.events.push({id:nextId(),actorId:'Demo Brand Manager',recordedAtUtc:now(),evidence:copy(e)});return changed();};
 }
 if(prefix==='r12'){
   methods.r12Decide=(id,body)=>{guard(id);revision(body);if(body.snapshotId!==state.snapshot.id)throw refuse('Use the current sample snapshot.');
     for(const decision of body.decisions||[]){const row=state.rows.find(r=>r.data.subjectKey===decision.subjectKey);if(!row)throw refuse('Sample subject not found.');row.decision={id:nextId(),data:copy(decision)};}
     state.disposition.reviewed=state.rows.filter(r=>r.decision).length;state.disposition.ready=state.disposition.reviewed;
     state.disposition.followups=state.rows.filter(r=>r.decision?.data.disposition==='FOLLOW_UP').length;state.disposition.complete=state.disposition.ready===state.rows.length;return changed();};
   methods.r12Export=id=>{guard(id);return ok({demo:true,snapshot:state.snapshot,rows:state.rows});};
 }
 if(prefix==='r13'){
   methods.r13Wallet=(id,sellerId,body)=>{guard(id);revision(body);const r=state.brands.find(x=>x.brand.sellerId===sellerId);if(!r)throw refuse('Sample seller not found.');
     const e=body.evidence;if(e.kind!=='BALANCE_OBSERVED'||!Number.isSafeInteger(e.balanceMinor)||e.balanceMinor<0)throw refuse('Only sample wallet balance observations are supported; no recharge is performed.');
     r.wallet={...r.wallet,balanceMinor:e.balanceMinor,balanceObservedAtUtc:e.observedAtUtc,status:e.balanceMinor<r.wallet.thresholdMinor?'LOW_BALANCE':'OBSERVED_BALANCE'};
     r.walletEvents.push({id:nextId(),data:copy(e)});r.narrativeCurrent=false;return changed();};
   methods.r13Narrative=(id,sellerId,body)=>{guard(id);revision(body);const r=state.brands.find(x=>x.brand.sellerId===sellerId);if(!r||body.captureId!==state.capture.id)throw refuse('Use the current sample report.');
     r.narrative={id:nextId(),data:copy(body.input)};r.narrativeCurrent=true;return changed();};
 }
 if(prefix==='r4'){
   methods.r4Handoffs=id=>{guard(id);return ok({handoffs:[]});};
   methods.r4HandoffPeople=id=>{guard(id);return ok({people:[{id:'demo-supervisor',name:'Demo Supervisor',role:'Supervisor'}]});};
 }
 // Never return a live method when a specialist adds a new capability.
 const transport=Object.freeze(Object.fromEntries(Object.entries(methods).map(([key,fn])=>[key,async(...args)=>fn(...args)])));
 const unavailable=async()=>{throw refuse();};
 return new Proxy(transport,{
   get(target,key){
     if(typeof key!=='string'||key==='then')return undefined;
     if(!Object.hasOwn(target,key))return unavailable;
     return target[key];
   }
 });
}
