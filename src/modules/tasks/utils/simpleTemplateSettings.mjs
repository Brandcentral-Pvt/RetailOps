// Suggestions are editable draft values, not source facts, credentials, grants
// or a release certificate. Applying them requires an explicit manager action.
const presets=Object.freeze({
 MANAGEMENT_REQUEST:{sources:['MANUAL'],mode:'MANUAL',queue:'OPERATIONS_ESCALATION',completion:'DELIVERABLES',criteria:'Record the assigned work, exceptions and next actions for independent supervisor review.'},
 BUY_BOX_RECOVERY:{sources:['RETAILOPS'],mode:'INTEGRATED',queue:'OPERATIONS_ESCALATION',completion:'VERIFIED_RECOVERY',age:60,criteria:'Investigate reported Buy Box issues, record corrective actions, and submit for system checks. Only reliable fresh ownership evidence confirms recovery; unresolved items remain for supervisor follow-up.'},
 OOS_REPLENISHMENT:{sources:['RETAILOPS','BRAND_CENTRAL'],mode:'MANUAL',queue:'OPERATIONS_ESCALATION',criteria:'Record stock or availability problems, replenishment actions and outstanding follow-ups; do not claim stock recovery without supporting evidence.'},
 ASP_RECONCILIATION:{sources:['ACCOUNTING_CENTRAL','BRAND_CENTRAL','RETAILOPS'],mode:'IMPORTED',queue:'PRICING_ESCALATION',criteria:'Compare approved and observed prices on the same basis; record each discrepancy, action and unresolved exception.'},
 SUPPORT_CASES:{sources:['MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT'],mode:'MANUAL',queue:'OPERATIONS_ESCALATION',criteria:'Record case references, replies, next actions and verified closure or owned follow-up.'},
 SELLER_COMMUNICATION:{sources:['MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT'],mode:'MANUAL',queue:'OPERATIONS_ESCALATION',criteria:'Record communication, seller commitments, next steps and unresolved follow-ups.'},
 DF_ORDER_OPERATIONS:{sources:['BRAND_CENTRAL','VENDOR_CENTRAL','MANUAL_PORTAL','EXTERNAL_FILE','WAREHOUSE_ATTESTATION','CARRIER_RECEIPT'],mode:'MANUAL',queue:'DF_OPERATIONS_ESCALATION',criteria:'Record order preparation, dispatch evidence and all remaining shipment exceptions.'},
 PO_LIFECYCLE:{sources:['ACCOUNTING_CENTRAL','MANUAL_PORTAL','EXTERNAL_FILE'],mode:'MANUAL',queue:'PO_ESCALATION',criteria:'Record PO acceptance, pricing, quantities, invoices and unresolved issues with an accountable follow-up.'},
 LISTING_MANUAL:{sources:['MANUAL_PORTAL','EXTERNAL_FILE'],mode:'MANUAL',queue:'CATALOG_REVIEW',criteria:'Record requested listing changes, evidence of their actual status and unresolved exceptions.'},
 LISTING_BULK:{sources:['MANUAL_PORTAL','EXTERNAL_FILE'],mode:'IMPORTED',queue:'CATALOG_REVIEW',criteria:'Review each uploaded listing row, record actual outcomes and retain failed rows for correction.'},
 TOP_ASIN_MONITORING:{sources:['RETAILOPS_CANONICAL','MANUAL_PORTAL'],mode:'MANUAL',queue:'PERFORMANCE_REVIEW',criteria:'Review priority ASIN performance, identify business issues and record accountable actions.'},
 GMS_ANALYSIS:{sources:['RETAILOPS_CANONICAL','MANUAL_PORTAL'],mode:'MANUAL',queue:'PERFORMANCE_REVIEW',criteria:'Compare observed sales, targets and relevant periods; explain gaps and record actions.'},
 ADS_WALLET_REPORT:{sources:['RETAILOPS_CANONICAL','MANUAL_PORTAL'],mode:'MANUAL',queue:'REPORT_REVIEW',criteria:'Prepare the Ads and wallet report with source coverage, spending, performance and owned exceptions.'},
 GMS_DAILY_REPORT:{sources:['RETAILOPS_CANONICAL','MANUAL_PORTAL'],mode:'MANUAL',queue:'REPORT_REVIEW',criteria:'Prepare the daily GMS report using observed data, appropriate comparisons and documented exceptions.'}
});
const sourceNames=Object.freeze({
 MANUAL:'Recorded work',RETAILOPS:'RetailOps catalog',RETAILOPS_CANONICAL:'RetailOps reports',BRAND_CENTRAL:'Brand Central',
 VENDOR_CENTRAL:'Vendor Central',ACCOUNTING_CENTRAL:'Accounting Central',MANUAL_PORTAL:'Marketplace portal',
 EXTERNAL_FILE:'Uploaded report',EXTERNAL_RECEIPT:'External confirmation',MANUAL_CONTACT:'Seller communication',
 WAREHOUSE_ATTESTATION:'Warehouse confirmation',CARRIER_RECEIPT:'Carrier receipt'
});
export const sourceLabel=value=>Object.hasOwn(sourceNames,value)?sourceNames[value]:String(value).replaceAll('_',' ');
export function suggestedSources(profileKey,marketplace){
 const preset=Object.hasOwn(presets,profileKey)?presets[profileKey]:null;
 if(!preset)return [];
 if(profileKey==='OOS_REPLENISHMENT')return marketplace==='amazon.in'?[...preset.sources,'VENDOR_CENTRAL']:marketplace==='ajio'?[...preset.sources]:[];
 return [...preset.sources];
}
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,50}$/.test(x);
const validMinutes=x=>Number.isInteger(x)&&x>=1&&x<=525600;
// Keep non-null saved settings. Never change an already selected person, review
// route, cadence, source, evidence requirement, or completion rule silently.
const fill=(old,defaults)=>{
 const out={...(old||{})};
 for(const [key,value] of Object.entries(defaults))if(out[key]===null||out[key]===undefined||out[key]==='')out[key]=value;
 return out;
};
export function applyStandardSettings(definition,{ownerId,calendar,workingMinutes,marketplace,scope='SELLER',sharedFileMinimum}={}){
 const preset=Object.hasOwn(presets,definition?.profileKey)?presets[definition.profileKey]:null;
 if(!preset||!validId(ownerId))throw Error('A supported workflow and signed-in manager are required.');
 if(!['SELLER','TEAM'].includes(scope)||scope==='TEAM'&&definition.profileKey!=='MANAGEMENT_REQUEST')throw Error('Choose an applicable task scope.');
 if(calendar!==undefined&&(!validId(calendar?.id)||typeof calendar.timeZone!=='string'||!calendar.timeZone))throw Error('Choose an approved working calendar.');
 if(workingMinutes!==undefined&&!validMinutes(workingMinutes))throw Error('Enter a valid time to finish in minutes.');
 if(sharedFileMinimum!==undefined&&(!Number.isInteger(sharedFileMinimum)||sharedFileMinimum<0||sharedFileMinimum>20))throw Error('Choose between zero and 20 attachments.');
 const p=definition.policy||{}, buyBox=definition.profileKey==='BUY_BOX_RECOVERY';
 const explicit=p.assignment?.strategy==='EXPLICIT'||Boolean(p.assignment?.assigneeIds?.length)||Boolean(p.review?.reviewerId);
 const assignment=fill(p.assignment,{ownerId,strategy:explicit?'EXPLICIT':scope==='TEAM'?'MANAGER_ASSIGNMENT':'SELLER_OWNER'});
 const review=fill(p.review,{mode:buyBox?'SYSTEM_FIRST':'HUMAN'});
 if(!explicit&&['SELLER_OWNER','MANAGER_ASSIGNMENT'].includes(assignment.strategy)&&review.mode!=='NONE'&&!review.reviewerId){
  review.routing='SUPERVISOR';
  assignment.assigneeIds=null;
 }
 const schedule=fill(p.schedule,{frequency:'MANUAL',...(calendar?{calendarId:calendar.id,timeZone:calendar.timeZone}:{})});
 if(calendar){schedule.calendarId=calendar.id;schedule.timeZone=calendar.timeZone;}
 const deadlines={...(p.deadlines||{})};
 if(workingMinutes!==undefined)deadlines.workingMinutes=workingMinutes;
 const minutes=deadlines.workingMinutes;
 const defaults=suggestedSources(definition.profileKey,marketplace);
 const sources=fill(p.sources,{mode:preset.mode,minimumCoveragePct:0,...(defaults.length?{allowedSourceKeys:defaults}:{}),...(buyBox?{maxAgeMinutes:preset.age}:{})});
 if(!sources.allowedSourceKeys?.length&&defaults.length)sources.allowedSourceKeys=defaults;
 const evidence=fill(p.evidence,{requiredKinds:['FILE'],minimumCount:0});
 if(sharedFileMinimum!==undefined)evidence.sharedFileMinimum=sharedFileMinimum;
 const required=definition.activities.filter(a=>a.required).map(a=>a.key);
 const completion=fill(p.completion,{mode:preset.completion||'MONITORING_DISPOSITION',criteria:preset.criteria,...(required.length?{requiredOutputKeys:required}:{})});
 if(!completion.requiredOutputKeys?.length&&required.length)completion.requiredOutputKeys=required;
 const escalation=fill(p.escalation,{ownerId:assignment.ownerId||ownerId,fallbackQueue:preset.queue,...(validMinutes(minutes)?{afterMinutes:minutes}:{})});
 return {...definition,policy:{assignment,schedule,deadlines,sources,evidence,completion,review,escalation}};
}
export function groupTemplateGaps(gaps=[]){
 const groups=new Map();
 for(const gap of gaps){
  const root=String(gap).replace(/^policy\./,'').split('.')[0];
  const label=['assignment','review','escalation'].includes(root)?'People and review':
   ['schedule','deadlines'].includes(root)?'Working calendar and time limit':
   root==='sources'?'Data sources':['evidence','completion'].includes(root)?'Activities and proof':'Other settings';
  if(!groups.has(label))groups.set(label,[]);groups.get(label).push(gap);
 }
 return [...groups].map(([label,fields])=>({label,fields}));
}
