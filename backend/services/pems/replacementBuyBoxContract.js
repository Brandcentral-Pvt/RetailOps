'use strict';
// BBX-001: exact merchant identifiers, no name heuristic or generic scrape timestamp.
const { CONTEXT, ident, merchant, normalizeRawOffer, captureEnabled, captureCreatorObservation } = require('../catalog/buyBoxObservation');
const REASONS=Object.freeze(['UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER']);
const DISPOSITIONS=Object.freeze(['INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER']);
const error=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
const invalid=message=>error('TASK_BBX_INVALID',message);
const keys=(v,allowed)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))throw invalid('Unsupported Buy Box properties.');};
function policy(p){
  keys(p,['merchantMappings','maxObservationAgeMinutes','context']);
  if(p.context!==CONTEXT)throw invalid('Unsupported offer context.');
  if(!Number.isSafeInteger(p.maxObservationAgeMinutes)||p.maxObservationAgeMinutes<5||p.maxObservationAgeMinutes>1440)throw invalid('Observation age must be 5 to 1440 minutes.');
  if(!Array.isArray(p.merchantMappings)||!p.merchantMappings.length||p.merchantMappings.length>1000)throw invalid('Configure at least one seller merchant mapping.');
  const seen=new Set();
  for(const m of p.merchantMappings){
    keys(m,['sellerId','merchantIds']);
    if(!ident(m.sellerId)||seen.has(m.sellerId))throw invalid('Merchant mappings require unique internal seller IDs.');
    seen.add(m.sellerId);
    if(!Array.isArray(m.merchantIds)||!m.merchantIds.length||m.merchantIds.length>20||m.merchantIds.some(x=>!merchant(x))||new Set(m.merchantIds).size!==m.merchantIds.length)throw invalid('Supply 1 to 20 unique exact uppercase merchant IDs per seller.');
  }
  return p;
}
function assertMappings(p,sellers){
  policy(p);
  const mapped=new Set(p.merchantMappings.map(m=>m.sellerId));
  if(sellers.some(s=>!mapped.has(s.Id)))throw error('TASK_BBX_MAPPING_REQUIRED','Every eligible assigned seller requires an explicit merchant mapping.',409);
}
function outcome(observation,mapping,asOf,maxAgeMinutes){
  if(!mapping?.length||!observation||observation.context!==CONTEXT||!observation.observedAt)return 'UNKNOWN';
  const at=new Date(observation.observedAt).valueOf(),now=new Date(asOf).valueOf();
  if(!Number.isFinite(at)||!Number.isFinite(now)||at>now||at<now-maxAgeMinutes*60000)return 'UNKNOWN';
  if(observation.kind==='NO_FEATURED_OFFER')return 'NO_FEATURED_OFFER';
  if(observation.kind!=='MARKED_WINNER'||!merchant(observation.winnerMerchantId))return 'UNKNOWN';
  return mapping.includes(observation.winnerMerchantId)?'WON':'LOST';
}
function action(raw){
  keys(raw,['itemId','observationId','reason','disposition','note','evidenceId']);
  if(!ident(raw.itemId)||(raw.observationId!==null&&!ident(raw.observationId))||!REASONS.includes(raw.reason)||!DISPOSITIONS.includes(raw.disposition)||typeof raw.note!=='string'||raw.note.trim().length<5||raw.note.length>2000||(raw.evidenceId!=null&&!ident(raw.evidenceId)))throw invalid('Select a valid item, suspected reason, action disposition and meaningful note.');
  return {...raw,note:raw.note.trim(),evidenceId:raw.evidenceId||null};
}
module.exports={CONTEXT,REASONS,DISPOSITIONS,policy,assertMappings,normalizeRawOffer,outcome,action,captureEnabled,captureCreatorObservation};
