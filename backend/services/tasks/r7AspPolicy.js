'use strict';

// DLY-003 exact INR/paise comparison. No implicit source, currency, tax,
// unit, effective date, live-price authority or marketplace price writes.
const {createHash}=require('node:crypto');
const invalid=m=>Object.assign(new Error(m),{code:'TASKS_R7_INVALID',status:400});
const plain=x=>x&&typeof x==='object'&&!Array.isArray(x)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(x));
const strict=(value,allowed,what)=>{
  if(!plain(value)||Object.keys(value).some(k=>!allowed.includes(k)))
    throw invalid('Invalid '+what+' fields.');
};
const text=(v,what,max=200,min=1)=>{
  if(typeof v!=='string'||v.trim().length<min||v.length>max||
    /[\u0000-\u001f]/.test(v))throw invalid('Invalid '+what+'.');
  return v.trim();
};
const id=(v,what='identity')=>{
  const s=text(v,what,50);
  if(!/^[A-Za-z0-9_-]+$/.test(s))throw invalid('Invalid '+what+'.');
  return s;
};
const hex=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const instant=v=>{
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v))
    throw invalid('Require an explicit UTC instant with Z suffix.');
  const n=Date.parse(v);
  if(!Number.isFinite(n)||new Date(n).toISOString().slice(0,19)!==v.slice(0,19))
    throw invalid('Invalid UTC instant.');
  return new Date(n).toISOString();
};
const money=value=>{
  if(typeof value!=='string'||!/^(?:0|[1-9]\d{0,9})\.\d{2}$/.test(value))
    throw invalid('INR amount must use exactly two decimal places.');
  const [whole,frac]=value.split('.');
  const paise=Number(whole)*100+Number(frac);
  if(!Number.isSafeInteger(paise)||paise<0||paise>999999999999)
    throw invalid('INR value is outside supported range.');
  return paise;
};
const display=paise=>{
  if(!Number.isSafeInteger(paise)||Math.abs(paise)>999999999999)
    throw invalid('Invalid INR paise.');
  const sign=paise<0?'-':'';
  const abs=Math.abs(paise);
  return sign+Math.floor(abs/100)+'.'+String(abs%100).padStart(2,'0');
};
const TAX=['INCLUSIVE','EXCLUSIVE'];
const UNIT=['EACH','PACK'];
const SOURCES=['BRAND_CENTRAL','RETAILOPS','VENDOR_CENTRAL'];
function policy(input){
  strict(input,['currency','taxBasis','unitBasis','tolerancePaise',
    'baselineSource','observationSources','maxObservationAgeMinutes',
    'recheckCriterion','handoffMode','fallbackQueue'],'policy');
  if(input.currency!=='INR'||!TAX.includes(input.taxBasis)||
    !UNIT.includes(input.unitBasis)||input.tolerancePaise!==500||
    input.baselineSource!=='ACCOUNTING_CENTRAL'||
    input.recheckCriterion!=='WITHIN_APPROVED_TOLERANCE'||
    input.handoffMode!=='DOCUMENTED_EXTERNAL'||
    !Number.isInteger(input.maxObservationAgeMinutes)||
    input.maxObservationAgeMinutes<5||input.maxObservationAgeMinutes>43200||
    !Array.isArray(input.observationSources)||!input.observationSources.length||
    input.observationSources.length>3||
    input.observationSources.some(s=>!SOURCES.includes(s))||
    new Set(input.observationSources).size!==input.observationSources.length)
    throw invalid('Reviewed INR ASP, 500-paise tolerance, explicit basis, source and handoff are required.');
  return {currency:'INR',taxBasis:input.taxBasis,unitBasis:input.unitBasis,
    tolerancePaise:500,baselineSource:'ACCOUNTING_CENTRAL',
    observationSources:[...input.observationSources].sort(),
    maxObservationAgeMinutes:input.maxObservationAgeMinutes,
    recheckCriterion:'WITHIN_APPROVED_TOLERANCE',handoffMode:'DOCUMENTED_EXTERNAL',
    fallbackQueue:id(input.fallbackQueue,'fallback queue')};
}
function baseline(input){
  strict(input,['sellerId','marketplace','catalogId','asin','price','currency',
    'taxBasis','unitBasis','effectiveAtUtc','approvedVersion','accountingReceipt','documentHash'],'approved baseline');
  const data={
    sellerId:id(input.sellerId),marketplace:text(input.marketplace,'marketplace',50),
    catalogId:id(input.catalogId),asin:text(input.asin,'ASIN',10),
    pricePaise:money(input.price),
    currency:input.currency,taxBasis:input.taxBasis,unitBasis:input.unitBasis,
    effectiveAtUtc:instant(input.effectiveAtUtc),
    approvedVersion:text(input.approvedVersion,'approved price-list version',100),
    accountingReceipt:text(input.accountingReceipt,'Accounting Central receipt',200),
    documentHash:text(input.documentHash,'source document SHA256',64)
  };
  if(!/^[A-Z0-9]{10}$/.test(data.asin)||
    data.currency!=='INR'||!TAX.includes(data.taxBasis)||!UNIT.includes(data.unitBasis)||
    !/^[a-f0-9]{64}$/.test(data.documentHash))
    throw invalid('Baseline must have an exact ASIN, INR, tax/unit basis and document hash.');
  return data;
}
function observed(input){
  strict(input,['itemId','price','currency','taxBasis','unitBasis','source',
    'observedAtUtc','receiptId','provenance','note'],'observed ASP');
  if(!SOURCES.includes(input.source)||!['REPORT','MANUAL'].includes(input.provenance)||
    input.currency!=='INR'||!TAX.includes(input.taxBasis)||!UNIT.includes(input.unitBasis))
    throw invalid('Observed ASP requires INR, explicit tax/unit basis and an approved manual or report source.');
  return {
    itemId:id(input.itemId),pricePaise:money(input.price),
    currency:input.currency,
    taxBasis:input.taxBasis,unitBasis:input.unitBasis,
    source:input.source,provenance:input.provenance,
    observedAtUtc:instant(input.observedAtUtc),
    receiptId:text(input.receiptId,'external ASP receipt',200),
    note:text(input.note,'observation notes',1200,5)
  };
}
function compare({config,base,reading,nowUtc}){
  const p=policy(config);
  if(!base||!reading) return {status:'UNAVAILABLE',reason:'PRICE_EVIDENCE_MISSING',
    deltaPaise:null,absoluteVariancePaise:null};
  const required=['sellerId','marketplace','catalogId','asin','approvedPaise',
    'currency','taxBasis','unitBasis','effectiveAtUtc'];
  if(required.some(k=>base[k]===null||base[k]===undefined))
    return {status:'UNAVAILABLE',reason:'APPROVED_BASELINE_INCOMPLETE',
      deltaPaise:null,absoluteVariancePaise:null};
  const at=Date.parse(nowUtc),seen=Date.parse(reading.observedAtUtc),
    effective=Date.parse(base.effectiveAtUtc);
  if(!Number.isFinite(at)||!Number.isFinite(seen)||!Number.isFinite(effective)||
     seen>at||seen<effective)
    return {status:'UNAVAILABLE',reason:'OBSERVATION_OUTSIDE_APPROVAL_EFFECTIVE_DATE',
      deltaPaise:null,absoluteVariancePaise:null};
  if(base.currency!=='INR'||reading.currency!=='INR'||base.currency!==p.currency||
    base.taxBasis!==p.taxBasis||reading.taxBasis!==p.taxBasis||
    base.unitBasis!==p.unitBasis||reading.unitBasis!==p.unitBasis)
    return {status:'UNAVAILABLE',reason:'PRICE_BASIS_OR_CURRENCY_MISMATCH',
      deltaPaise:null,absoluteVariancePaise:null};
  if(!p.observationSources.includes(reading.source))
    return {status:'UNAVAILABLE',reason:'UNAPPROVED_OBSERVATION_SOURCE',
      deltaPaise:null,absoluteVariancePaise:null};
  if(at-seen>p.maxObservationAgeMinutes*60000)
    return {status:'UNAVAILABLE',reason:'STALE_ASP_OBSERVATION',
      deltaPaise:null,absoluteVariancePaise:null};
  if(!Number.isSafeInteger(base.approvedPaise)||
     !Number.isSafeInteger(reading.pricePaise))
    return {status:'UNAVAILABLE',reason:'INVALID_PRICE_VALUE',
      deltaPaise:null,absoluteVariancePaise:null};
  const delta=reading.pricePaise-base.approvedPaise,abs=Math.abs(delta);
  return {status:abs>p.tolerancePaise?'EXCEPTION':'IN_TOLERANCE',
    reason:abs>p.tolerancePaise?'OUTSIDE_INR_FIVE_TOLERANCE':'WITHIN_INCLUSIVE_INR_FIVE',
    deltaPaise:delta,absoluteVariancePaise:abs,
    approvedDisplay:display(base.approvedPaise),observedDisplay:display(reading.pricePaise),
    deltaDisplay:display(delta),tolerancePaise:p.tolerancePaise};
}
function recheck({config,base,reading,recordedAtUtc,nowUtc}){
  const result=compare({config,base,reading,nowUtc});
  if(result.status==='UNAVAILABLE')return {...result,correctionStatus:'UNVERIFIED'};
  if(Date.parse(reading.observedAtUtc)<=Date.parse(recordedAtUtc))
    return {...result,correctionStatus:'INVALID_PRE_CORRECTION_OBSERVATION'};
  // A report or a vendor email is not an independently authenticated provider.
  // A future trusted adapter must be installed and certified separately.
  return {...result,correctionStatus:result.status==='IN_TOLERANCE'?
    'RECHECK_REPORTED_WITHIN_TOLERANCE':'RECHECK_STILL_MISMATCHED',
    certifiedPriceCorrection:false};
}
module.exports={policy,baseline,observed,compare,recheck,money,display,instant,hex,
  TAX,UNIT,SOURCES};
