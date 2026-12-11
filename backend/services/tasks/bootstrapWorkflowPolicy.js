'use strict';
// Deployment-owned policy suggestions. Explicit plan approval is mandatory;
// no values are represented as workbook SLA facts or live marketplace evidence.
const contracts=require('./canonicalContracts');
const routing=require('./r25RoutingPolicy');
const registry=require('./r14OperationsPolicy');
const modules={
 R4:'managementR4',R5:'r5BuyBoxService',R6:'r6OosService',R7:'r7AspService',
 R8:'r8CasesCommunicationsService',R9:'r9DfService',R10:'r10PoService',
 R11:'r11ListingService',R12:'r12PerformanceService',R13:'r13ReportService'
};
const publishFields={R6:'verification',R7:'pricing',R8:'configuration',R9:'processing',R10:'processing',R11:'processing',R12:'processing',R13:'processing'};
const onDemand=new Set(['MANAGEMENT_REQUEST','LISTING_MANUAL','LISTING_BULK']);
const reports=new Set(['ADS_WALLET_REPORT','GMS_DAILY_REPORT']);
const workMinutes=Object.freeze({DF_ORDER_OPERATIONS:60,GMS_DAILY_REPORT:30,ADS_WALLET_REPORT:30,BUY_BOX_RECOVERY:30,OOS_REPLENISHMENT:30,ASP_RECONCILIATION:30,SUPPORT_CASES:30,SELLER_COMMUNICATION:30,TOP_ASIN_MONITORING:45,GMS_ANALYSIS:30,PO_LIFECYCLE:60,MANAGEMENT_REQUEST:60,LISTING_MANUAL:60,LISTING_BULK:120});
const listingFields=['title','highlights','brand','model','browseNodes','bullet1','bullet2','bullet3','bullet4','bullet5','description','searchTerms','imageReferences','productDetails'];
function fail(message){throw Error(message);}
function profile(key){const p=registry.profiles.find(x=>x.profileKey===key);if(!p)fail('Unknown workflow: '+key);return p;}
function engine(key){return require('./'+modules[profile(key).phase]);}
function defaults(key){
 profile(key);
 const cadence=onDemand.has(key)?'MANUAL':key==='PO_LIFECYCLE'?'TWICE_WEEKLY':'DAILY';
 return {workingMinutes:workMinutes[key],frequency:cadence,...(cadence==='TWICE_WEEKLY'?{weekdays:[1,4]}:{}),processing:
 key==='ASP_RECONCILIATION'?{taxBasis:null,unitBasis:null}:
 key==='PO_LIFECYCLE'?{priceTaxBasis:null,priceUnitBasis:null,allowPartialLines:null,allowPartialInvoices:null}:
 {}};
}
function validateOptions(options){
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!['workingMinutes','frequency','localTime','weekdays','monthDay','sellerIds','processing'].includes(k)))fail('Unsupported workflow configuration field.');
 if(!Number.isSafeInteger(options.workingMinutes)||options.workingMinutes<1||options.workingMinutes>525600)fail('Working minutes must be a positive integer.');
 if(!['MANUAL','DAILY','WEEKLY','TWICE_WEEKLY','MONTHLY'].includes(options.frequency))fail('Choose a supported cadence.');
 if(options.localTime!=null&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(options.localTime))fail('Use local time HH:MM.');
 if(!options.processing||typeof options.processing!=='object'||Array.isArray(options.processing))fail('Processing configuration must be an object.');
 if(options.sellerIds!==undefined&&(!Array.isArray(options.sellerIds)||!options.sellerIds.length||new Set(options.sellerIds).size!==options.sellerIds.length))fail('Choose unique seller IDs or omit the workflow filter.');
 if(options.sellerIds)options.sellerIds.forEach(contracts.id);
 return options;
}
function preparedDefinition({definition,actorId,calendar,options,standard}){
 const key=definition.profileKey;
 profile(key);validateOptions(options);
 let d=structuredClone(definition);
 if(!d.activities.length)fail('The saved template has no activities. Restore the master SOP before publishing.');
 if(!d.policy?.completion?.requiredOutputKeys?.length&&!d.activities.some(a=>a.required)){
  // Master workbook activities remain as authored, including alternate methods.
  // Add a separate, explicitly system-authored final work result.
  let key='BOOTSTRAP_RESULT';while(d.activities.some(a=>a.key===key))key+='_1';
  d.activities.push({key,title:'Record work result',instructions:'Record the completed work, affected records, outstanding issues and next actions for review.',required:true,outputKind:'TEXT',dependsOn:[],alternativeGroup:null});
 }
 if(d.policy?.schedule?.calendarId&&d.policy.schedule.calendarId!==calendar.id)fail('Saved draft uses a different working calendar. Review it before automatic setup.');
 if(d.policy?.schedule?.timeZone&&d.policy.schedule.timeZone!==calendar.definition.timeZone)fail('Saved draft time zone differs from the approved calendar.');
 d=standard(d,{ownerId:actorId,calendar:{id:calendar.id,timeZone:calendar.definition.timeZone},workingMinutes:d.policy?.deadlines?.workingMinutes??options.workingMinutes,marketplace:'amazon.in'});
 if(!d.description.trim())d.description=d.policy.completion.criteria;
 if(!d.policy.sources.maxAgeMinutes)d.policy.sources.maxAgeMinutes=key==='BUY_BOX_RECOVERY'?60:1440;
 // The shared editor's default inventory list includes the three Amazon sources.
 const normalized=contracts.definition(d);
 const gaps=contracts.readiness(normalized.value);
 if(!gaps.policyComplete)fail('Unresolved saved template settings: '+gaps.missingPolicy.join(', '));
 const p=normalized.value.policy;
 if(p.schedule.frequency!=='MANUAL'||!routing.valid(p)||routing.internal(p))fail('Use a reusable seller-work template with current supervisor or explicit eligible people.');
 if(p.review.mode!==(key==='BUY_BOX_RECOVERY'?'SYSTEM_FIRST':'HUMAN')||p.completion.mode!==(key==='BUY_BOX_RECOVERY'?'VERIFIED_RECOVERY':key==='MANAGEMENT_REQUEST'?'DELIVERABLES':'MONITORING_DISPOSITION'))fail('Saved review or completion settings conflict with the specialist workflow.');
 if(!p.deadlines.workingMinutes)fail('A working-minute time limit is required for recurring work.');
 return normalized;
}
function processingFor(key,definition,calendar,options){
 const p=definition.policy,phase=profile(key).phase,q=p.escalation?.fallbackQueue||'OPERATIONS_ESCALATION';
 const age=p.sources.maxAgeMinutes||1440,sourceKeys=p.sources.allowedSourceKeys||[];
 const days=calendar.definition.workingDays.map(x=>x%7),zone=calendar.definition.timeZone;
 const override=options.processing;
 if(phase==='R4'){if(Object.keys(override).length)fail('Management work needs no specialist processing fields.');return null;}
 if(phase==='R5'){if(Object.keys(override).length)fail('Buy Box verification settings are managed by the server.');return require('./r5BuyBoxPolicy').managedPolicy(definition);}
 let base,validate;
 if(phase==='R6'){
  const sourcePriority=['BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL'];
  base={marketplace:'amazon.in',sourcePriority,maxAgeMinutesBySource:Object.fromEntries(sourcePriority.map(s=>[s,Math.min(age,10080)])),recoveryBasis:'BOTH',minimumQuantity:1,followUpMinutes:Math.min(60,p.escalation.afterMinutes),escalationAfterMinutes:p.escalation.afterMinutes};
  validate=require('./r6OosPolicy').policy;
 }else if(phase==='R7'){
  base={currency:'INR',taxBasis:null,unitBasis:null,tolerancePaise:500,baselineSource:'ACCOUNTING_CENTRAL',observationSources:sourceKeys.filter(x=>x!=='ACCOUNTING_CENTRAL'),maxObservationAgeMinutes:age,recheckCriterion:'WITHIN_APPROVED_TOLERANCE',handoffMode:'DOCUMENTED_EXTERNAL',fallbackQueue:q};
  validate=require('./r7AspPolicy').policy;
 }else if(phase==='R8'){
  base={clockMode:'ELAPSED_UTC',meetingMode:'EXPLICIT_MEETING_TIME',responseTargetsMinutes:key==='SUPPORT_CASES'?null:{WHATSAPP:120,PHONE:60,EMAIL:1440},approvedSourceKeys:sourceKeys,fallbackQueue:q,requiresNextAction:true};
  validate=x=>require('./r8CaseCommunicationPolicy').config(x,key);
 }else if(phase==='R9'){
  base={timeZone:zone,workdays:days,downloadCutoffLocal:'13:30',maxLabelsPerBatch:50,primarySource:'BRAND_CENTRAL',fallbackSource:'VENDOR_CENTRAL',terminalCondition:'DISPATCH_RECORDED',manifestCloseRule:'AFTER_DISPATCH',sourceProvenances:['MANUAL_PORTAL','EXTERNAL_FILE','WAREHOUSE_ATTESTATION','CARRIER_RECEIPT'],fallbackQueue:q,printerPrerequisite:'EXPLICIT_CONFIRMATION'};
  validate=require('./r9DfPolicy').config;
 }else if(phase==='R10'){
  base={timeZone:zone,workdays:days,receiveWeekday:1,confirmWeekday:4,receiveCutoffLocal:calendar.definition.endLocal,confirmCutoffLocal:calendar.definition.endLocal,eligibleFcCodes:['ISK3'],currency:'INR',accountsQueue:'ACCOUNTS',disputeQueue:q,allowPartialLines:null,allowPartialInvoices:null,priceTaxBasis:null,priceUnitBasis:null};
  validate=require('./r10PoPolicy').policy;
 }else if(phase==='R11'){
  base={allowedFields:key==='LISTING_BULK'?['title','bullet1','bullet2','bullet3','bullet4','bullet5','description','searchTerms']:listingFields,clearableFields:[],recheckMinutes:20,deadlineMinutes:120,maxRows:50,maxSourceAgeMinutes:Math.min(age,10080),fallbackQueue:q,schemaVersion:'RETAILOPS_LISTING_DIFF_CSV_V1'};
  validate=require('./r11ListingPolicy').policy;
 }else if(phase==='R12'){
  base={currency:'INR',rankMetric:'orderedRevenue',cohortPercent:80,declinePercent:10,ratingThreshold:4,maxCatalogAgeMinutes:Math.min(age,10080),maxRangeDays:31,maxCatalogItems:5000,includeAds:key==='TOP_ASIN_MONITORING',includeTargets:true,allowMissingTarget:true,manualChecks:[],fallbackQueue:q};
  validate=require('./r12PerformancePolicy').policy;
 }else if(phase==='R13'){
  const ads=key==='ADS_WALLET_REPORT';
  base={profileKey:key,currency:'INR',timeZone:'Asia/Kolkata',lagDays:ads?2:1,cutoffLocal:calendar.definition.startLocal,includeToday:!ads,adsSource:ads?'NORMALIZED_ADBREW_CSV':'NOT_APPLICABLE',walletMaxAgeMinutes:1440,allowIncomplete:true,distributionRequired:ads,materialChangePct:10,asinLimit:10,fallbackQueue:q};
  validate=require('./r13ReportPolicy').policy;
 }
 if(Object.keys(override).some(k=>!Object.hasOwn(base,k)))fail('Unsupported specialist processing setting.');
 const config=validate({...base,...override});
 const same=(a,b)=>JSON.stringify([...new Set(a)].sort())===JSON.stringify([...new Set(b)].sort());
 if(phase==='R6'&&(!same(config.sourcePriority,sourceKeys)||config.escalationAfterMinutes!==p.escalation.afterMinutes||config.marketplace!=='amazon.in'))fail('Inventory source or escalation settings differ from the saved template.');
 if(phase==='R7'&&!same([config.baselineSource,...config.observationSources],sourceKeys))fail('Price data sources differ from the saved template.');
 if(phase==='R8'&&(!same(config.approvedSourceKeys,sourceKeys)||config.fallbackQueue!==p.escalation.fallbackQueue))fail('Case/communication source or fallback settings differ from the saved template.');
 if(phase==='R9'&&(!same([config.primarySource,config.fallbackSource,...config.sourceProvenances],sourceKeys)||config.fallbackQueue!==p.escalation.fallbackQueue))fail('DF source or fallback settings differ from the saved template.');
 if(phase==='R10'&&(!['INCLUSIVE','EXCLUSIVE'].includes(config.priceTaxBasis)||!['EACH','PACK'].includes(config.priceUnitBasis)))fail('Review the actual PO tax and unit basis (INCLUSIVE/EXCLUSIVE, EACH/PACK).');
 if(phase==='R10'&&config.disputeQueue!==p.escalation.fallbackQueue)fail('PO dispute queue differs from the saved template.');
 if(['R11','R12','R13'].includes(phase)&&config.fallbackQueue!==p.escalation.fallbackQueue)fail('Specialist fallback queue differs from the saved template.');
 if(phase==='R12'&&key==='GMS_ANALYSIS'&&!config.includeTargets)fail('GMS analysis must include targets.');
 if(phase==='R13'&&config.profileKey!==key)fail('Report variant cannot change.');
 return config;
}
function publicationArgs(key,record,actorId,requestId,config){
 const phase=profile(key).phase;
 return {actorId,requestId,expectedRevision:record.revision,versionId:record.id,...(phase==='R4'?{templateId:record.templateId}:publishFields[phase]?{[publishFields[phase]]:config}:{})};
}
function neededPermissions(key,config){
 const p=profile(key);
 const set=new Set(p.permissions);
 if(p.phase==='R12'){if(config?.includeAds)set.add('adsreport_view');if(config?.includeTargets)set.add('targets_view');}
 return [...set].sort();
}
function scheduleExtras(key,definition,sellerIds,brandConfigs){
 if(key==='OOS_REPLENISHMENT')return {onlyAffected:true};
 if(key==='MANAGEMENT_REQUEST')return {category:'GENERAL',objective:(definition.description||definition.policy.completion.criteria).slice(0,1500),successCriteria:definition.policy.completion.criteria,deliverableKind:'TEXT',deliverableLabel:'Work summary',minimumEvidence:definition.policy.evidence.minimumCount||0};
 if(reports.has(key))return {brandConfigs:sellerIds.map(sellerId=>({sellerId,walletAccountRef:key==='ADS_WALLET_REPORT'?brandConfigs[sellerId]?.walletAccountRef??null:null,walletThresholdMinor:key==='ADS_WALLET_REPORT'?brandConfigs[sellerId]?.walletThresholdMinor??null:null,destinationId:brandConfigs[sellerId]?.destinationId??null}))};
 return {};
}
function groupRoutes(rows){
 const groups=new Map(),blocked=[];
 for(const row of rows){
  if(row.routes.length!==1){
   const reasons=!row.routes.length&&Array.isArray(row.diagnostics?.reasons)?row.diagnostics.reasons:[];
   blocked.push({sellerId:row.sellerId,reason:row.routes.length?'Multiple eligible owner/supervisor pairs':reasons.length?reasons.map(r=>r.message).join(' '):'No eligible owner/supervisor pair',...(reasons.length?{diagnostics:reasons}:{})});continue;
  }
  const route=row.routes[0],g=groups.get(route.assigneeId)||{assigneeId:route.assigneeId,reviewerId:route.reviewerId,sellerIds:[],ambiguous:false};
  if(g.reviewerId!==route.reviewerId)g.ambiguous=true;
  g.sellerIds.push(row.sellerId);groups.set(route.assigneeId,g);
 }
 const ready=[];
 for(const group of groups.values()){
  const {ambiguous,...g}=group;g.sellerIds.sort();
  if(ambiguous||g.sellerIds.length>20)blocked.push({sellerIds:g.sellerIds,assigneeId:g.assigneeId,reason:ambiguous?'Conflicting supervisors for one employee':'Portfolio exceeds the existing 20-seller recurring task limit'});
  else ready.push(g);
 }
 return {groups:ready.sort((a,b)=>a.assigneeId.localeCompare(b.assigneeId)),blocked};
}
module.exports={defaults,validateOptions,preparedDefinition,processingFor,publicationArgs,neededPermissions,scheduleExtras,groupRoutes,profile,engine};
