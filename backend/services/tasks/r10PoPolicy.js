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
const eventKinds=Object.freeze(['IMPORT_PREPARED','IMPORT_ACCEPTED','IMPORT_REJECTED',
 'SELLER_ACCEPTED','PRICE_DISPUTED','PRICE_CORRECTED','QUANTITY_REINSTATED',
 'EXTENSION_REQUESTED','EXTENSION_CONFIRMED','REOPEN_REQUESTED',
 'REOPEN_CONFIRMED','CLOSE_REQUESTED','CLOSE_CONFIRMED',
 'ACCOUNTS_HANDOFF_REQUESTED','ACCOUNTS_HANDOFF_ACCEPTED',
 'INVOICE_RECORDED','EXCEPTION_RAISED','EXCEPTION_RESOLVED']);
function policy(raw) {
  exact(raw,['timeZone','workdays','receiveWeekday','confirmWeekday',
    'receiveCutoffLocal','confirmCutoffLocal','eligibleFcCodes',
    'currency','accountsQueue','disputeQueue','allowPartialLines','allowPartialInvoices','priceTaxBasis','priceUnitBasis'], 'PO policy');
  const timeZone=text(raw.timeZone,'IANA time zone',80);
  try { new Intl.DateTimeFormat('en-US',{timeZone}); }
  catch { throw invalid('An approved IANA timezone is required.'); }
  if(!Array.isArray(raw.workdays)||!raw.workdays.length||
    raw.workdays.some(x=>!Number.isInteger(x)||x<0||x>6)||
    new Set(raw.workdays).size!==raw.workdays.length)
    throw invalid('Explicit distinct workdays required.');
  const receiveWeekday=integer(raw.receiveWeekday,'receive weekday');
  const confirmWeekday=integer(raw.confirmWeekday,'confirm weekday');
  if(receiveWeekday!==1||confirmWeekday!==4||
    !raw.workdays.includes(receiveWeekday)||!raw.workdays.includes(confirmWeekday))
    throw invalid('Monday receipt and Thursday confirmation must be approved working weekdays.');
  const clock=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
  if(!clock(raw.receiveCutoffLocal)||!clock(raw.confirmCutoffLocal))
    throw invalid('Cutoff hours require reviewed HH:MM values.');
  if(!Array.isArray(raw.eligibleFcCodes)||!raw.eligibleFcCodes.length||
    raw.eligibleFcCodes.length>50||
    raw.eligibleFcCodes.some(x=>typeof x!=='string'||!/^[A-Z0-9_-]{2,24}$/.test(x))||
    new Set(raw.eligibleFcCodes).size!==raw.eligibleFcCodes.length)
    throw invalid('FC eligibility must be explicitly reviewed.');
  if(!currencies.includes(raw.currency)||(typeof raw.allowPartialLines!=='boolean'||typeof raw.allowPartialInvoices!=='boolean'))
    throw invalid('Approved currency and partial processing policy required.');
  return Object.freeze({...raw,timeZone,workdays:[...raw.workdays].sort(),
    eligibleFcCodes:[...raw.eligibleFcCodes].sort(),
    accountsQueue:text(raw.accountsQueue,'Accounts handoff queue'),
    disputeQueue:text(raw.disputeQueue,'dispute escalation queue'),priceTaxBasis:text(raw.priceTaxBasis,'reviewed tax basis',80),priceUnitBasis:text(raw.priceUnitBasis,'reviewed unit basis',80)});
}
function line(raw,approvedPolicy) {
  exact(raw,['sellerId','marketplace','sourceAccountId','externalPoId','externalLineId',
    'asin','fcCode','currency','priceTaxBasis','priceUnitBasis','orderedQuantity','approvedUnitMinor',
    'approvedPriceRef','sourceObservedAtUtc','poCloseAtUtc','sourceReceipt',
    'sourceBatchHash'], 'PO line');
  const p=policy(approvedPolicy);
  const normalized={
    sellerId:text(raw.sellerId,'seller',50),
    marketplace:text(raw.marketplace,'marketplace',50),
    sourceAccountId:text(raw.sourceAccountId,'provider account',100),
    externalPoId:text(raw.externalPoId,'external PO',120),
    externalLineId:text(raw.externalLineId,'external line',120),
    asin:text(raw.asin,'ASIN',10),
    fcCode:text(raw.fcCode,'fulfilment centre',24),
    currency:text(raw.currency,'currency',3),
    orderedQuantity:integer(raw.orderedQuantity,'ordered quantity',false),
    approvedUnitMinor:money(raw.approvedUnitMinor,'approved price in minor currency units'),
    approvedPriceRef:text(raw.approvedPriceRef,'approved-price source',200),
    priceTaxBasis:text(raw.priceTaxBasis,'price tax basis',80),priceUnitBasis:text(raw.priceUnitBasis,'price unit basis',80),
    sourceObservedAtUtc:utc(raw.sourceObservedAtUtc),
    poCloseAtUtc:utc(raw.poCloseAtUtc),
    sourceReceipt:text(raw.sourceReceipt,'external source receipt',200),
    sourceBatchHash:text(raw.sourceBatchHash,'source batch SHA256',64)
  };
  if(!/^[A-Z0-9]{10}$/.test(normalized.asin))throw invalid('Exact 10-character ASIN required.');
  if(!/^[a-f0-9]{64}$/i.test(normalized.sourceBatchHash))
    throw invalid('A hashed immutable source batch is required.');
  if(!p.eligibleFcCodes.includes(normalized.fcCode))
    throw invalid('PO FC is not on the approved eligible list.');
  if(normalized.priceTaxBasis!==p.priceTaxBasis||normalized.priceUnitBasis!==p.priceUnitBasis)throw invalid('PO price tax/unit basis does not match reviewed policy.');
  if(normalized.currency!==p.currency)
    throw invalid('PO currency and approved policy mismatch.');
  if(Date.parse(normalized.poCloseAtUtc)<Date.parse(normalized.sourceObservedAtUtc))
    throw invalid('PO close date predates the imported observation.');
  return Object.freeze(normalized);
}
function identity(l) {
  return digest([l.sellerId,l.marketplace,l.sourceAccountId,
    l.externalPoId,l.externalLineId]);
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
      const changed=['asin','fcCode','currency','priceTaxBasis','priceUnitBasis','orderedQuantity','approvedUnitMinor','approvedPriceRef','poCloseAtUtc']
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
function state(events,orderedQuantity,approvedUnitMinor,options={}) {
  integer(orderedQuantity,'ordered quantity',false);
  if(!Array.isArray(events))throw invalid('PO timeline is required.');
  if(approvedUnitMinor!==undefined)money(approvedUnitMinor,'approved price');
  const seenReceipts=new Set();let lastTime=-Infinity;
  const s={acceptedQuantity:0,invoicedQuantity:0,priceDisputeOpen:false,
    importAccepted:false,externalClosed:false,handoffRequested:false,
    handoffAccepted:false,exceptionOpen:false,prepared:false,closeRequested:false,reopenRequested:false,extensionRequested:false,extensionConfirmed:false,approvedUnitMinor:approvedUnitMinor??null,nextFollowUpAtUtc:null,exceptionOwnerId:null,nextAction:null};
  for(const e of events) {
    exact(e,['kind','quantity','unitMinor','externalReceipt','occurredAtUtc',
      'actorId','ownerId','dueAtUtc','nextAction','performedBy','priceTaxBasis','priceUnitBasis'], 'PO event');
    if(!eventKinds.includes(e.kind))throw invalid('Unknown PO event.');
    const at=Date.parse(utc(e.occurredAtUtc));
    if(at<lastTime)throw invalid('PO event timestamps cannot move backward.');lastTime=at;
    text(e.actorId,'actor');
    if(options.requireAttribution)text(e.performedBy,'external actor or responsible party',160);
    if(!e.externalReceipt||typeof e.externalReceipt!=='string')
      throw invalid('A source receipt is required for every PO milestone.');
    text(e.externalReceipt,'source receipt',250);
    const receiptKey=JSON.stringify([e.kind,e.externalReceipt]);
    if(seenReceipts.has(receiptKey))throw invalid('Duplicate PO milestone receipt.');seenReceipts.add(receiptKey);
    if(e.quantity!==undefined)integer(e.quantity,'event quantity');
    if(e.unitMinor!==undefined)money(e.unitMinor,'event unit price');
    if(['PRICE_CORRECTED','INVOICE_RECORDED'].includes(e.kind)&&options.requireAttribution&&(e.priceTaxBasis!==options.priceTaxBasis||e.priceUnitBasis!==options.priceUnitBasis))throw invalid('Invoice/correction evidence must use the pinned price basis.');
    switch(e.kind) {
      case 'IMPORT_PREPARED':if(s.importAccepted||s.externalClosed)throw invalid('Cannot reprepare an accepted or closed PO.');s.prepared=true;break;
      case 'IMPORT_ACCEPTED':if(!s.prepared||s.importAccepted||s.externalClosed)throw invalid('Prepare an unconfirmed import before confirming it.');s.importAccepted=true;break;
      case 'IMPORT_REJECTED':if(!s.prepared||s.importAccepted)throw invalid('Invalid import rejection.');s.prepared=false;break;
      case 'SELLER_ACCEPTED':
        if(!s.importAccepted||s.externalClosed)throw invalid('Seller acceptance requires open imported PO.');
        if(e.quantity===undefined||e.quantity<s.acceptedQuantity||
          e.quantity>orderedQuantity)throw invalid('Seller quantity must be cumulative and bounded.');
        s.acceptedQuantity=e.quantity;s.handoffRequested=false;s.handoffAccepted=false;break;
      case 'PRICE_DISPUTED':if(s.externalClosed||!s.importAccepted)throw invalid('Dispute requires open imported PO.');s.priceDisputeOpen=true;s.handoffRequested=false;s.handoffAccepted=false;break;
      case 'PRICE_CORRECTED':if(s.externalClosed||!s.priceDisputeOpen||e.unitMinor===undefined||e.unitMinor!==approvedUnitMinor)throw invalid('Correction needs the pinned approved unit price.');s.priceDisputeOpen=false;break;
      case 'QUANTITY_REINSTATED':if(s.externalClosed||!s.importAccepted||e.quantity===undefined||e.quantity!==orderedQuantity)throw invalid('Reinstatement requires confirmed original order quantity; new quantities require a reviewed source amendment.');break;
      case 'EXTENSION_REQUESTED':if(s.externalClosed||!e.dueAtUtc)throw invalid('Extension request needs an open PO and proposed due date.');s.extensionRequested=true;utc(e.dueAtUtc);break;
      case 'EXTENSION_CONFIRMED':if(!s.extensionRequested||!e.dueAtUtc)throw invalid('Extension requires requested and externally confirmed due date.');s.extensionConfirmed=true;s.extensionRequested=false;s.extendedDueAtUtc=utc(e.dueAtUtc);break;
      case 'ACCOUNTS_HANDOFF_REQUESTED':
        if(!s.importAccepted||s.externalClosed||s.priceDisputeOpen||s.acceptedQuantity<=s.invoicedQuantity||(!s.handoffAccepted&&s.handoffRequested))
          throw invalid('Cannot hand off unaccepted or disputed PO.');
        s.handoffRequested=true;break;
      case 'ACCOUNTS_HANDOFF_ACCEPTED':
        if(!s.handoffRequested||s.handoffAccepted||s.externalClosed||s.priceDisputeOpen)throw invalid('Accounts must receive an explicit valid handoff first.');
        s.handoffAccepted=true;break;
      case 'INVOICE_RECORDED':
        if(!s.handoffAccepted||s.externalClosed||s.priceDisputeOpen||e.unitMinor===undefined||e.unitMinor!==approvedUnitMinor||e.quantity===undefined||
          e.quantity<=0||s.invoicedQuantity+e.quantity>s.acceptedQuantity)
          throw invalid('Invoice exceeds accepted quantity or lacks approved handoff.');
        if(options.allowPartialInvoices===false&&e.quantity!==s.acceptedQuantity-s.invoicedQuantity)throw invalid('Partial invoicing is not approved.');
        s.invoicedQuantity+=e.quantity;break;
      case 'CLOSE_REQUESTED':if(s.externalClosed)throw invalid('PO is already closed.');s.closeRequested=true;break;
      case 'CLOSE_CONFIRMED':if(!s.closeRequested||s.externalClosed)throw invalid('External close requires a prior request.');s.externalClosed=true;s.closeRequested=false;s.handoffAccepted=false;s.handoffRequested=false;break;
      case 'REOPEN_REQUESTED':if(!s.externalClosed)throw invalid('Reopen requires closed PO.');s.reopenRequested=true;break;
      case 'REOPEN_CONFIRMED':if(!s.reopenRequested||!s.externalClosed)throw invalid('Reopen confirmation requires a prior request.');s.externalClosed=false;s.reopenRequested=false;break;
      case 'EXCEPTION_RAISED':
        if(!e.ownerId||!e.dueAtUtc||!e.nextAction)throw invalid('Exception owner and next due time required.');
        text(e.ownerId,'exception owner');s.nextFollowUpAtUtc=utc(e.dueAtUtc);if(Date.parse(s.nextFollowUpAtUtc)<=at)throw invalid('Follow-up must follow observation.');s.exceptionOwnerId=e.ownerId;s.nextAction=text(e.nextAction,'next action',1200);s.exceptionOpen=true;break;
      case 'EXCEPTION_RESOLVED':if(!s.exceptionOpen)throw invalid('No open exception to resolve.');s.exceptionOpen=false;s.nextFollowUpAtUtc=null;s.exceptionOwnerId=null;s.nextAction=null;break;
      default:break;
    }
  }
  return Object.freeze({...s,invoiceReady:s.handoffAccepted&&!s.priceDisputeOpen&&
    s.acceptedQuantity>s.invoicedQuantity&&!s.externalClosed,
    fullyInvoiced:s.acceptedQuantity>0&&s.invoicedQuantity===s.acceptedQuantity});
}
function followup(raw) {
  exact(raw,['kind','sellerId','marketplace','sourceAccountId','requestReference','asin','fcCode','quantity','batchId','rowIndex','ownerId','dueAtUtc','nextAction','externalReceipt','occurredAtUtc'],'PO followup');
  if(!['MANUAL_PO','IMPORT_ROW'].includes(raw.kind))throw invalid('Select a manual PO or failed import row followup.');
  const out={kind:raw.kind,sellerId:text(raw.sellerId,'seller',50),marketplace:text(raw.marketplace,'marketplace',50),
    ownerId:text(raw.ownerId,'owner',50),dueAtUtc:utc(raw.dueAtUtc),nextAction:text(raw.nextAction,'next action',1200),
    externalReceipt:text(raw.externalReceipt,'attributable receipt or internal request reference',250),occurredAtUtc:utc(raw.occurredAtUtc)};
  if(Date.parse(out.dueAtUtc)<=Date.parse(out.occurredAtUtc))throw invalid('Follow-up date must be after request date.');
  if(raw.kind==='MANUAL_PO'){
    Object.assign(out,{sourceAccountId:text(raw.sourceAccountId,'provider account',100),requestReference:text(raw.requestReference,'manual PO request',120),
      asin:text(raw.asin,'ASIN',10),fcCode:text(raw.fcCode,'FC',24),quantity:integer(raw.quantity,'requested quantity',false)});
    if(!/^[A-Z0-9]{10}$/.test(out.asin))throw invalid('Exact requested ASIN required.');
  }else Object.assign(out,{batchId:text(raw.batchId,'batch',50),rowIndex:integer(raw.rowIndex,'source row index')});
  return out;
}
function followupEvent(raw) {
  exact(raw,['kind','externalReceipt','occurredAtUtc','ownerId','dueAtUtc','nextAction','lineId','performedBy'],'PO followup event');
  if(!['FOLLOW_UP','CONFIRMED_LINE','WITHDRAWN_CONFIRMED'].includes(raw.kind))throw invalid('Unsupported PO request event.');
  const out={kind:raw.kind,externalReceipt:text(raw.externalReceipt,'source receipt',250),occurredAtUtc:utc(raw.occurredAtUtc),
    performedBy:text(raw.performedBy,'responsible party',160)};
  if(raw.kind==='FOLLOW_UP'){
    Object.assign(out,{ownerId:text(raw.ownerId,'followup owner',50),dueAtUtc:utc(raw.dueAtUtc),nextAction:text(raw.nextAction,'next action',1200)});
    if(Date.parse(out.dueAtUtc)<=Date.parse(out.occurredAtUtc))throw invalid('Followup due must follow source event.');
  }else if(raw.kind==='CONFIRMED_LINE')out.lineId=text(raw.lineId,'actual source PO line',50);
  return out;
}
module.exports={policy,line,identity,prepareImport,checkpoint,state,eventKinds,followup,followupEvent,hash:digest};
