'use strict';

// DLY-006 PO lifecycle boundary. Pure, deterministic contracts shared by
// future persistence and HTTP adapters. None of these functions claim that
// external Accounting Central or seller changes actually happened.
const {createHash}=require('node:crypto');
const invalid=(message)=>Object.assign(new Error(message),{code:'TASKS_R10_INVALID',status:400});
const object=(x)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
  (Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
function exact(x,keys,label) {
  if(!object(x)||Object.keys(x).some(k=>!keys.includes(k)||x[k]===undefined))
    throw invalid('Unexpected '+label+' fields.');
  return x;
}
function text(x,label,max=160) {
  if(typeof x!=='string'||!x.trim()||x.length>max||
    /[\u0000-\u001f]/.test(x)) throw invalid('Invalid '+label+'.');
  return x.trim();
}
function utc(x) {
  if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x))
    throw invalid('An explicit UTC instant is required.');
  const date=new Date(x);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,19)!==x.slice(0,19))
    throw invalid('Invalid UTC instant.');
  return date.toISOString();
}
function integer(x,label,zero=true) {
  if(!Number.isSafeInteger(x)||x<(zero?0:1))throw invalid('Invalid '+label+'.');
  return x;
}
function money(x,label) {
  // Integer minor units prohibit floating point rounding of invoice prices.
  return integer(x,label);
}
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const currencies=['INR','USD','EUR','GBP'];
const eventKinds=['IMPORT_PREPARED','IMPORT_ACCEPTED','IMPORT_REJECTED',
 'SELLER_ACCEPTED','PRICE_DISPUTED','PRICE_CORRECTED','QUANTITY_REINSTATED',
 'EXTENSION_REQUESTED','EXTENSION_CONFIRMED','REOPEN_REQUESTED',
 'REOPEN_CONFIRMED','CLOSE_REQUESTED','CLOSE_CONFIRMED',
 'ACCOUNTS_HANDOFF_REQUESTED','ACCOUNTS_HANDOFF_ACCEPTED',
 'INVOICE_RECORDED','EXCEPTION_RAISED','EXCEPTION_RESOLVED'];
