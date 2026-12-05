// A suggested, editable starting point. Nothing is saved or assigned until
// the authenticated manager explicitly saves, publishes and approves work.
export function dailyOperationsStarter(ownerId,{scope='SELLER',calendarId=null,timeZone=null}={}){
 if(typeof ownerId!=='string'||!/^[A-Za-z0-9_-]{1,50}$/.test(ownerId)||!['SELLER','TEAM'].includes(scope))throw Error('Current manager and a valid scope are required.');
 const activities=[
  {key:'CHECK_WORK',title:'Check the assigned work',instructions:'Review the current records for the assigned scope. Record the source and what was actually observed.',required:true,outputKind:'TEXT',dependsOn:[]},
  {key:'RECORD_ISSUES',title:'Record exceptions and action',instructions:'Record any issue, action taken and the next owner. If no issue is found, state what was checked. Do not claim an unverified fix.',required:true,outputKind:'TEXT',dependsOn:['CHECK_WORK']},
  {key:'FINAL_CHECK',title:'Confirm the work is ready for review',instructions:'Check that the results and supporting proof are complete. An independent supervisor will decide whether to accept the work.',required:true,outputKind:'BOOLEAN',dependsOn:['RECORD_ISSUES']}
 ];
 return {schemaVersion:1,profileKey:'MANAGEMENT_REQUEST',activityExecution:'GUIDED_V1',
  name:scope==='TEAM'?'Daily internal operations check':'Daily seller operations check',
  description:'Review the assigned operations records, document exceptions and next actions, and attach supporting proof before supervisor review.',
  source:null,priority:'P3',activities,policy:{
   assignment:{strategy:scope==='TEAM'?'MANAGER_ASSIGNMENT':'SELLER_OWNER',assigneeIds:null,ownerId},
   schedule:{frequency:'MANUAL',calendarId,timeZone},
   deadlines:{workingMinutes:60},
   sources:{mode:'MANUAL',allowedSourceKeys:['MANUAL'],minimumCoveragePct:0},
   evidence:{requiredKinds:['FILE'],minimumCount:1},
   completion:{mode:'DELIVERABLES',requiredOutputKeys:activities.map(a=>a.key),criteria:'All required activity results are recorded, exceptions and next actions are documented, and supporting proof is ready for independent supervisor review.'},
   review:{mode:'HUMAN',routing:'SUPERVISOR'},
   escalation:{ownerId,afterMinutes:60}
  }};
}
export function reusableTemplate(record){
 const d=record?.definition,p=d?.policy;
 if(!record?.id||!record?.templateId||record.status!=='PUBLISHED'||record.retiredAt||d?.oneOff===true||p?.schedule?.frequency!=='MANUAL'||!record.readiness?.policyComplete)return null;
 const scope=p.review?.routing==='SUPERVISOR'&&p.assignment?.strategy==='MANAGER_ASSIGNMENT'?'TEAM':'SELLER';
 return {id:record.id,templateId:record.templateId,profileKey:d.profileKey,version:record.version,name:d.name,priority:d.priority,
  description:d.description,criteria:p.completion?.criteria,minimumEvidence:p.evidence?.minimumCount||0,activities:d.activities?.length||0,scope,dynamicRouting:p.review?.routing==='SUPERVISOR'};
}
export function managementDefaults(template){
 return {category:'GENERAL',objective:template?.description||'',successCriteria:template?.criteria||'',deliverableKind:'TEXT',deliverableLabel:'Work summary',minimumEvidence:template?.minimumEvidence||0};
}
export function scheduleLocation(template){
 if(!template?.templateId||!template?.id)throw Error('Choose the exact saved template version.');
 return '/tasks/schedules?'+new URLSearchParams({new:'1',template:template.templateId,version:template.id}).toString();
}
export function scheduleSelection(params){
 const templateId=params.get('template'),id=params.get('version');
 const valid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,50}$/.test(v);
 return params.get('new')==='1'&&valid(templateId)&&valid(id)?{templateId,id,name:'Selected published template',version:'',profileKey:'MANAGEMENT_REQUEST'}:null;
}
