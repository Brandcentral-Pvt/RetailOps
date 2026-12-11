'use strict';
const {invalid}=require('./corePersistence');
const {createHash}=require('node:crypto');
const issued=new WeakSet();
const PREFIX='r18_';
const ruleScope=require('./ruleTaskScope');
const reserved=id=>id.startsWith(PREFIX)||id.toLowerCase().startsWith(ruleScope.PREFIX);
function requestIdentity({templateId,assigneeId,localDate}){
 return PREFIX+createHash('sha256').update(JSON.stringify([templateId,assigneeId,localDate])).digest('hex').slice(0,40);
}
// Never deserialized from HTTP. The dispatcher owns the SQL transaction,
// exact occurrence time and receipt identity; specialist authorization remains mandatory.
function issue(tx,slot){
 if(!tx||typeof tx.request!=='function')throw invalid('Internal recurrence transaction required.');
 const context=Object.freeze({tx,atUtc:slot.atUtc,occurrenceKey:'schedule:'+slot.localDate,requestId:requestIdentity(slot)});
 issued.add(context);return context;
}
function issueManual(tx,requestId,kind='MANUAL'){
 if(!tx||typeof tx.request!=='function'||!['MANUAL','CUSTOM'].includes(kind))throw invalid('Internal manual admission transaction required.');
 if(typeof requestId!=='string'||reserved(requestId))throw invalid('Invalid manual request identity.');
 const context=Object.freeze({tx,kind,requestId,atUtc:new Date().toISOString(),occurrenceKey:'manual:'+requestId});
 issued.add(context);return context;
}
function issueRule(tx,scope,atUtc){
 if(!tx||typeof tx.request!=='function')throw invalid('Internal rule transaction required.');
 const {requestId,catalog,sellerIds}=ruleScope.ruleScope(scope);
 const context=Object.freeze({tx,kind:'RULE',requestId,atUtc,occurrenceKey:'rule:'+requestId,catalog,sellerIds,employeeGrouped:scope.sellerIds!==undefined});
 issued.add(context);return context;
}
function issuePortfolio(tx,{runId,assigneeId,reviewerId,sellerIds,atUtc}){
 if(!tx||typeof tx.request!=='function'||!Array.isArray(sellerIds)||!sellerIds.length||sellerIds.length>20||new Set(sellerIds).size!==sellerIds.length)throw invalid('Exact internal portfolio batch required.');
 const scope=Object.freeze([...sellerIds].sort());
 const requestId=PREFIX+createHash('sha256').update(JSON.stringify([runId,assigneeId,reviewerId,scope])).digest('hex').slice(0,40);
 const context=Object.freeze({tx,kind:'PORTFOLIO',atUtc,requestId,occurrenceKey:'portfolio:'+requestId,sellerIds:scope,employeeGrouped:true});
 issued.add(context);return context;
}
function assertAdmissionContext(context,requestId,sellerIds){
 if(context===null||context===undefined){
  if(typeof requestId==='string'&&requestId.startsWith(PREFIX))throw invalid('This request identity is reserved for recurring dispatch.');
  if(typeof requestId==='string'&&requestId.toLowerCase().startsWith(ruleScope.PREFIX))throw invalid('This request identity is reserved for rule dispatch.');
  return;
 }
 if(!issued.has(context)||context.requestId!==requestId)throw invalid('Invalid internal recurrence admission.');
 if(['RULE','PORTFOLIO'].includes(context.kind) && sellerIds!==undefined && (!Array.isArray(sellerIds) ||
    sellerIds.length!==context.sellerIds.length || [...sellerIds].sort().some((id,i)=>id!==context.sellerIds[i]))) {
   throw invalid('Rule assignment sellers must match the pinned catalog.');
 }
}
module.exports={issue,issueManual,issueRule,issuePortfolio,assertAdmissionContext,requestIdentity};
