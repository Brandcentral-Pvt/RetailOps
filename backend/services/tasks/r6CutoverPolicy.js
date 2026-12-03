'use strict';

// R6.4 compares independent source facts with the original OOS incident.
// This module has no SQL, credentials, implicit clock or legacy write actions.
// Matching recorded evidence is NOT a live source certification or an order
// to close an incident. Those are separate, currently unimplemented gates.
const {createHash}=require('node:crypto');
const {policy:sourcePolicy,instant}=require('./r6OosPolicy');

const decisions=Object.freeze(['ACKNOWLEDGED','HOLD','REQUEST_REFRESH']);
const exactSource=Object.freeze({
  RETAILOPS:'RETAILOPS',
  BRANDCENTRAL:'BRAND_CENTRAL',
  BRAND_CENTRAL:'BRAND_CENTRAL',
  VENDORCENTRAL:'VENDOR_CENTRAL',
  VENDOR_CENTRAL:'VENDOR_CENTRAL'
});
const invalid=message=>Object.assign(new Error(message),{
  code:'TASKS_R6_RECONCILIATION_INVALID',status:400
});
const norm=v=>typeof v==='string'?v.trim().toUpperCase():'';
const safeTime=v=>{
  const n=v instanceof Date?v.valueOf():typeof v==='string'?Date.parse(v):NaN;
  return Number.isFinite(n)?n:NaN;
};
const hex=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const isId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,50}$/.test(v);

function decision(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||
     Object.keys(input).some(k=>!['itemId','snapshotHash','decision','reason'].includes(k)))
    throw invalid('Unsupported OOS reconciliation review fields.');
  if(!isId(input.itemId)||
    typeof input.snapshotHash!=='string'||!/^[a-f0-9]{64}$/.test(input.snapshotHash)||
    !decisions.includes(input.decision)||
    typeof input.reason!=='string'||input.reason.trim().length<12||
    input.reason.length>1200||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.reason))
    throw invalid('A pinned item, current evidence hash, reviewed disposition and meaningful reason are required.');
  return {itemId:input.itemId,snapshotHash:input.snapshotHash,
    decision:input.decision,reason:input.reason.trim()};
}

