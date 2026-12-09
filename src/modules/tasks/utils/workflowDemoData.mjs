// Synthetic responses for the same work-area contracts as the specialist APIs.
// These are never task IDs, provider observations or actual seller accounts.
import {demoProfile} from './workflowDemoCatalog.mjs';
export const demoTaskId=key=>'DEMO-TASK-'+key;
export const demoHash='demo-only-not-an-evidence-hash';
const date=(minutes=0)=>new Date(Date.now()+minutes*60000).toISOString();
const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
const sellers=[{id:'DEMO-SELLER-01',name:'Demo Apparel',marketplace:'amazon.in'},{id:'DEMO-SELLER-02',name:'Demo Home',marketplace:'amazon.in'}];
const portfolio=sellers.map(s=>({Id:s.id,Name:s.name,Marketplace:s.marketplace}));
const catalog=Array.from({length:6},(_,i)=>({
 id:'demo-item-'+(i+1),catalogId:'demo-catalog-'+(i+1),sellerId:sellers[i%2].id,sellerName:sellers[i%2].name,
 marketplace:'amazon.in',asin:'DEMOASIN0'+(i+1),sku:'DEMO-SKU-0'+(i+1),brand:sellers[i%2].name,
 productTitle:['Cotton shirt','Storage basket','Linen trousers','Table mat','Casual tee','Cushion cover'][i],
 parentage:'STANDALONE',parentAsin:null,parentSku:null
}));
const task=key=>({id:demoTaskId(key),profileKey:key,title:demoProfile(key).title+' (Demo)',priority:demoProfile(key).priority,
 status:'IN_PROGRESS',reviewStatus:'NOT_REVIEWED',revision:1,versionId:'demo-version-1',templateId:'demo-template',
 assignedTo:'Demo Brand Manager',reviewerId:'Demo Supervisor',dueAtUtc:date(240)});
