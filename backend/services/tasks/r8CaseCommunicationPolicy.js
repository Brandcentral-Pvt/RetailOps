'use strict';
// DLY-007 / DLY-008: explicitly reviewed communication clocks and truthful
// external evidence. Manual logging is not a delivery receipt or resolution.
const {createHash}=require('node:crypto');
const err=message=>Object.assign(new Error(message),{code:'TASKS_R8_INVALID',status:400});
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(v));
function exact(v,keys,name='input'){
 if(!plain(v)||Object.keys(v).some(k=>!keys.includes(k)||
   v[k]===undefined))throw err('Unsupported '+name+' fields.');
 return v;
}
const text=(v,name,{min=1,max=200}={})=>{
 if(typeof v!=='string'||v.trim().length<min||v.length>max||
   /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))throw err('Invalid '+name+'.');
 return v.trim();
};
const id=(v,name='identity')=>{
 const s=text(v,name,{max:50});
 if(!/^[A-Za-z0-9_-]+$/.test(s))throw err('Invalid '+name+'.');
 return s;
};
const iso=value=>{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
   throw err('An explicit UTC timestamp ending in Z is required.');
 const n=Date.parse(value);
 if(!Number.isFinite(n)||new Date(n).toISOString().slice(0,19)!==value.slice(0,19))
   throw err('Invalid UTC timestamp.');
 return new Date(n).toISOString();
};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const CHANNELS=Object.freeze(['WHATSAPP','PHONE','EMAIL','MEETING']);
const CATEGORIES=Object.freeze(['BUY_BOX','OOS','PRICING','PO','PAYMENT','ADVERTISING',
  'ORDER','LISTING','OTHER']);
const CASE_EVENTS=Object.freeze(['REPLY_LOGGED','FOLLOWUP_UPDATED',
  'ESCALATED','REOPEN_REQUESTED','PROVIDER_CLOSED_REPORTED','FINAL_DISPOSITION']);
const THREAD_EVENTS=Object.freeze(['RESPONSE_RECORDED','SELLER_ACKNOWLEDGED',
  'CALL_SUMMARY','COMMITMENT','MEETING_SCHEDULED','FOLLOWUP_UPDATED',
  'ESCALATED','CLOSED_WITH_REASON']);
const CASE_STATES=Object.freeze(['OPEN','ESCALATED','REOPEN_REQUESTED',
  'PROVIDER_CLOSED_UNVERIFIED','FINAL_DISPOSITION_RECORDED']);
