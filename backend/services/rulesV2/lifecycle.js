'use strict';
const {createHash}=require('node:crypto');
const {normalize,id,invalid}=require('./contract');
const conflict=message=>Object.assign(new Error(message),{status:409,code:'RULES_CONFLICT'});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function command(raw,kind){
 const keys=['requestId','expectedRevision',...(kind==='CREATE'||kind==='SAVE'?['config']:[])];
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!keys.includes(k)))throw invalid('Unsupported lifecycle command.');
 if(!Number.isSafeInteger(raw.expectedRevision)||raw.expectedRevision<0||raw.expectedRevision>=2147483647)throw invalid('Invalid expected revision.');
 if(kind==='CREATE'&&raw.expectedRevision!==0)throw invalid('New rules require revision zero.');
 return {requestId:id(raw.requestId),expectedRevision:raw.expectedRevision,...(keys.includes('config')?{config:normalize(raw.config)}:{})};
}
function transition(row,kind,expected){
 if(row.Revision!==expected)throw conflict('Rule changed. Reload before continuing.');
 if(row.Revision>=2147483646)throw conflict('Rule revision limit reached.');
 const next={state:row.State,revision:row.Revision+1,draftVersion:row.DraftVersion,publishedVersion:row.PublishedVersion};
 switch(kind){
 case 'SAVE':if(row.DraftVersion>=2147483646)throw conflict('Rule version limit reached.');next.draftVersion++;break;
 case 'PUBLISH':
  if(row.PublishedVersion===row.DraftVersion)throw conflict('This version is already published.');
  next.publishedVersion=row.DraftVersion;next.state='PAUSED';break;
 case 'ACTIVATE':
  if(row.State!=='PAUSED'||row.DraftVersion!==row.PublishedVersion)throw conflict('Publish the latest draft before activation.');
  next.state='ACTIVE';break;
 case 'PAUSE':if(row.State!=='ACTIVE')throw conflict('Only active rules can be paused.');next.state='PAUSED';break;
 default:throw invalid('Unsupported lifecycle operation.');
 }
 return next;
}
function decode(row){
 try{const config=normalize(JSON.parse(row.ConfigJson));if(hash(config)!==row.ConfigHash||config.name!==row.Name)throw Error('hash');return config;}
 catch{throw Object.assign(new Error('Stored rule version integrity check failed.'),{status:503,code:'RULES_INTEGRITY'});}
}
module.exports={command,transition,decode,hash,conflict};