function policy(raw) {
  exact(raw,['timeZone','workdays','receiveWeekday','confirmWeekday',
    'receiveCutoffLocal','confirmCutoffLocal','eligibleFcCodes',
    'currency','accountsQueue','disputeQueue','allowPartialLines'], 'PO policy');
  const timeZone=text(raw.timeZone,'IANA time zone',80);
  try { new Intl.DateTimeFormat('en-US',{timeZone}); }
  catch { throw invalid('An approved IANA timezone is required.'); }
  if(!Array.isArray(raw.workdays)||!raw.workdays.length||
    raw.workdays.some(x=>!Number.isInteger(x)||x<0||x>6)||
    new Set(raw.workdays).size!==raw.workdays.length)
    throw invalid('Explicit distinct workdays required.');
  const receiveWeekday=integer(raw.receiveWeekday,'receive weekday');
  const confirmWeekday=integer(raw.confirmWeekday,'confirm weekday');
  if(receiveWeekday>6||confirmWeekday>6||
    !raw.workdays.includes(receiveWeekday)||!raw.workdays.includes(confirmWeekday))
    throw invalid('PO checkpoints must be approved working weekdays.');
  const clock=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
  if(!clock(raw.receiveCutoffLocal)||!clock(raw.confirmCutoffLocal))
    throw invalid('Cutoff hours require reviewed HH:MM values.');
  if(!Array.isArray(raw.eligibleFcCodes)||!raw.eligibleFcCodes.length||
    raw.eligibleFcCodes.length>50||
    raw.eligibleFcCodes.some(x=>typeof x!=='string'||!/^[A-Z0-9_-]{2,24}$/.test(x))||
    new Set(raw.eligibleFcCodes).size!==raw.eligibleFcCodes.length)
    throw invalid('FC eligibility must be explicitly reviewed.');
  if(!currencies.includes(raw.currency)||typeof raw.allowPartialLines!=='boolean')
    throw invalid('Approved currency and partial processing policy required.');
  return Object.freeze({...raw,timeZone,workdays:[...raw.workdays].sort(),
    eligibleFcCodes:[...raw.eligibleFcCodes].sort(),
    accountsQueue:text(raw.accountsQueue,'Accounts handoff queue'),
    disputeQueue:text(raw.disputeQueue,'dispute escalation queue')});
}
function line(raw,approvedPolicy) {
  exact(raw,['sellerId','marketplace','sourceAccountId','externalPoId','externalLineId',
    'asin','fcCode','currency','orderedQuantity','approvedUnitMinor',
    'approvedPriceRef','sourceObservedAtUtc','poCloseAtUtc','sourceReceipt',
    'sourceBatchHash'], 'PO line');
  const p=policy(approvedPolicy);
  const normalized={
    sellerId:text(raw.sellerId,'seller',80),
    marketplace:text(raw.marketplace,'marketplace',80),
    sourceAccountId:text(raw.sourceAccountId,'provider account',100),
    externalPoId:text(raw.externalPoId,'external PO',120),
    externalLineId:text(raw.externalLineId,'external line',120),
    asin:text(raw.asin,'ASIN',30),
    fcCode:text(raw.fcCode,'fulfilment centre',24),
    currency:text(raw.currency,'currency',3),
    orderedQuantity:integer(raw.orderedQuantity,'ordered quantity',false),
    approvedUnitMinor:money(raw.approvedUnitMinor,'approved price in minor currency units'),
    approvedPriceRef:text(raw.approvedPriceRef,'approved-price source',200),
    sourceObservedAtUtc:utc(raw.sourceObservedAtUtc),
    poCloseAtUtc:utc(raw.poCloseAtUtc),
    sourceReceipt:text(raw.sourceReceipt,'external source receipt',200),
    sourceBatchHash:text(raw.sourceBatchHash,'source batch SHA256',64)
  };
  if(!/^[a-f0-9]{64}$/i.test(normalized.sourceBatchHash))
    throw invalid('A hashed immutable source batch is required.');
  if(!p.eligibleFcCodes.includes(normalized.fcCode))
    throw invalid('PO FC is not on the approved eligible list.');
  if(normalized.currency!==p.currency)
    throw invalid('PO currency and approved policy mismatch.');
  if(Date.parse(normalized.poCloseAtUtc)<Date.parse(normalized.sourceObservedAtUtc))
    throw invalid('PO close date predates the imported observation.');
  return Object.freeze(normalized);
}
function identity(l) {
  return digest([l.sellerId,l.marketplace,l.sourceAccountId,
    l.externalPoId,l.externalLineId,l.asin,l.fcCode]);
}
function prepareImport(rawLines,p,existing=[]) {
  if(!Array.isArray(rawLines)||rawLines.length===0||rawLines.length>2000||
    !Array.isArray(existing)) throw invalid('Bounded PO import and existing line snapshot required.');
  const prior=new Map(existing.map(x=>[identity(x),x]));
  const seen=new Map();
  return rawLines.map(raw=>{
    const l=line(raw,p),key=identity(l);
    if(seen.has(key))throw invalid('Duplicate PO line in incoming import.');
    seen.set(key,true);
    const old=prior.get(key);
    if(old) {
      // Never reset accepted quantity on retry or changed source records.
      const changed=['orderedQuantity','approvedUnitMinor','approvedPriceRef','poCloseAtUtc']
        .some(k=>l[k]!==old[k]);
      return {identity:key,result:changed?'CONFLICT_REQUIRES_REVIEW':'EXISTING_UNCHANGED',
        acceptedQuantity:integer(old.acceptedQuantity,'prior accepted quantity'),
        line:l};
    }
    return {identity:key,result:'NEW_PREPARED',
      acceptedQuantity:0,line:l};
  });
}
function checkpoint(utcInstant,p) {
  const v=policy(p),d=new Date(utc(utcInstant));
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:v.timeZone,
    weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    .formatToParts(d);
  const value=k=>parts.find(x=>x.type===k)?.value;
  const day=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(value('weekday'));
  const minute=Number(value('hour'))*60+Number(value('minute'));
  const classify=(weekday,cutoff)=>{
    if(day!==weekday)return 'NOT_SCHEDULED_DAY';
    const [h,m]=cutoff.split(':').map(Number);
    return minute<=h*60+m?'ON_TIME':'AFTER_CUTOFF';
  };
  return {receive:classify(v.receiveWeekday,v.receiveCutoffLocal),
    confirm:classify(v.confirmWeekday,v.confirmCutoffLocal),
    workday:v.workdays.includes(day)};
}
function state(events,orderedQuantity) {
  integer(orderedQuantity,'ordered quantity',false);
  if(!Array.isArray(events))throw invalid('PO timeline is required.');
  const s={acceptedQuantity:0,invoicedQuantity:0,priceDisputeOpen:false,
    importAccepted:false,externalClosed:false,handoffRequested:false,
    handoffAccepted:false,exceptionOpen:false};
  for(const e of events) {
    exact(e,['kind','quantity','unitMinor','externalReceipt','occurredAtUtc',
      'actorId','ownerId','dueAtUtc'], 'PO event');
    if(!eventKinds.includes(e.kind))throw invalid('Unknown PO event.');
    utc(e.occurredAtUtc);
    text(e.actorId,'actor');
    if(!e.externalReceipt||typeof e.externalReceipt!=='string')
      throw invalid('A source receipt is required for every PO milestone.');
    text(e.externalReceipt,'source receipt',250);
    if(e.quantity!==undefined)integer(e.quantity,'event quantity');
    if(e.unitMinor!==undefined)money(e.unitMinor,'event unit price');
    switch(e.kind) {
      case 'IMPORT_ACCEPTED':s.importAccepted=true;break;
      case 'SELLER_ACCEPTED':
        if(!s.importAccepted)throw invalid('Seller acceptance requires imported PO.');
        if(e.quantity===undefined||e.quantity<s.acceptedQuantity||
          e.quantity>orderedQuantity)throw invalid('Seller quantity must be cumulative and bounded.');
        s.acceptedQuantity=e.quantity;break;
      case 'PRICE_DISPUTED':s.priceDisputeOpen=true;break;
      case 'PRICE_CORRECTED':s.priceDisputeOpen=false;break;
      case 'ACCOUNTS_HANDOFF_REQUESTED':
        if(!s.importAccepted||s.priceDisputeOpen||s.acceptedQuantity===0)
          throw invalid('Cannot hand off unaccepted or disputed PO.');
        s.handoffRequested=true;break;
      case 'ACCOUNTS_HANDOFF_ACCEPTED':
        if(!s.handoffRequested)throw invalid('Accounts must receive an explicit handoff first.');
        s.handoffAccepted=true;break;
      case 'INVOICE_RECORDED':
        if(!s.handoffAccepted||s.priceDisputeOpen||e.quantity===undefined||
          e.quantity<=0||s.invoicedQuantity+e.quantity>s.acceptedQuantity)
          throw invalid('Invoice exceeds accepted quantity or lacks approved handoff.');
        s.invoicedQuantity+=e.quantity;break;
      case 'CLOSE_CONFIRMED':s.externalClosed=true;break;
      case 'REOPEN_CONFIRMED':s.externalClosed=false;break;
      case 'EXCEPTION_RAISED':
        if(!e.ownerId||!e.dueAtUtc)throw invalid('Exception owner and next due time required.');
        text(e.ownerId,'exception owner');utc(e.dueAtUtc);s.exceptionOpen=true;break;
      case 'EXCEPTION_RESOLVED':s.exceptionOpen=false;break;
      default:break;
    }
  }
  return Object.freeze({...s,invoiceReady:s.handoffAccepted&&!s.priceDisputeOpen&&
    s.acceptedQuantity>s.invoicedQuantity&&!s.externalClosed,
    fullyInvoiced:s.acceptedQuantity>0&&s.invoicedQuantity===s.acceptedQuantity});
}
module.exports={policy,line,identity,prepareImport,checkpoint,state,eventKinds};
