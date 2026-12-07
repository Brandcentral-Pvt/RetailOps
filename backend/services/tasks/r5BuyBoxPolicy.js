'use strict';

const { createHash } = require('node:crypto');
const { CONTEXT, merchant } = require('../catalog/buyBoxObservation');
const { invalid } = require('./corePersistence');
const CAUSES=Object.freeze(['UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER']);
const DISPOSITIONS=Object.freeze(['INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER']);
const EVIDENCE_LEVELS=Object.freeze(['SUSPECTED','OBSERVED_CONDITION','EXTERNALLY_CONFIRMED']);
const STATES=Object.freeze(['WON','LOST','NO_FEATURED_OFFER','UNKNOWN','EXCLUDED']);
function strict(v,allowed,label){
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))
    throw invalid('Invalid '+label+'.');
  return v;
}
function integer(value,label,low,high){
  if(!Number.isSafeInteger(value)||value<low||value>high)throw invalid('Invalid '+label+'.');
  return value;
}
function hash(value){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
function policy(input){
  strict(input,['context','maxObservationAgeMinutes','verificationDelayMinutes','retryIntervalMinutes',
    'deadlineMinutes','maxAttempts','requiredSuccesses','merchantMappings','fallbackQueue','catalogMonitoring'],'Buy Box policy');
  const catalogMonitoring=input.catalogMonitoring===true;
  if(input.catalogMonitoring!==undefined&&!catalogMonitoring)throw invalid('Invalid catalog monitoring mode.');
  if(input.context!==CONTEXT)throw invalid('Only a separately verified Amazon India Featured Offer context is supported.');
  const maxObservationAgeMinutes=integer(input.maxObservationAgeMinutes,'maximum observation age',5,1440);
  const verificationDelayMinutes=integer(input.verificationDelayMinutes,'verification delay',5,1440);
  const retryIntervalMinutes=integer(input.retryIntervalMinutes,'retry interval',5,10080);
  const deadlineMinutes=integer(input.deadlineMinutes,'verification deadline',15,43200);
  const maxAttempts=integer(input.maxAttempts,'verification attempts',1,50);
  const requiredSuccesses=integer(input.requiredSuccesses,'consecutive qualified observations',1,5);
  if(maxAttempts<requiredSuccesses)
    throw invalid('Verification attempts must allow the required consecutive qualified observations.');
  if(deadlineMinutes<=verificationDelayMinutes || (requiredSuccesses>1&&
    deadlineMinutes<verificationDelayMinutes+(requiredSuccesses-1)*retryIntervalMinutes))
    throw invalid('Verification deadline must allow the configured delay and successful observations.');
  if(!Array.isArray(input.merchantMappings)||(!catalogMonitoring&&!input.merchantMappings.length)||input.merchantMappings.length>250||(catalogMonitoring&&input.merchantMappings.length))
    throw invalid('Map each authorized seller to exact merchant identifiers.');
  const seen=new Set(),mappings=[];
  for(const raw of input.merchantMappings){
    strict(raw,['sellerId','merchantIds'],'seller merchant mapping');
    if(typeof raw.sellerId!=='string'||!/^[A-Za-z0-9_-]{1,50}$/.test(raw.sellerId)||seen.has(raw.sellerId))
      throw invalid('Merchant mapping requires a unique internal seller ID.');
    seen.add(raw.sellerId);
    if(!Array.isArray(raw.merchantIds)||!raw.merchantIds.length||raw.merchantIds.length>20
       ||raw.merchantIds.some(id=>!merchant(id))||new Set(raw.merchantIds).size!==raw.merchantIds.length)
      throw invalid('Every seller must have exact unique uppercase merchant IDs.');
    mappings.push({sellerId:raw.sellerId,merchantIds:[...raw.merchantIds].sort()});
  }
  if(typeof input.fallbackQueue!=='string'||!/^[A-Z][A-Z0-9_]{2,49}$/.test(input.fallbackQueue))
    throw invalid('Configure a named escalation fallback queue.');
  return Object.freeze({context:CONTEXT,maxObservationAgeMinutes,verificationDelayMinutes,retryIntervalMinutes,
    deadlineMinutes,maxAttempts,requiredSuccesses,merchantMappings:mappings.sort((a,b)=>a.sellerId.localeCompare(b.sellerId)),
    fallbackQueue:input.fallbackQueue,...(catalogMonitoring?{catalogMonitoring:true}:{})});
}
// System-managed operating policy for new catalog-monitoring templates. The
// approved draft supplies source age; the retry budget is an engineering
// default, not a workbook SLA or a claim that a live provider exists.
function managedPolicy(definition){
  const p=definition?.policy;
  return policy({context:CONTEXT,maxObservationAgeMinutes:p?.sources?.maxAgeMinutes,
    verificationDelayMinutes:15,retryIntervalMinutes:30,deadlineMinutes:240,
    maxAttempts:8,requiredSuccesses:2,merchantMappings:[],
    fallbackQueue:p?.escalation?.fallbackQueue||'OPERATIONS_ESCALATION',catalogMonitoring:true});
}
function action(input){
  strict(input,['itemId','reason','evidenceLevel','disposition','note','caseReference'],'Buy Box action');
  if(typeof input.itemId!=='string'||!/^[A-Za-z0-9_-]{1,50}$/.test(input.itemId)||
    !CAUSES.includes(input.reason)||!EVIDENCE_LEVELS.includes(input.evidenceLevel)||
    !DISPOSITIONS.includes(input.disposition)||
    typeof input.note!=='string'||input.note.trim().length<5||input.note.length>2000)
    throw invalid('Record a typed cause, evidence level, meaningful note and next action.');
  if(input.caseReference!==undefined&&input.caseReference!==null&&
    (typeof input.caseReference!=='string'||input.caseReference.length>180||
      /[\u0000-\u001f]/.test(input.caseReference)))
    throw invalid('Invalid linked support-case reference.');
  // A manually entered case ID is not evidence that an external platform
  // confirmed causality. R8 must supply an approved source-bound case receipt.
  if(input.evidenceLevel==='EXTERNALLY_CONFIRMED')
    throw invalid('Externally confirmed causes require a verified case-source receipt. Until the approved adapter exists, record suspected or directly observed conditions.');
  return {itemId:input.itemId,reason:input.reason,evidenceLevel:input.evidenceLevel,
    disposition:input.disposition,note:input.note.trim(),caseReference:input.caseReference||null};
}
function timestamp(v){
  if(typeof v!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))return NaN;
  const d=new Date(v);
  return Number.isFinite(d.getTime())&&d.toISOString()===v?d.getTime():NaN;
}
function assess({proof,mapping,asOfUtc,submittedAtUtc,policy:p,expected}){
  // Proof is produced exclusively by an explicit internal approved adapter.
  // A captured crawler receipt without providerObservedAt or merchant identity
  // MUST NOT be promoted to a verified recovered status.
  const result=(decision,reason)=>({decision,reason,verified:decision==='WON'});
  const direct=proof?.trust==='DIRECT_PAGE_OBSERVATION'&&proof.adapterKey==='R5_AMAZON_IN_PAGE'&&p.catalogMonitoring===true;
  if(!proof||(!direct&&proof.trust!=='PROVIDER_ATTESTED')||!proof.adapterKey||!proof.providerRequestId)
    return result('UNKNOWN','NO_TRUSTED_PROVIDER_PROOF');
  if(!expected||proof.context!==CONTEXT||proof.marketplace!==expected.marketplace
    ||proof.sellerId!==expected.sellerId||proof.catalogId!==expected.catalogId
    ||proof.asinCode!==expected.asinCode)
    return result('UNKNOWN','IDENTITY_OR_CONTEXT_MISMATCH');
  const observed=timestamp(proof.observedAtUtc),started=timestamp(proof.requestStartedAtUtc),
    received=timestamp(proof.receivedAtUtc),now=timestamp(asOfUtc),submitted=timestamp(submittedAtUtc);
  if([observed,started,received,now,submitted].some(x=>!Number.isFinite(x))||observed<started
    ||started<submitted||observed>received||received>now+1000||observed>now
    ||now-observed>p.maxObservationAgeMinutes*60000)
    return result('UNKNOWN','STALE_OR_UNVERIFIED_OBSERVATION_TIME');
  if(!direct&&proof.kind==='NO_FEATURED_OFFER'&&proof.winnerMerchantId==null)
    return result('NO_FEATURED_OFFER','FRESH_EXPLICIT_NO_FEATURED_OFFER');
  if(proof.kind!=='MARKED_WINNER'||!merchant(proof.winnerMerchantId))
    return result('UNKNOWN','MISSING_EXPLICIT_WINNER_OR_MERCHANT');
  if(!Array.isArray(mapping)||!mapping.length||mapping.some(id=>!merchant(id)))
    return result('UNKNOWN','PINNED_MERCHANT_MAPPING_MISSING');
  return mapping.includes(proof.winnerMerchantId)
    ?result('WON','PINNED_MERCHANT_EXACT_MATCH')
    :result('LOST','DIFFERENT_VALIDATED_MERCHANT');
}
module.exports={CONTEXT,CAUSES,DISPOSITIONS,EVIDENCE_LEVELS,STATES,policy,managedPolicy,action,assess,hash,timestamp};
