'use strict';
const {createHash}=require('node:crypto');
const invalid=message=>Object.assign(new Error(message),{code:'TASKS_R11_INVALID',status:400});
const profiles=Object.freeze(['LISTING_MANUAL','LISTING_BULK']);
const fields=Object.freeze(['title','highlights','brand','model','browseNodes','bullet1','bullet2','bullet3','bullet4','bullet5','description','searchTerms','imageReferences','productDetails']);
const schema='RETAILOPS_LISTING_DIFF_CSV_V1';
const headers=Object.freeze(['sellerId','marketplace','sourceAccountId','catalogId','asin','sku','parentAsin','parentSku','parentage','relationshipType','updateDelete','beforeJson','changesJson','sourceReceipt','observedAtUtc','rationale']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
function exact(x,keys,label){if(!plain(x)||Object.keys(x).some(k=>!keys.includes(k)||x[k]===undefined))throw invalid('Invalid '+label+' properties.');return x;}
function text(x,label,max=200,min=1){if(typeof x!=='string'||x.trim().length<min||x.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x))throw invalid('Invalid '+label+'.');return x.trim();}
function utc(x){if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x))throw invalid('Explicit UTC time required.');const d=new Date(x);if(!Number.isFinite(+d)||d.toISOString().slice(0,19)!==x.slice(0,19))throw invalid('Invalid UTC time.');return d.toISOString();}
function count(x,min,max,label){if(!Number.isInteger(x)||x<min||x>max)throw invalid('Invalid '+label+'.');return x;}
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fileHash=x=>createHash('sha256').update(x,'utf8').digest('hex');
function policy(x){exact(x,['allowedFields','clearableFields','recheckMinutes','deadlineMinutes','maxRows','maxSourceAgeMinutes','fallbackQueue','schemaVersion'],'listing policy');
 if(!Array.isArray(x.allowedFields)||!x.allowedFields.length||x.allowedFields.some(k=>!fields.includes(k))||new Set(x.allowedFields).size!==x.allowedFields.length)throw invalid('Review supported field allowlist.');
 if(!Array.isArray(x.clearableFields)||x.clearableFields.some(k=>!x.allowedFields.includes(k)||['title','brand'].includes(k))||new Set(x.clearableFields).size!==x.clearableFields.length)throw invalid('Explicit approved optional clear fields required.');
 if(x.schemaVersion!==schema)throw invalid('Unsupported source schema. Only the reviewed normalized RetailOps CSV contract is available.');
 const recheckMinutes=count(x.recheckMinutes,15,30,'first recheck minutes'),deadlineMinutes=count(x.deadlineMinutes,recheckMinutes,10080,'verification deadline minutes');
 return {allowedFields:[...x.allowedFields].sort(),clearableFields:[...x.clearableFields].sort(),recheckMinutes,deadlineMinutes,maxRows:count(x.maxRows,1,50,'row limit'),maxSourceAgeMinutes:count(x.maxSourceAgeMinutes,5,10080,'source freshness minutes'),fallbackQueue:text(x.fallbackQueue,'reviewed escalation queue'),schemaVersion:schema};
}
function value(v,field){if(v===null)return null;text(v,field,field==='description'?5000:field==='imageReferences'?4000:field==='productDetails'?3000:1000);return v;}
function asin(v){v=text(v,'ASIN',10);if(!/^[A-Z0-9]{10}$/.test(v))throw invalid('Exact ASIN required.');return v;}
function row(x,p){
 exact(x,['sellerId','marketplace','sourceAccountId','catalogId','asin','sku','parentAsin','parentSku','parentage','relationshipType','updateDelete','before','changes','sourceReceipt','observedAtUtc','rationale'],'listing row');
 const out={sellerId:text(x.sellerId,'seller',50),marketplace:text(x.marketplace,'marketplace',50),sourceAccountId:text(x.sourceAccountId,'provider account',100),catalogId:text(x.catalogId,'catalog item',50),asin:asin(x.asin),sku:text(x.sku,'exact seller SKU',150),parentage:x.parentage,relationshipType:x.relationshipType,updateDelete:x.updateDelete};
 if(!['CHILD','PARENT','STANDALONE'].includes(x.parentage)||x.updateDelete!=='PartialUpdate')throw invalid('Only explicit PartialUpdate and recognized variation role are supported.');
 if(x.parentage==='CHILD'){out.parentAsin=asin(x.parentAsin);out.parentSku=text(x.parentSku,'parent SKU',150);if(x.relationshipType!=='variation'||out.parentAsin===out.asin||out.parentSku===out.sku)throw invalid('Invalid child variation relationship.');}
 else{if(x.parentAsin!==null||x.parentSku!==null||x.relationshipType!=='')throw invalid('Non-child rows cannot specify a parent relationship.');out.parentAsin=null;out.parentSku=null;}
 exact(x.before,p.allowedFields,'before snapshot');exact(x.changes,p.allowedFields,'field changes');
 if(!Object.keys(x.changes).length)throw invalid('Select at least one changed field.');
 const before={},changes={};
 for(const k of Object.keys(x.changes).sort()){
   if(!Object.hasOwn(x.before,k))throw invalid('Capture current value for every selected field: '+k);
   before[k]=value(x.before[k],k);const change=exact(x.changes[k],['operation','value'],'field operation');
   if(change.operation==='CLEAR'){if(!p.clearableFields.includes(k)||change.value!==null)throw invalid('Explicit clear not approved for '+k);}
   else if(change.operation!=='SET'||change.value===null)throw invalid('Use explicit SET or authorized CLEAR.');
   const target=value(change.value,k);
   if(target===before[k])throw invalid('Unchanged field '+k+' is not a change.');
   changes[k]={operation:change.operation,value:target};
 }
 if(Object.keys(x.before).some(k=>!Object.hasOwn(changes,k)))throw invalid('Only selected field values belong in the change snapshot.');
 return {...out,before,changes,sourceReceipt:text(x.sourceReceipt,'source snapshot receipt',250),observedAtUtc:utc(x.observedAtUtc),rationale:text(x.rationale,'change rationale',1200,5)};
}
// RFC 4180-style bounded UTF-8 normalized CSV; no spreadsheet formula evaluation.
function csvRecords(raw,expected,maxRows=50){
 if(typeof raw!=='string'||!raw.length||Buffer.byteLength(raw,'utf8')>400000)throw invalid('Provide a UTF-8 normalized CSV up to 400 KB.');
 const input=raw.replace(/^\uFEFF/,'');let cells=[],records=[],cell='',quoted=false,closed=false;
 function endCell(){cells.push(cell);cell='';closed=false;}
 function endRow(){endCell();if(cells.some(v=>v!==''))records.push(cells);cells=[];if(records.length>maxRows+1)throw invalid('CSV exceeds '+maxRows+' rows.');}
 for(let i=0;i<input.length;i++){const c=input[i];
   if(quoted){if(c==='"'){if(input[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
   if(c==='"'){if(cell||closed)throw invalid('Malformed CSV quoting.');quoted=true;continue;}
   if(c===','){endCell();continue;}
   if(c==='\r'||c==='\n'){if(c==='\r'&&input[i+1]==='\n')i++;endRow();continue;}
   if(closed)throw invalid('Unexpected text after quoted CSV value.');
   cell+=c;
 }
 if(quoted)throw invalid('Unclosed CSV quote.');if(cell||cells.length||closed)endRow();
 const head=records.shift();if(!head||JSON.stringify(head)!==JSON.stringify(expected))throw invalid('CSV headers must match the approved normalized schema exactly.');
 return records.map((r,i)=>{if(r.length!==expected.length)throw invalid('Invalid column count on row '+(i+2));return Object.fromEntries(expected.map((k,j)=>[k,r[j]]));});
}
function parseCsv(raw){return csvRecords(raw,headers).map((x,i)=>{
   let before,changes;try{before=JSON.parse(x.beforeJson);changes=JSON.parse(x.changesJson);}catch{throw invalid('Invalid before/changes JSON on row '+(i+2));}
   delete x.beforeJson;delete x.changesJson;return {...x,parentAsin:x.parentAsin||null,parentSku:x.parentSku||null,before,changes};});
}
function batch(input,p,profile,nowUtc){
 exact(input,['schemaVersion','sourceText','rows','correctionOf','correctionRows'],'listing batch');
 if(!profiles.includes(profile)||input.schemaVersion!==schema)throw invalid('Unsupported listing profile or normalized source schema.');
 let raw,sourceHash;
 if(profile==='LISTING_BULK'){if(input.rows!==undefined)throw invalid('Bulk requires actual normalized CSV text.');raw=parseCsv(input.sourceText);sourceHash=fileHash(input.sourceText);}
 else{if(input.sourceText!==undefined||!Array.isArray(input.rows)||input.rows.length!==1)throw invalid('Manual workflow requires one exact catalog item.');raw=input.rows;sourceHash=hash(raw);}
 if(!raw.length||raw.length>p.maxRows)throw invalid('Batch exceeds reviewed line count.');
 const now=Date.parse(utc(nowUtc)),seen=new Set(),skuSet=new Set();
 const rows=raw.map((x,index)=>{const r=row(x,p),t=Date.parse(r.observedAtUtc);
   if(t>now||now-t>p.maxSourceAgeMinutes*60000)throw invalid('Current before snapshot is stale or future: row '+(index+1));
   const key=JSON.stringify([r.sellerId,r.marketplace,r.sourceAccountId,r.catalogId]),skuKey=JSON.stringify([r.sellerId,r.marketplace,r.sourceAccountId,r.sku]);
   if(seen.has(key)||skuSet.has(skuKey))throw invalid('Duplicate catalog item or seller SKU.');seen.add(key);skuSet.add(skuKey);return {...r,rowNo:index+1};});
 if(rows.some(r=>r.sellerId!==rows[0].sellerId||r.marketplace!==rows[0].marketplace||r.sourceAccountId!==rows[0].sourceAccountId))throw invalid('One batch must have one seller, marketplace and source account.');
 let correctionOf=null,correctionRows=[];
 if(input.correctionOf!==undefined){correctionOf=text(input.correctionOf,'original batch',50);if(!Array.isArray(input.correctionRows)||input.correctionRows.length!==rows.length||new Set(input.correctionRows).size!==rows.length||input.correctionRows.some(i=>!Number.isInteger(i)||i<1))throw invalid('Exact original row lineage required.');correctionRows=input.correctionRows;}
 else if(input.correctionRows!==undefined)throw invalid('Correction requires original batch identity.');
 return {profile,schemaVersion:schema,sourceHash,correctionOf,correctionRows,rows};
}
function event(raw){exact(raw,['kind','snapshotHash','feedback','externalReceipt','occurredAtUtc','rowNo','outcome','fieldErrors','observed','parentCheck','ownerId','dueAtUtc','nextAction'],'listing event');
 if(!['APPROVE_DIFF','RETURN_DIFF','SUBMITTED_EXTERNAL','PROCESSING_RESULT','OBSERVE','FOLLOW_UP'].includes(raw.kind))throw invalid('Unsupported listing milestone.');
 const e={kind:raw.kind};
 if(['APPROVE_DIFF','RETURN_DIFF'].includes(raw.kind)){
   if(typeof raw.snapshotHash!=='string'||!/^[a-f0-9]{64}$/.test(raw.snapshotHash))throw invalid('Exact approved diff hash required.');
   e.snapshotHash=raw.snapshotHash;e.feedback=raw.kind==='RETURN_DIFF'?text(raw.feedback,'review feedback',1500,8):null;return e;
 }
 e.externalReceipt=text(raw.externalReceipt,'external source receipt',250);e.occurredAtUtc=utc(raw.occurredAtUtc);
 if(raw.kind==='SUBMITTED_EXTERNAL'){e.snapshotHash=text(raw.snapshotHash,'approved diff hash',64);return e;}
 e.rowNo=count(raw.rowNo,1,50,'source row');
 if(raw.kind==='PROCESSING_RESULT'){
   if(!['ACCEPTED','REJECTED','PENDING'].includes(raw.outcome))throw invalid('Processing outcome required.');
   e.outcome=raw.outcome;e.fieldErrors=[];
   if(raw.outcome==='REJECTED'){
     if(!Array.isArray(raw.fieldErrors)||!raw.fieldErrors.length||raw.fieldErrors.length>30)throw invalid('Rejected row needs actionable field errors.');
     e.fieldErrors=raw.fieldErrors.map(x=>{exact(x,['field','reason','correction'],'processing error');return {field:text(x.field,'field',80),reason:text(x.reason,'reason',500),correction:text(x.correction,'correction',500)};});
   }
 }else if(raw.kind==='OBSERVE'){
   if(!plain(raw.observed))throw invalid('Provide exact observed field values.');e.observed=raw.observed;
   if(raw.parentCheck!==undefined){exact(raw.parentCheck,['asin','sku','receipt','observedAtUtc','present'],'parent observation');if(typeof raw.parentCheck.present!=='boolean')throw invalid('Explicit parent presence observation required.');e.parentCheck={asin:asin(raw.parentCheck.asin),sku:text(raw.parentCheck.sku,'parent SKU',150),receipt:text(raw.parentCheck.receipt,'parent observation receipt',250),observedAtUtc:utc(raw.parentCheck.observedAtUtc),present:raw.parentCheck.present};}
 }else if(raw.kind==='FOLLOW_UP'){
   e.ownerId=text(raw.ownerId,'owner',50);e.dueAtUtc=utc(raw.dueAtUtc);e.nextAction=text(raw.nextAction,'next action',1200,5);
   if(Date.parse(e.dueAtUtc)<=Date.parse(e.occurredAtUtc))throw invalid('Follow-up due must be after observation.');
 }
 return e;
}
function progress(b,events,p){
 const h=hash(b),s={approval:'DRAFT',submittedAtUtc:null,rows:b.rows.map(r=>({rowNo:r.rowNo,processing:'PENDING',verification:'UNKNOWN',mismatches:[],fieldErrors:[],followup:null}))};
 let last=-Infinity;const receipts=new Set();
 for(const raw of events){const e=event(raw),kind=e.kind;
   if(kind==='APPROVE_DIFF'||kind==='RETURN_DIFF'){
     if(s.approval!=='DRAFT'||e.snapshotHash!==h)throw invalid('Review must pin exact unreviewed diff.');
     s.approval=kind==='APPROVE_DIFF'?'APPROVED':'RETURNED';continue;
   }
   const at=Date.parse(e.occurredAtUtc);if(at<last)throw invalid('Evidence timestamps cannot move backward.');last=at;
   const k=JSON.stringify([kind,e.rowNo??0,e.externalReceipt]);if(receipts.has(k))throw invalid('Duplicate milestone receipt.');receipts.add(k);
   if(kind==='SUBMITTED_EXTERNAL'){
     if(s.approval!=='APPROVED'||s.submittedAtUtc||e.snapshotHash!==h)throw invalid('External update requires exact approved diff, once per attempt.');
     if(b.rows.some(r=>Date.parse(r.observedAtUtc)>at))throw invalid('External submission predates before snapshot.');
     s.submittedAtUtc=e.occurredAtUtc;continue;
   }
   if(!s.submittedAtUtc||at<Date.parse(s.submittedAtUtc))throw invalid('Evidence must follow external update receipt.');
   const r=b.rows[e.rowNo-1],out=s.rows[e.rowNo-1];if(!r||!out)throw invalid('Exact batch row required.');
   if(kind==='PROCESSING_RESULT'){
     if(b.profile!=='LISTING_BULK'||out.processing==='ACCEPTED'||out.processing==='REJECTED')throw invalid('Only pending bulk processing rows may receive a result.');
     out.processing=e.outcome;out.fieldErrors=e.fieldErrors;
   }else if(kind==='OBSERVE'){
     if(b.profile==='LISTING_BULK'&&out.processing!=='ACCEPTED')throw invalid('Bulk verification needs accepted processing result.');
     if(at<Date.parse(s.submittedAtUtc)+p.recheckMinutes*60000)throw invalid('Recheck is earlier than approved interval.');
     if(Object.keys(e.observed).some(k=>!Object.hasOwn(r.changes,k)))throw invalid('Observation contains unselected fields.');
     if(e.parentCheck&&(r.parentage!=='CHILD'||e.parentCheck.asin!==r.parentAsin||e.parentCheck.sku!==r.parentSku||Date.parse(e.parentCheck.observedAtUtc)<Date.parse(s.submittedAtUtc)||Date.parse(e.parentCheck.observedAtUtc)>at))throw invalid('Parent evidence must match the exact applicable family and later source time.');
     const parentPending=r.parentage==='CHILD'&&(!e.parentCheck||!e.parentCheck.present);
     const mismatches=Object.keys(r.changes).filter(k=>!Object.hasOwn(e.observed,k)||value(e.observed[k],k)!==r.changes[k].value);
     out.mismatches=mismatches;out.parentPending=parentPending;out.verification=mismatches.length||parentPending?'PARTIAL_OR_UNKNOWN':'MANUALLY_OBSERVED_MATCH';out.observedAtUtc=e.occurredAtUtc;out.observedAfterDeadline=at>Date.parse(s.submittedAtUtc)+p.deadlineMinutes*60000;
     if(!mismatches.length&&!parentPending)out.followup=null;
   }else if(kind==='FOLLOW_UP'){
     if(out.verification==='MANUALLY_OBSERVED_MATCH')throw invalid('Verified row has no unresolved follow-up.');
     out.followup={ownerId:e.ownerId,dueAtUtc:e.dueAtUtc,nextAction:e.nextAction,receipt:e.externalReceipt};
   }
 }
 return {...s,diffHash:h,recheckAtUtc:s.submittedAtUtc?new Date(Date.parse(s.submittedAtUtc)+p.recheckMinutes*60000).toISOString():null,deadlineAtUtc:s.submittedAtUtc?new Date(Date.parse(s.submittedAtUtc)+p.deadlineMinutes*60000).toISOString():null};
}
function disposition(batches,nowUtc){
 const superseded=new Set();
 for(const b of batches)if(b.batch.correctionOf)for(const r of b.batch.correctionRows)superseded.add(b.batch.correctionOf+':'+r);
 const active=[];
 for(const b of batches)for(const r of b.progress.rows)if(!superseded.has(b.id+':'+r.rowNo))active.push({batchId:b.id,...r,deadlineAtUtc:b.progress.deadlineAtUtc,deadlineExceeded:!!b.progress.deadlineAtUtc&&r.verification!=='MANUALLY_OBSERVED_MATCH'&&Date.parse(b.progress.deadlineAtUtc)<Date.parse(nowUtc)});
 const now=Date.parse(nowUtc);
 return {active,complete:active.length>0&&active.every(r=>r.verification==='MANUALLY_OBSERVED_MATCH'||(r.followup&&Date.parse(r.followup.dueAtUtc)>now))};
}

const reportHeaders=Object.freeze(['rowNo','sku','outcome','fieldErrorsJson','rowReceipt']);
function processingReport(raw,b,progress,nowUtc){
 exact(raw,['sourceText','reportReceipt','submissionReceipt','occurredAtUtc'],'processing report');
 if(b.profile!=='LISTING_BULK'||!progress.submittedAtUtc)throw invalid('Processing report needs submitted bulk batch.');
 const occurredAtUtc=utc(raw.occurredAtUtc);
 if(Date.parse(occurredAtUtc)>Date.parse(nowUtc)||Date.parse(occurredAtUtc)<Date.parse(progress.submittedAtUtc))throw invalid('Processing report time must follow submission and not be future.');
 const reportReceipt=text(raw.reportReceipt,'external report receipt',250),submissionReceipt=text(raw.submissionReceipt,'exact external upload receipt',250);
 const records=csvRecords(raw.sourceText,reportHeaders);
 if(!records.length||records.length>b.rows.length)throw invalid('Processing report row coverage is invalid.');
 const seen=new Set();
 const results=records.map(r=>{
   if(!/^[1-9][0-9]?$/.test(r.rowNo))throw invalid('Exact positive source row required.');
   const n=Number(r.rowNo),old=b.rows[n-1];
   if(!old||old.sku!==r.sku||seen.has(n))throw invalid('Foreign, duplicate or mismatched processing report row.');
   seen.add(n);let fieldErrors;
   try{fieldErrors=JSON.parse(r.fieldErrorsJson||'[]');}catch{throw invalid('Invalid fieldErrorsJson.');}
   return event({kind:'PROCESSING_RESULT',rowNo:n,outcome:r.outcome,fieldErrors,externalReceipt:r.rowReceipt,occurredAtUtc});
 });
 return {sourceHash:fileHash(raw.sourceText),reportReceipt,submissionReceipt,occurredAtUtc,results};
}
module.exports={profiles,fields,schema,headers,reportHeaders,processingReport,policy,row,batch,event,progress,disposition,hash,fileHash,parseCsv,csvRecords,utc};