const base=key=>({task:task(key),sellers:structuredClone(sellers),portfolio:structuredClone(portfolio),items:[],reviews:[],submitted:null,submission:null,events:[],escalations:[]});
const page=(rows,limit=50)=>({page:1,limit,total:rows.length,hasMore:false});
const stock=[45,0,62,12,null,37],prices=[799,1099,599,449,1299,699],channel=[749,1099,599,429,1199,699];
function buyBox(key){
 const data=base(key);
 data.task={...data.task,verificationProviderEnabled:false,trustedProofRequired:true,verificationDelayMinutes:10,policyHash:demoHash};
 data.items=catalog.map((item,i)=>({...item,recordedSoldBy:'Demo Competitor '+(i%2?'B':'A'),currentPrice:prices[i],channelPrice:channel[i],
   openingCurrentPrice:prices[i],openingChannelPrice:channel[i],stockLevel:stock[i],openingStockLevel:stock[i],
   dailyBrandQuantity:stock[i],dailyVcQuantity:i===1?0:stock[i],inventoryReportDate:day(-1),inventoryRevision:1,
   inventoryMatchStatus:i===4?'IDENTITY_CONFLICT':'MATCHED',availabilityStatus:i===1?'Unavailable':'Available',
   availability:i===1?'Out of stock':'In stock',outcome:i===4?'ESCALATED':'OPEN',proofStatus:i===4?'UNAVAILABLE':'PENDING',
   suspectedCause:i===1?'INVENTORY':i===2?'PRICE':null,disposition:i===1?'WAITING_SELLER':i===2?'ACTION_TAKEN':null,
   actionId:i===1||i===2?'demo-action-'+i:null,needsAction:i===1||i===2?0:1,
   remarks:i===1?'Demo: replenishment follow-up pending':i===2?'Demo: price correction recorded':null,
   verificationState:i===4?'ESCALATED':'NOT_SUBMITTED',attemptCount:i===4?1:0,catalogUpdatedAt:date(-30),baselineObservationId:'demo-observation-'+i
 }));
 data.businessOutcome='AWAITING_VERIFICATION';
 return data;
}
function oos(key){
 const d=base(key);d.items=catalog.slice(0,4).map((x,i)=>({...x,incidentId:'DEMO-OOS-'+(i+1),legacyStatus:'OPEN',
 disposition:i===1?'INVESTIGATING':null,sourceKey:i===1?'MANUAL':null,note:i===1?'Demo: investigate inventory discrepancy':'',
 etaDate:i===1?day(3):null,followUpDate:i===1?day(1):null,verificationState:'NOT_SCHEDULED',outcome:'OPEN'}));
 d.businessOutcome='NOT_CERTIFIED';d.verification={enabled:true,liveProviderCertified:false,summary:{verified:0,pending:2,escalated:1}};
 d.escalations=[{id:'demo-escalation',itemId:d.items[0].id,reviewerId:'Demo Supervisor',fallbackQueue:'OPERATIONS_ESCALATION',reason:'PROVIDER_UNAVAILABLE',createdAtUtc:date(-90)}];
 return d;
}
function asp(key){
 const d=base(key);d.policy={currency:'INR',tolerancePaise:500,taxBasis:'INCLUSIVE',unitBasis:'EACH',observationSources:['BRAND_CENTRAL','RETAILOPS']};
 d.items=catalog.slice(0,4).map((x,i)=>({...x,approvedPrice:['699.00','899.00','1199.00','499.00'][i],observedPrice:['749.00','899.00','1149.00',null][i],
 delta:['50.00','0.00','-50.00',null][i],status:['EXCEPTION','IN_TOLERANCE','EXCEPTION','UNAVAILABLE'][i],
 baselineId:'demo-baseline-'+i,approvedVersion:'DEMO-AC-01',taxBasis:'INCLUSIVE',unitBasis:'EACH',effectiveAtUtc:date(-1440),
 observedReceipt:i===3?null:'DEMO-PRICE-'+i,caseId:i===0||i===2?'DEMO-ASP-'+i:null}));
 d.handoffs=[];d.rechecks=[];return d;
}
function coordination(key){
 const d=base(key),isCase=key==='SUPPORT_CASES';d.profileKey=key;
 d.policy={clockMode:'ELAPSED_UTC',approvedSourceKeys:['MANUAL_PORTAL','MANUAL_CONTACT','EXTERNAL_RECEIPT'],responseTargetsMinutes:isCase?null:{WHATSAPP:120,PHONE:15,EMAIL:1440}};
 d.items=sellers.map((s,i)=>({bindingId:'demo-binding-'+i,sellerId:s.id,marketplace:s.marketplace,
 ...(isCase?{kind:'CASE',caseId:'demo-case-'+i,externalCaseId:'DEMO-CASE-00'+(i+1),provider:'AMAZON',providerAccountId:'demo-account',
 caseSubject:i?'Buy Box eligibility':'Listing suppression',caseCategory:i?'BUY_BOX':'LISTING',caseStatus:'OPEN',caseOwnerId:'Demo Brand Manager',
 caseNextAction:i?'Prepare evidence requested by support':'Check latest support response',caseNextFollowUpAtUtc:date(90),caseReportedAtUtc:date(-180),lastProviderReplyAtUtc:date(-60)}
 :{kind:'COMMUNICATION',conversationId:'demo-conversation-'+i,externalThreadId:'DEMO-THREAD-00'+(i+1),channel:i?'EMAIL':'WHATSAPP',
 threadSubject:i?'Approved price confirmation':'Inventory report request',threadCategory:i?'PRICE':'INVENTORY',threadStatus:'OPEN',
 threadNextAction:i?'Check approved price against catalog':'Request updated stock report',threadNextFollowUpAtUtc:date(60),responseDueAtUtc:date(120),response:{state:'AWAITING_RESPONSE'}})}));
 return d;
}
function df(key){
 const d=base(key);d.config={timeZone:'Asia/Kolkata',downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,workdays:[1,2,3,4,5,6],
 terminalCondition:'READY_FOR_PICKUP',primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',manifestCloseRule:'AFTER_DISPATCH',
 sourceProvenances:['MANUAL_PORTAL','EXTERNAL_FILE','WAREHOUSE_ATTESTATION','CARRIER_RECEIPT']};
 d.items=catalog.slice(0,4).map((x,i)=>({...x,bindingId:'demo-order-binding-'+i,sourceAccountId:'demo-account',externalOrderId:'DEMO-DF-00'+(i+1),
 shipmentId:'DEMO-SHIP-'+i,warehouseId:'DEMO-WH',carrier:'Demo Carrier',sourcePath:i===3?'VENDOR_CENTRAL':'BRAND_CENTRAL',
 printerReady:true,qzTrayReady:false,observedAtUtc:date(-60),processingDueAtUtc:date(90+i*40),sourceReceipt:'DEMO-ORDER-'+i,
 stages:{invoice:i>0,label:i>1,print:i===3,pack:false,rtd:false,manifest:false,pickup:false,dispatch:false},
 state:'IN_PROGRESS',terminal:false,exceptionOpen:i===3,labelCutoff:i>1?'BEFORE_CUTOFF':null,manifestId:null,eventCount:0,
 ...(i===3&&{nextAction:'Demo: confirm printer and label',exceptionOwnerId:'Demo Brand Manager',nextFollowUpAtUtc:date(60)})}));
 d.batches=[{id:'demo-label-batch',batchReference:'DEMO-LABEL-001',sourcePath:'BRAND_CENTRAL',succeeded:2,failed:1,recordedAtUtc:date(-20)}];
 d.manifests=[];d.pageSummary={terminal:0,exceptions:1,incomplete:3,lateLabels:0};return d;
}
function po(key){
 const d=base(key);d.config={};d.lines=catalog.slice(0,4).map((x,i)=>({...x,id:'demo-po-line-'+i,sourceAccountId:'demo-account',
 externalPoId:'DEMO-PO-00'+(i+1),externalLineId:'1',fcCode:'DEMO-FC',currency:'INR',orderedQuantity:[100,60,150,20][i],
 approvedUnitMinor:[24900,49900,59900,79900][i],approvedPriceRef:'DEMO-APPROVED-PRICE',priceTaxBasis:'EXCLUSIVE',priceUnitBasis:'EACH',
 sourceObservedAtUtc:date(-60),poCloseAtUtc:date(2880),sourceReceipt:'DEMO-PO-SOURCE',sourceBatchHash:demoHash,
 progress:{acceptedQuantity:[80,60,150,0][i],invoicedQuantity:[0,60,100,0][i],priceDisputeOpen:i===3,externalClosed:false,
 exceptionOpen:false,fullyInvoiced:i===1,invoiceReady:i===0},checkpoint:{receive:'ON_TIME'},confirmationCheckpoint:null}));
 d.batches=[{id:'demo-po-import',createdAtUtc:date(-60),results:d.lines.map((_,index)=>({index,result:'NEW_PREPARED'}))}];
 d.followups=[];return d;
}
function listing(key){
 const d=base(key),bulk=key==='LISTING_BULK';
 d.config={allowedFields:['title','description','color','size'],clearableFields:['description'],recheckMinutes:20,deadlineMinutes:120,maxRows:20,maxSourceAgeMinutes:1440,fallbackQueue:'CATALOG_REVIEW',schemaVersion:'RETAILOPS_LISTING_DIFF_CSV_V1'};
 const rows=catalog.slice(0,bulk?3:1).map((x,i)=>({...x,rowNo:i+1,sourceAccountId:'demo-account',relationshipType:'',updateDelete:'PartialUpdate',
 before:{title:x.productTitle},changes:{title:{operation:'SET',value:'Demo '+x.productTitle+' regular fit'}},sourceReceipt:'DEMO-LISTING-SNAPSHOT',
 observedAtUtc:date(-30),rationale:'Example: clarify product title using approved specifications.'}));
 d.batches=[{id:'demo-listing-batch',batch:{profile:key,rows,sourceHash:demoHash,correctionOf:null,correctionRows:[]},
 progress:{approval:bulk?'APPROVED':'DRAFT',diffHash:demoHash,submittedAtUtc:bulk?date(-20):null,recheckAtUtc:date(20),deadlineAtUtc:date(120),
 rows:rows.map((x,i)=>({rowNo:x.rowNo,processing:bulk?['ACCEPTED','REJECTED','PENDING'][i]:'PENDING',verification:'UNKNOWN',mismatches:[],fieldErrors:i===1?[{field:'title',reason:'Demo processing rejection'}]:[],followup:null}))},events:[],reports:[]}];
 d.disposition={active:d.batches[0].progress.rows,complete:false};return d;
}
function performance(key){
 const d=base(key),gms=key==='GMS_ANALYSIS';
 d.config={currency:'INR',rankMetric:'orderedRevenue',cohortPercent:80,declinePercent:10,ratingThreshold:4,maxCatalogAgeMinutes:1440,maxRangeDays:31,maxCatalogItems:5000,
 includeAds:false,includeTargets:gms,allowMissingTarget:true,manualChecks:[],fallbackQueue:'PERFORMANCE_REVIEW'};
 const subjects=gms?sellers.map((s,i)=>({sellerId:s.id,sellerName:s.name,marketplace:'amazon.in',id:'demo-total-'+i})):catalog.slice(0,4);
 d.rows=subjects.map((x,i)=>{
  const current=[48000,35000,12000,6000][i]*(gms?3:1),previous=[60000,30000,15000,6000][i]*(gms?3:1);
  return {id:'demo-performance-'+i,data:{subjectKey:(gms?'SELLER:':'CATALOG:')+(gms?x.sellerId:x.catalogId),kind:gms?'SELLER':'CATALOG',
   sellerId:x.sellerId,marketplace:'amazon.in',catalogId:gms?null:x.catalogId,mappingStatus:'UNIQUE',
   catalog:gms?null:{asin:x.asin,sku:x.sku,brand:x.brand,title:x.productTitle,freshness:'CURRENT',rating:i===0?3.8:4.4,currentPrice:prices[i],stockLevel:stock[i],buyBoxWin:i===1},
   gms:{currentRevenue:current,previousRevenue:previous,currentUnits:Math.round(current/600),previousUnits:Math.round(previous/600),currentDays:7,previousDays:7,expectedDays:7,
   currentCoverage:'OBSERVED_DAYS_COMPLETE',previousCoverage:'OBSERVED_DAYS_COMPLETE',revenueChangePct:Math.round((current/previous-1)*1000)/10,unitChangePct:null,comparisonStatus:'COMPARABLE'},
   cohort:gms?null:{state:i<2?'PRIORITY':'NON_PRIORITY',rank:i+1},ads:{status:'NOT_CONFIGURED'},
   target:gms?{status:'COMPARABLE',target:180000,actual:current,attainmentPct:Math.round(current/1800),basis:'DEMO_ORDERED_REVENUE'}:null,
   flags:i%2===0?['GMS_MATERIAL_DECLINE']:[],issueRefs:[]}};
 });
 d.snapshot={id:'demo-snapshot',hash:demoHash,latest:true,count:d.rows.length,meta:{window:{current:{from:day(-7),to:day(-1)},previous:{from:day(-14),to:day(-8)}},
 capturedAtUtc:date(-20),cohorts:sellers.map(s=>({sellerId:s.id,eligibleItems:2,priorityItems:1,unknownItems:0,nonPositiveItems:0,incompleteItems:0,priorityContributionPct:80,fullCoverage:true})),
 brandSummaries:[],sources:{mode:'SYNTHETIC_DEMO'},coverageNotes:['Illustrative source coverage only.']}};
 d.history=[];d.disposition={reviewed:0,total:d.rows.length,ready:0,followups:0,expired:0,targetBlocked:0,complete:false};return d;
}
function reports(key){
 const d=base(key),ads=key==='ADS_WALLET_REPORT';d.config={profileKey:key,currency:'INR',timeZone:'Asia/Kolkata',lagDays:1,cutoffLocal:'09:00',includeToday:false,
 adsSource:ads?'CANONICAL_ADS':'NOT_APPLICABLE',walletMaxAgeMinutes:1440,allowIncomplete:true,distributionRequired:true,materialChangePct:20,asinLimit:10,fallbackQueue:'REPORT_REVIEW'};
 d.reportDate=day(0);const period={from:day(-1),to:day(-1),days:1};
 const sales=(n,p=period)=>({period:p,status:'OBSERVED_DAYS_COMPLETE',observedDays:p.days,expectedDays:p.days,metrics:{orderedRevenue:n,orderedUnits:Math.round(n/600),shippedRevenue:Math.round(n*.8),shippedUnits:Math.round(n/750),asp:600}});
 d.capture={id:'demo-report-capture',hash:demoHash,latest:true,revision:1,meta:{capturedAtUtc:date(-20),sourceMode:'SYNTHETIC_DEMO',periods:{reportDate:d.reportDate,performance:period}}};
 d.history=[];d.submissionHistory=[];d.brands=sellers.map((s,i)=>{
 const b={id:'demo-brand-'+i,sellerId:s.id,sellerName:s.name,marketplace:'amazon.in',walletAccountRef:'DEMO-WALLET-'+i,walletThresholdMinor:50000,destinationId:'demo-destination-'+i,destinationLabel:'Demo seller group',destinationChannel:'WHATSAPP'};
 const n=i===0?12000:6000;
 return {brand:b,source:{id:'demo-source-'+i,brandId:b.id,sellerId:s.id,hash:demoHash,data:{sellerId:s.id,sellerName:s.name,capturedAtUtc:date(-20),reportDate:d.reportDate,performancePeriod:period,
 ...(ads?{ads:{source:'CANONICAL_DAILY_ADS',status:'OBSERVED_DAYS_COMPLETE',totals:{spend:i?1500:2000,sales:i?4500:10000,totalSales:n,orders:i?9:20},
 ratios:{acos:{value:i?33.3:20},tacos:{value:i?25:16.7},roas:{value:i?3:5}}},sales:sales(n)}:
 {periods:{yesterday:sales(n),last7:sales(n*7,{from:day(-7),to:day(-1),days:7}),mtd:sales(n*10,{from:day(-10),to:day(-1),days:10})},target:{status:'COMPARABLE',actual:n*10,target:300000,achievementPct:n/3000}}),
 issueRefs:[]}},wallet:{balanceMinor:i?30000:800000,balanceObservedAtUtc:date(-60),thresholdMinor:50000,status:i?'LOW_BALANCE':'OBSERVED_BALANCE'},
 walletEvents:[],narrative:null,narrativeCurrent:false,readiness:{ready:false,status:'BLOCKED',exceptions:ads&&i?['LOW_BALANCE']:[]},deliveryState:'NOT_ATTEMPTED',delivery:[]};
 });
 d.readiness={total:d.brands.length,ready:0,complete:false};d.distribution={required:true,approved:false,artifactCount:0,total:d.brands.length,confirmed:0,status:'NOT_APPROVED'};return d;
}
function management(key){
 const d=base(key);d.task={...d.task,category:'GENERAL',objective:'Demo: review three catalog listings and prepare an item-level correction plan.',
 acceptanceCriteria:'Document the ASIN, observed issue, proposed correction and responsible owner.',deliverableKind:'TEXT',deliverableLabel:'Catalog audit and correction report',
 minimumEvidence:1,draftRevision:0,output:{kind:'TEXT',value:'Demo: reviewed product titles. Two product descriptions need seller confirmation.'},blocker:null,businessOutcome:'NOT_VERIFIED'};
 d.evidence=[];d.submissions=[];return d;
}
const factories={BUY_BOX_RECOVERY:buyBox,OOS_REPLENISHMENT:oos,ASP_RECONCILIATION:asp,SUPPORT_CASES:coordination,SELLER_COMMUNICATION:coordination,
 DF_ORDER_OPERATIONS:df,PO_LIFECYCLE:po,LISTING_MANUAL:listing,LISTING_BULK:listing,TOP_ASIN_MONITORING:performance,GMS_ANALYSIS:performance,
 ADS_WALLET_REPORT:reports,GMS_DAILY_REPORT:reports,MANAGEMENT_REQUEST:management};
export function makeDemoWorkData(key){
 if(!Object.hasOwn(factories,key)||!demoProfile(key))throw Error('Unknown demo workflow');
 const data=factories[key](key);data.pagination=page(data.rows||data.lines||data.items);return data;
}
export const demoCatalog=()=>structuredClone(catalog);
export const demoWorkKeys=Object.freeze(Object.keys(factories));