const THREAD_STATES=Object.freeze(['OPEN','RESPONDED','ESCALATED','CLOSED_WITH_REASON']);
const SOURCE_KEYS=Object.freeze(['MANUAL_PORTAL','EXTERNAL_RECEIPT','MANUAL_CONTACT']);
const PROFILE_KEYS=Object.freeze(['SUPPORT_CASES','SELLER_COMMUNICATION']);
function config(input,profileKey){
 exact(input,['clockMode','responseTargetsMinutes','meetingMode',
   'fallbackQueue','approvedSourceKeys','requiresNextAction'],'R8 policy');
 if(!PROFILE_KEYS.includes(profileKey)||input.clockMode!=='ELAPSED_UTC'||
   input.meetingMode!=='EXPLICIT_MEETING_TIME'||input.requiresNextAction!==true)
   throw err('R8 needs explicitly elapsed response time, meeting time and next action.');
 if(!Array.isArray(input.approvedSourceKeys)||!input.approvedSourceKeys.length||
   input.approvedSourceKeys.length>3||
   input.approvedSourceKeys.some(x=>!SOURCE_KEYS.includes(x))||
   new Set(input.approvedSourceKeys).size!==input.approvedSourceKeys.length)
   throw err('R8 documented sources must be explicitly approved.');
 const sourceKeys=[...input.approvedSourceKeys].sort();
 if(profileKey==='SUPPORT_CASES'&&!sourceKeys.includes('MANUAL_PORTAL'))
   throw err('Registering a documented external case requires reviewed MANUAL_PORTAL source.');
 const fallbackQueue=id(input.fallbackQueue,'fallback escalation queue');
 if(profileKey==='SELLER_COMMUNICATION'){
   exact(input.responseTargetsMinutes,['WHATSAPP','PHONE','EMAIL'],'approved channel clock');
   const targets={};
   for(const channel of ['WHATSAPP','PHONE','EMAIL']){
     const minutes=input.responseTargetsMinutes[channel];
     if(!Number.isInteger(minutes)||minutes<1||minutes>43200)
       throw err('A reviewed numeric response target is required for '+channel+'.');
     targets[channel]=minutes;
   }
   return {clockMode:'ELAPSED_UTC',meetingMode:'EXPLICIT_MEETING_TIME',
     responseTargetsMinutes:targets,approvedSourceKeys:sourceKeys,
     fallbackQueue,requiresNextAction:true};
 }
 if(input.responseTargetsMinutes!==null)
   throw err('Support case follow-up has no invented message-channel response SLA.');
 return {clockMode:'ELAPSED_UTC',meetingMode:'EXPLICIT_MEETING_TIME',
   responseTargetsMinutes:null,approvedSourceKeys:sourceKeys,
   fallbackQueue,requiresNextAction:true};
}
function caseInput(raw){
 exact(raw,['sellerId','marketplace','provider','providerAccountId','externalCaseId',
   'category','subject','description','ownerId','externalReceipt','reportedAtUtc',
   'nextAction','nextFollowUpAtUtc','linkedProfile','linkedTaskId','linkedItemId'],'case');
 if(!['AMAZON','FLIPKART','MYNTRA','AJIO','OTHER'].includes(raw.provider)||
   !CATEGORIES.includes(raw.category))throw err('Unsupported provider or case category.');
 return {
   sellerId:id(raw.sellerId),marketplace:text(raw.marketplace,'marketplace',{max:50}),
   provider:raw.provider,
   providerAccountId:text(raw.providerAccountId,'case provider account',{max:100}),
   externalCaseId:text(raw.externalCaseId,'external case ID',{max:120}),
   category:raw.category,subject:text(raw.subject,'support case subject',{min:5,max:250}),
   description:text(raw.description,'case issue summary',{min:12,max:2400}),
   ownerId:id(raw.ownerId),externalReceipt:text(raw.externalReceipt,
     'external provider receipt',{min:4,max:200}),
   reportedAtUtc:iso(raw.reportedAtUtc),nextAction:text(raw.nextAction,
     'next case action',{min:5,max:1200}),
   nextFollowUpAtUtc:iso(raw.nextFollowUpAtUtc),
   linkedProfile:raw.linkedProfile||null,
   linkedTaskId:raw.linkedTaskId? id(raw.linkedTaskId):null,
   linkedItemId:raw.linkedItemId?id(raw.linkedItemId):null
 };
}
function threadInput(raw){
 exact(raw,['sellerId','marketplace','sourceAccountId','externalThreadId',
   'contactLabel','channel','category','ownerId','subject','receivedAtUtc',
   'meetingAtUtc','nextAction','nextFollowUpAtUtc','sourceReceipt','sourceKey',
   'linkedProfile','linkedTaskId','linkedItemId'],'seller query');
 if(!CHANNELS.includes(raw.channel)||!CATEGORIES.includes(raw.category)||
   !SOURCE_KEYS.includes(raw.sourceKey))throw err('Invalid seller channel, category or source.');
 return {sellerId:id(raw.sellerId),marketplace:text(raw.marketplace,'marketplace',{max:50}),
   sourceAccountId:text(raw.sourceAccountId,'communication account',{max:100}),
   externalThreadId:text(raw.externalThreadId,'external conversation reference',{max:120}),
   contactLabel:text(raw.contactLabel,'verified seller contact label',{max:200}),
   channel:raw.channel,category:raw.category,
   ownerId:id(raw.ownerId),subject:text(raw.subject,'query subject',{min:5,max:250}),
   receivedAtUtc:iso(raw.receivedAtUtc),
   meetingAtUtc:raw.meetingAtUtc?iso(raw.meetingAtUtc):null,
   nextAction:text(raw.nextAction,'seller next action',{min:5,max:1200}),
   nextFollowUpAtUtc:iso(raw.nextFollowUpAtUtc),
   sourceReceipt:text(raw.sourceReceipt,'source receipt',{min:4,max:200}),
   sourceKey:raw.sourceKey,linkedProfile:raw.linkedProfile||null,
   linkedTaskId:raw.linkedTaskId?id(raw.linkedTaskId):null,
   linkedItemId:raw.linkedItemId?id(raw.linkedItemId):null
 };
}
function event(raw,kind){
 exact(raw,['eventType','eventAtUtc','note','sourceKey','externalReceipt',
   'nextAction','nextFollowUpAtUtc','businessVerified'],'event');
 const valid=kind==='CASE'?CASE_EVENTS:THREAD_EVENTS;
 if(!valid.includes(raw.eventType)||!SOURCE_KEYS.includes(raw.sourceKey)||
   raw.businessVerified!==false)throw err('Only truthful external event evidence can be recorded.');
 return {eventType:raw.eventType,eventAtUtc:iso(raw.eventAtUtc),
   note:text(raw.note,'event notes',{min:8,max:2000}),
   sourceKey:raw.sourceKey,
   externalReceipt:raw.externalReceipt?text(raw.externalReceipt,'external case or message receipt',
     {min:4,max:200}):null,
   nextAction:raw.nextAction?text(raw.nextAction,'next action',{min:5,max:1200}):null,
   nextFollowUpAtUtc:raw.nextFollowUpAtUtc?iso(raw.nextFollowUpAtUtc):null,
   businessVerified:false};
}
function due({profile,channel,receivedAtUtc,meetingAtUtc,config:rules}){
 const p=config(rules,profile);
 if(profile!=='SELLER_COMMUNICATION')throw err('Only seller inbound requests have response clocks.');
 const received=Date.parse(iso(receivedAtUtc));
 if(channel==='MEETING'){
   if(!meetingAtUtc)throw err('A meeting must have an explicit scheduled time.');
   const meeting=Date.parse(iso(meetingAtUtc));
   if(meeting<received)throw err('A scheduled meeting cannot precede the request.');
   return new Date(meeting).toISOString();
 }
 const minutes=p.responseTargetsMinutes[channel];
 if(!minutes)throw err('The channel has no reviewed response policy.');
 return new Date(received+minutes*60000).toISOString();
}
function responseState({receivedAtUtc,dueAtUtc,firstResponseAtUtc,nowUtc}){
 const received=Date.parse(iso(receivedAtUtc)),
   deadline=Date.parse(iso(dueAtUtc)),now=Date.parse(iso(nowUtc));
 if(deadline<received)throw err('Response target precedes inbound request.');
 if(firstResponseAtUtc){
   const at=Date.parse(iso(firstResponseAtUtc));
   if(at<received)throw err('Response cannot predate request.');
   return {state:at<=deadline?'RESPONDED_ON_TIME':'RESPONDED_LATE',
     responseMet:at<=deadline,deliveryConfirmed:false,resolutionConfirmed:false};
 }
 return {state:now>deadline?'OVERDUE_UNANSWERED':'WAITING_RESPONSE',
   responseMet:null,deliveryConfirmed:false,resolutionConfirmed:false};
}
module.exports={config,caseInput,threadInput,event,due,responseState,
  iso,hash,text,id,err,CHANNELS,CATEGORIES,CASE_EVENTS,THREAD_EVENTS,
  CASE_STATES,THREAD_STATES,SOURCE_KEYS,PROFILE_KEYS};
