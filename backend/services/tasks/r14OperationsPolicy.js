'use strict';
const {PROFILE_LIST}=require('./profileRegistry');
const {id}=require('./canonicalContracts');
const {grant}=require('./currentAccess');
const {invalid,forbidden}=require('./corePersistence');
// Registry is navigation and operational visibility, not an execution grant.
// Every actual action remains in the original specialist service.
const phase={
 R4:{flag:'TASKS_R4_MANAGEMENT_ENABLED',migration:'123_tasks_r4_management.js',table:'PemsR4ManagementRequests',guard:'TR_TasksControl_PemsR4ManagementRequests',source:'REVIEWED_MANUAL_DELIVERABLES',blocker:'Owner, deliverables, evidence and independent review policy'},
 R5:{flag:'TASKS_R5_BUY_BOX_ENABLED',migration:'125_tasks_r5_buy_box_recovery.js',table:'PemsR5VerificationJobs',guard:'TR_R5JobIdentity',source:'TRUSTED_PROVIDER_REQUIRED',blocker:'Approved intended-merchant proof adapter and live recovery acceptance'},
 R6:{flag:'TASKS_R6_OOS_ENABLED',migration:'127_tasks_r6_oos_verification.js',table:'PemsR6VerificationJobs',guard:'TR_TasksControl_PemsR6VerificationJobs',source:'TRUSTED_PROVIDER_REQUIRED',blocker:'Approved stock/sellability proof adapter, reconciliation and live acceptance'},
 R7:{flag:'TASKS_R7_ASP_ENABLED',migration:'129_tasks_r7_asp_reconciliation.js',table:'PemsR7AspItems',guard:'TR_R7ItemIntegrity',source:'MANUAL_SOURCE_EVIDENCE',blocker:'Approved price source, tax/unit semantics and independent price recheck'},
 R8:{flag:'TASKS_R8_CASES_COMMUNICATIONS_ENABLED',migration:'130_tasks_r8_cases_communications.js',table:'PemsR8TaskBindings',guard:'TR_R8TaskBindingIntegrity',source:'MANUAL_SOURCE_EVIDENCE',blocker:'Verified provider case and communication adapters, channel policy'},
 R9:{flag:'TASKS_R9_DF_ENABLED',migration:'131_tasks_r9_df_order_operations.js',table:'PemsR9TaskBindings',guard:'TR_R9OrderBinding',source:'MANUAL_SOURCE_EVIDENCE',blocker:'Actual order/label/manifest sources, carrier evidence and private printing'},
 R10:{flag:'TASKS_R10_PO_ENABLED',migration:'132_tasks_r10_po_lifecycle.js',table:'PemsR10Lines',guard:'TR_R10LineIdentity',source:'MANUAL_SOURCE_EVIDENCE',blocker:'Accounting Central, approved PO schema and external invoice verification'},
 R11:{flag:'TASKS_R11_LISTING_ENABLED',migration:'133_tasks_r11_listing_optimization.js',table:'PemsR11Batches',guard:'TR_R11Batch',source:'MANUAL_SOURCE_EVIDENCE',blocker:'Actual category flat-file schemas and external listing verification'},
 R12:{flag:'TASKS_R12_PERFORMANCE_ENABLED',migration:'134_tasks_r12_performance_monitoring.js',table:'PemsR12Snapshots',guard:'TR_R12Snapshot',source:'CANONICAL_FINANCIAL_READS',blocker:'Live financial reconciliation, source coverage and reviewed thresholds'},
 R13:{flag:'TASKS_R13_REPORTS_ENABLED',migration:'135_tasks_r13_daily_business_reports.js',table:'PemsR13Assignments',guard:'TR_R13Assignment',source:'CANONICAL_READS_MANUAL_DISTRIBUTION',blocker:'Actual native source schemas, wallet proof and recipient membership'}
};
const paths={
 MANAGEMENT_REQUEST:'management',BUY_BOX_RECOVERY:'buy-box',OOS_REPLENISHMENT:'oos-replenishment',ASP_RECONCILIATION:'asp',SUPPORT_CASES:'support-cases',SELLER_COMMUNICATION:'seller-communications',DF_ORDER_OPERATIONS:'df-orders',PO_LIFECYCLE:'purchase-orders',LISTING_MANUAL:'listing-optimization',LISTING_BULK:'listing-optimization',TOP_ASIN_MONITORING:'performance-monitoring',GMS_ANALYSIS:'performance-monitoring',ADS_WALLET_REPORT:'daily-business-reports',GMS_DAILY_REPORT:'daily-business-reports'
};
const required={TOP_ASIN_MONITORING:['gms_tracker_view','asinmanager_view'],GMS_ANALYSIS:['gms_tracker_view','asinmanager_view','targets_view'],ADS_WALLET_REPORT:['gms_tracker_view','asinmanager_view','adsreport_view'],GMS_DAILY_REPORT:['gms_tracker_view','asinmanager_view','targets_view']};
const profiles=Object.freeze(PROFILE_LIST.map(p=>Object.freeze({profileKey:p.profileKey,sourceTaskId:p.sourceTaskId,variantKey:p.variantKey,label:p.name.split('\n')[0],priority:p.sourcePriority,phase:p.deliveryPhase,renderer:p.profileKey==='BUY_BOX_RECOVERY'?'BUY_BOX_RECOVERY_V1':p.requiredRendererKey,path:'/tasks/'+paths[p.profileKey],...phase[p.deliveryPhase],permissions:required[p.profileKey]||[]})));
if(profiles.length!==14||profiles.some(x=>!x.flag||!paths[x.profileKey]))throw Error('R14 operational registry must cover all 14 canonical profiles.');
const modes=['employee','review','management'];
const buckets=['ALL','OPEN','REVIEW','APPROVED','OVERDUE','REWORK','CANCELLED'];
const queues=['ALL','HANDOFF','CASE','COMMUNICATION','ASP_HANDOFF','DF_EXCEPTION','PO_REQUEST','PERFORMANCE_FINDING','REPORT_ACTION','REPORT_DELIVERY','VERIFICATION'];
function viewMode(user,mode,security){
 if(!modes.includes(mode))throw invalid('Invalid operational view mode.');
 if(!grant(user,'tasks_view'))throw forbidden();
 if(mode==='review'&&!grant(user,'tasks_approve'))throw forbidden();
 if(mode==='management'&&!(grant(user,'tasks_manage')&&security.globalUser(user)))throw forbidden();
 return mode;
}
function admittedProfiles(user){return profiles.filter(p=>p.permissions.every(k=>grant(user,k)));}
function route(p,mode,id=null){
 if(!modes.includes(mode)||!profiles.some(x=>x.profileKey===p.profileKey))throw invalid('Unknown specialist route.');
 const exact=profiles.find(x=>x.profileKey===p.profileKey);
 const m=mode==='management'&&['R4','R5'].includes(exact.phase)?'manager':mode;
 return exact.path+'?mode='+m+(id?'&task='+encodeURIComponent(id):'');
}
function viewInput(x){
 const fields=['mode','profile','bucket','queue','search','sellerId','page','limit','actionPage','actionLimit','section'];
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!fields.includes(k)))throw invalid('Unexpected operational filter.');
 const mode=x.mode??'employee',profile=x.profile??'ALL',bucket=x.bucket??'ALL',queue=x.queue??'ALL',search=x.search??'';
 if(!modes.includes(mode)||profile!=='ALL'&&!profiles.some(p=>p.profileKey===profile)||!buckets.includes(bucket)||!queues.includes(queue)||typeof search!=='string'||search.length>120)throw invalid('Invalid operational filter.');
 if(x.section!==undefined&&!['all','workload','queue','verification'].includes(x.section))throw invalid('Invalid operational section.');
 const integer=(v,d,max)=>{if(v===undefined)return d;if(!Number.isSafeInteger(v)||v<1||v>max)throw invalid('Use bounded page and page size.');return v;};
 return {mode,profile,bucket,queue,search:search.trim(),...(x.section!==undefined&&{section:x.section}),...(x.sellerId===undefined?{}:{sellerId:id(x.sellerId)}),page:integer(x.page,1,100000),limit:integer(x.limit,25,100),actionPage:integer(x.actionPage,1,100000),actionLimit:integer(x.actionLimit,25,100)};
}
function health(p,record,runtime,env=process.env){
 const enabled=env[p.flag]==='true',schemaReady=record?.ready===1||record?.ready===true;
 return {profileKey:p.profileKey,sourceTaskId:p.sourceTaskId,variantKey:p.variantKey,label:p.label,phase:p.phase,priority:p.priority,enabled,schemaReady,
  state:!schemaReady?'SCHEMA_UNAVAILABLE':!enabled?'DISABLED':runtime.mode==='RETIRED'?'RETIRED':runtime.mode==='DRAINING'?'DRAINING':'CONFIGURED',
  source:p.source,releaseBlocker:p.blocker,liveCertified:false,admissionReady:enabled&&schemaReady&&runtime.mode==='OPEN',
  automation: p.phase==='R5'||p.phase==='R6'?'PROVIDER_CERTIFICATION_REQUIRED':'NO_NEW_AUTOMATION',path:p.path};
}
function csv(rows){
 const headers=['Task ID','Profile','Title','Priority','Status','Assignee ID','Reviewer ID','Due UTC','Seller count','Human approved','Overdue','Assignee name','Reviewer name','Seller name','Team name'];
 const cell=v=>{let s=String(v??'');if(/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 return [headers,...rows.map(r=>[r.id,r.profileKey,r.title,r.priority,r.status,r.assignedTo,r.reviewerId,r.dueAtUtc??'',r.sellerCount,r.status==='APPROVED'?'Yes':'No',r.overdue?'Yes':'No',r.assigneeName??'',r.reviewerName??'',r.sellerName??'',r.teamName??''])].map(r=>r.map(cell).join(',')).join('\r\n');
}
module.exports={profiles,modes,buckets,queues,viewMode,admittedProfiles,route,viewInput,health,csv};