// Legacy raw observation semantics are intentionally conservative. Only
// explicit OOS values become a contradiction. Unknown remains unknown.
// Any newer, unclassified observation forces a hold, not a recovery.
function legacySignal(o){
  if(!o)return {category:'MISSING',source:null,timestamp:null};
  const source=exactSource[norm(o.Source)]||null;
  const timestamp=safeTime(o.SourceTimestamp);
  const quantity=o.RawQuantity===null||o.RawQuantity===undefined?
    null:Number(o.RawQuantity);
  const status=norm(o.RawStatus),available=norm(o.RawAvailability);
  const oos=quantity===0||
    ['OOS','OUTOFSTOCK','OUT_OF_STOCK','UNAVAILABLE','OOS_ZERO'].includes(status)||
    ['OUT OF STOCK','CURRENTLY UNAVAILABLE.','CURRENTLY UNAVAILABLE',
      'UNAVAILABLE','TEMPORARILY OUT OF STOCK.'].includes(available);
  return {
    category:!source?'UNKNOWN_SOURCE':!Number.isFinite(timestamp)?'UNDATED':
      oos?'OUT_OF_STOCK':
      quantity!==null&&Number.isFinite(quantity)&&quantity>0?'QUANTITY_ONLY':
      available==='IN STOCK'||available==='AVAILABLE'?'SELLABILITY_ONLY':'UNKNOWN',
    source,timestamp:Number.isFinite(timestamp)?new Date(timestamp).toISOString():null
  };
}
function assess({item,legacy,observation,config,policyHash,atUtc}){
  if(!item||typeof item!=='object'||!policyHash||
    typeof policyHash!=='string'||!/^[a-f0-9]{64}$/.test(policyHash))
    throw invalid('Exact pinned item and policy hash are required.');
  const approved=sourcePolicy(config);
  const now=instant(atUtc);
  if(!Number.isFinite(now))throw invalid('An explicit UTC evaluation instant is required.');
  const proofAt=safeTime(item.proofObservedAtUtc);
  const proofReceiptAt=safeTime(item.proofReceivedAtUtc);
  const proofStartAt=safeTime(item.proofRequestStartedAtUtc);
  const legacyAt=safeTime(legacy?.UpdatedAt);
  const reading=legacySignal(observation);
  const exact=item.proofSellerId===item.sellerId&&
    item.proofMarketplace===item.marketplace&&
    item.proofCatalogId===item.catalogId&&
    item.proofAsin===item.asin&&
    item.proofPolicyHash===policyHash&&
    approved.marketplace===item.marketplace;
  const sameIncident=legacy?.Id===item.incidentId&&
    legacy?.SellerId===item.sellerId&&
    legacy?.Channel===item.marketplace&&
    legacy?.AsinCode===item.asin&&
    legacy?.EpisodeKey==='ongoing';
  const blockers=[];
  if(item.outcome!=='VERIFIED'||item.verificationState!=='RECOVERED'||!item.proofId)
    blockers.push('NO_SEALED_R6_RECOVERY');
  if(!item.submissionId||item.proofJobSubmissionId!==item.submissionId||
    !['SUBMITTED','APPROVED'].includes(item.taskStatus))
    blockers.push('SUPERSEDED_SUBMISSION_OR_TASK_STATE');
  if(!exact)blockers.push('PROOF_SCOPE_OR_POLICY_MISMATCH');
  if(!sameIncident)blockers.push('LEGACY_INCIDENT_IDENTITY_MISMATCH');
  else if(legacy.Status!=='OPEN')blockers.push('LEGACY_INCIDENT_NOT_OPEN');
  if(item.catalogStatus!=='Active'||item.sellerActive!==true||
     item.sellerMarketplace!==item.marketplace||item.catalogSellerId!==item.sellerId||
     item.catalogAsin!==item.asin)
    blockers.push('CURRENT_CATALOG_SCOPE_UNAVAILABLE');
  if(!Number.isFinite(proofAt)||!Number.isFinite(proofReceiptAt)||
    !Number.isFinite(proofStartAt)||proofStartAt>proofAt||proofAt>proofReceiptAt||
    proofReceiptAt>now||proofStartAt<=safeTime(item.submittedAtUtc))
    blockers.push('PROVIDER_REQUEST_LINEAGE_INVALID');
  if(!approved.sourcePriority.includes(item.proofSource))
    blockers.push('SOURCE_NOT_IN_REVIEWED_POLICY');
  if(Number.isFinite(proofAt)&&approved.maxAgeMinutesBySource[item.proofSource]!==undefined&&
    now-proofAt>approved.maxAgeMinutesBySource[item.proofSource]*60000)
    blockers.push('VERIFIED_PROOF_EXPIRED');
  if(legacy?.Id&&Number.isFinite(proofAt)&&Number.isFinite(legacyAt)&&legacyAt>now+60000)
    blockers.push('LEGACY_MODIFIED_IN_FUTURE');
  if(!observation)blockers.push('LEGACY_SOURCE_HISTORY_MISSING');
  if(observation&&reading.category==='UNKNOWN_SOURCE')
    blockers.push('UNMAPPED_LEGACY_SOURCE');
  if(observation&&reading.category==='UNDATED')
    blockers.push('UNTRACKED_LEGACY_OBSERVATION_TIME');
  const signalAt=safeTime(reading.timestamp);
  if(Number.isFinite(signalAt)&&Number.isFinite(proofAt)&&signalAt>proofAt){
    blockers.push(reading.category==='OUT_OF_STOCK'?
      'NEWER_LEGACY_OUT_OF_STOCK':'NEWER_LEGACY_SIGNAL_REQUIRES_REVIEW');
  }
  // Even clean, matching, fresh evidence does NOT demonstrate that a live
  // certified adapter was integrated, deployed and independently approved.
  const evidenceMatched=blockers.length===0;
  return {
    status:evidenceMatched?'EVIDENCE_MATCHED':'HOLD',
    evidenceMatched,allowLegacyClosure:false,
    blockers:!evidenceMatched?blockers:['LIVE_PROVIDER_CERTIFICATION_REQUIRED'],
    legacySignal:reading,
    summary:{
      itemId:item.itemId,incidentId:item.incidentId,sellerId:item.sellerId,
      marketplace:item.marketplace,asin:item.asin,proofId:item.proofId||null,
      proofSource:item.proofSource||null,outcome:item.outcome||'OPEN',
      legacyStatus:legacy?.Status||'MISSING'
    },
    snapshotHash:hex({
      itemId:item.itemId,incidentId:item.incidentId,
      outcome:item.outcome||null,verificationState:item.verificationState||null,
      proofId:item.proofId||null,proofSource:item.proofSource||null,
      proofObservedAtUtc:Number.isFinite(proofAt)?new Date(proofAt).toISOString():null,
      proofReceivedAtUtc:Number.isFinite(proofReceiptAt)?new Date(proofReceiptAt).toISOString():null,
      proofRequestStartedAtUtc:Number.isFinite(proofStartAt)?new Date(proofStartAt).toISOString():null,
      proofAdapterKey:item.proofAdapterKey||null,
      proofScope:[item.proofSellerId,item.proofMarketplace,item.proofCatalogId,
        item.proofAsin,item.proofPolicyHash],
      submission:item.submissionId||null,proofJobSubmission:item.proofJobSubmissionId||null,
      taskStatus:item.taskStatus||null,submittedAtUtc:item.submittedAtUtc||null,
      catalog:[item.catalogStatus,item.catalogSellerId,item.catalogAsin,
        item.sellerActive,item.sellerMarketplace],
      incident:[legacy?.Id||null,legacy?.SellerId||null,legacy?.Channel||null,
        legacy?.AsinCode||null,legacy?.Status||null,legacy?.EpisodeKey||null,
        Number.isFinite(legacyAt)?new Date(legacyAt).toISOString():null],
      observation:observation?[
        observation.Id,observation.Source,observation.SourceTimestamp?
          new Date(observation.SourceTimestamp).toISOString():null,
        observation.RawQuantity===undefined?null:observation.RawQuantity,
        observation.RawAvailability||null,observation.RawStatus||null]:null,
      policyHash
    })
  };
}
module.exports={decisions,decision,exactSource,legacySignal,assess,hex};
