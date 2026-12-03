import {test,expect} from '@playwright/test';
const actors={
 employee:{Id:'worker',_id:'worker',firstName:'Brand',lastName:'Manager',
   role:{name:'brand_manager'},permissions:['tasks_view','tasks_execute']},
 review:{Id:'reviewer',_id:'reviewer',firstName:'Line',lastName:'Reviewer',
   role:{name:'operations_manager'},permissions:['tasks_view','tasks_approve']},
 management:{Id:'admin',_id:'admin',firstName:'Operations',lastName:'Admin',
   role:{name:'super_admin'},permissions:[
     'tasks_view','tasks_execute','tasks_manage','tasks_approve']}
};
const cases='SUPPORT_CASES',seller='SELLER_COMMUNICATION';
const task=profile=>({id:'task-r8',title:profile===cases?
   'DLY-007 Support Case Follow-ups':'DLY-008 Seller Query Response',
 status:'ASSIGNED',revision:1,versionId:profile===cases?'v8case':'v8seller',
 assignedTo:'worker',reviewerId:'reviewer',
 dueAtUtc:new Date(Date.now()+6*3600000).toISOString()});
const dateLocal=minutes=>new Date(Date.now()+minutes*60000).toISOString().slice(0,16);
async function setup(page,{profile=cases,mode='employee',enabled=true,
 templateStatus='PUBLISHED'}={}){
 const actor=actors[mode];
 const state={
   task:task(profile),items:[],events:[],caseId:'case-r8',
   conversationId:'conversation-r8',submission:null,reviews:[],calls:[],
   caseData:null,conversation:null
 };
 await page.addInitScript(user=>{
   localStorage.setItem('authToken','r8-fixture-token');
   localStorage.setItem('user',JSON.stringify(user));
   localStorage.setItem('retailops_onboarding_complete','true');
   sessionStorage.setItem('landing.myday','1');
 },actor);
 await page.route('**/socket.io/**',route=>route.abort());
 await page.route('**/api/**',route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname,method=req.method();
   const body=method==='GET'?null:req.postDataJSON();
   state.calls.push({path:p,method,body,url:u.search});
   const send=(value,http=200)=>route.fulfill({status:http,contentType:'application/json',
     body:JSON.stringify({success:http<400,data:value})});
   if(p==='/api/auth/me')return send(actor);
   if(p==='/api/pems/r8/coordination/status')return send({
     enabled,profiles:[cases,seller],integratedMessageDeliveryAvailable:false,
     businessResolutionCertified:false});
   if(p==='/api/pems/r8/coordination/tasks'&&method==='GET')
     return send({tasks:state.task.status==='SUBMITTED'||mode!=='review'?
       [state.task]:[],pagination:{page:1,limit:25,hasMore:false}});
   if(p==='/api/pems/r8/coordination/tasks/task-r8'&&method==='GET')
     return send({task:state.task,profileKey:profile,
       sellers:[{id:'s1',marketplace:'amazon.in'}],
       policy:{clockMode:'ELAPSED_UTC',
         approvedSourceKeys:['MANUAL_PORTAL','MANUAL_CONTACT','EXTERNAL_RECEIPT'],
         responseTargetsMinutes:profile===cases?null:{WHATSAPP:120,PHONE:15,EMAIL:1440}},
       items:state.items,pagination:{page:1,limit:50,total:state.items.length},
       submission:state.submission,reviews:state.reviews,
       integratedDelivery:false,businessResolved:false});
   if(p==='/api/pems/r8/coordination/tasks/task-r8/submission')
     return send({taskId:'task-r8',profileKey:profile,complete:!!state.submission,
       submission:state.submission,rows:state.items.map(x=>({...x,bindingId:x.bindingId})),
       businessResolved:false,deliveryConfirmed:false});
   if(p==='/api/pems/r8/coordination/tasks/task-r8/commands'&&method==='POST'){
     const changes={ACCEPT:'ACCEPTED',START:'IN_PROGRESS',
       RESTART_REWORK:'IN_PROGRESS',SUBMIT:'SUBMITTED'};
     state.task={...state.task,status:changes[body.action],
       revision:state.task.revision+1};
     if(body.action==='SUBMIT')state.submission={
       id:'submitted1',revision:state.task.revision,
       snapshotHash:'a'.repeat(64)};
     return send({taskId:'task-r8',status:state.task.status,
       revision:state.task.revision,submissionId:state.submission?.id,
       deliveryConfirmed:false,businessResolved:false});
   }
   if(p==='/api/pems/r8/coordination/tasks/task-r8/find-existing')
     return send({kind:u.searchParams.get('kind'),
       found:Boolean(state.caseData&&
         u.searchParams.get('externalCaseId')===state.caseData.externalCaseId),
       record:state.caseData?{
         id:state.caseId,externalId:state.caseData.externalCaseId,
         ownerId:'worker',status:state.items[0]?.caseStatus||'OPEN'
       }:null,reuseRequiresCurrentOwner:true,verifiedExternalDelivery:false});
   if(p==='/api/pems/r8/coordination/tasks/task-r8/cases'&&method==='POST'){
     state.caseData=body.caseData;
     state.items=[{bindingId:'binding-r8',kind:'CASE',
       sellerId:'s1',marketplace:'amazon.in',caseId:state.caseId,
       externalCaseId:body.caseData.externalCaseId,provider:'AMAZON',
       providerAccountId:body.caseData.providerAccountId,
       caseSubject:body.caseData.subject,caseCategory:body.caseData.category,
       caseStatus:'OPEN',caseOwnerId:'worker',
       caseNextAction:body.caseData.nextAction,
       caseNextFollowUpAtUtc:body.caseData.nextFollowUpAtUtc,
       caseReportedAtUtc:body.caseData.reportedAtUtc}];
     state.events=[{id:'event-created',type:'CREATED',sourceKey:'MANUAL_PORTAL',
       note:body.caseData.description,eventAtUtc:body.caseData.reportedAtUtc,
       recordedAtUtc:new Date().toISOString(),actorId:'worker'}];
     state.task.revision++;
     return send({caseId:state.caseId,revision:state.task.revision,
       existing:false,externalCaseCreated:false});
   }
   if(p==='/api/pems/r8/coordination/tasks/task-r8/cases/case-r8/timeline')
     return send({case:{id:state.caseId,
       subject:state.caseData?.subject||'Provider case',status:state.items[0]?.caseStatus||'OPEN',
       nextAction:state.items[0]?.caseNextAction,
       underlyingIssueResolved:false},
       events:state.events,linkedIssues:[],
       pagination:{page:1,limit:50,total:state.events.length},
       externalDeliveryConfirmed:false});
   if(p==='/api/pems/r8/coordination/tasks/task-r8/cases/case-r8/events'&&method==='POST'){
     const e=body.event;
     state.items=state.items.map(x=>({...x,
       caseStatus:e.eventType==='PROVIDER_CLOSED_REPORTED'?
         'PROVIDER_CLOSED_UNVERIFIED':x.caseStatus,
       caseNextAction:e.nextAction,caseNextFollowUpAtUtc:e.nextFollowUpAtUtc}));
     state.events.unshift({id:'event2',type:e.eventType,sourceKey:e.sourceKey,
       note:e.note,eventAtUtc:e.eventAtUtc,
       recordedAtUtc:new Date().toISOString(),externalReceipt:e.externalReceipt,
       actorId:'worker'});
     state.task.revision++;
     return send({state:state.items[0].caseStatus,
       taskRevision:state.task.revision,
       businessIssueVerified:false,externalActionDispatched:false});
   }
   if(p==='/api/pems/r8/coordination/tasks/task-r8/conversations'&&method==='POST'){
     state.conversation=body.conversation;
     const received=body.conversation.receivedAtUtc,
       due=new Date(Date.parse(received)+120*60000).toISOString();
     state.items=[{bindingId:'thread-binding',kind:'CONVERSATION',
       sellerId:'s1',marketplace:'amazon.in',conversationId:state.conversationId,
       externalThreadId:body.conversation.externalThreadId,
       sourceAccountId:body.conversation.sourceAccountId,channel:'WHATSAPP',
       threadCategory:body.conversation.category,
       threadSubject:body.conversation.subject,
       contactLabel:body.conversation.contactLabel,threadOwnerId:'worker',
       threadStatus:'OPEN',threadNextAction:body.conversation.nextAction,
       threadNextFollowUpAtUtc:body.conversation.nextFollowUpAtUtc,
       receivedAtUtc:received,responseDueAtUtc:due,
       firstResponseAtUtc:null,response:{
         state:'WAITING_RESPONSE',responseMet:null,deliveryConfirmed:false,
         resolutionConfirmed:false}}];
     state.events=[{id:'event-received',type:'RECEIVED',
       sourceKey:'MANUAL_CONTACT',note:body.conversation.subject,
       eventAtUtc:received,recordedAtUtc:new Date().toISOString(),
       actorId:'worker'}];
     state.task.revision++;
     return send({conversationId:state.conversationId,revision:state.task.revision,
       delivered:false,responseDueAtUtc:due});
   }
   if(p==='/api/pems/r8/coordination/tasks/task-r8/conversations/conversation-r8/timeline')
     return send({conversation:{id:state.conversationId,
       subject:state.conversation?.subject||'Seller reply',status:state.items[0]?.threadStatus||'OPEN',
       receivedAtUtc:state.items[0]?.receivedAtUtc,
       responseDueAtUtc:state.items[0]?.responseDueAtUtc,
       response:state.items[0]?.response||{state:'WAITING_RESPONSE'},
       deliveryConfirmed:false,underlyingIssueResolved:false},
       events:state.events,pagination:{page:1,limit:50,total:state.events.length}});
   if(p==='/api/pems/r8/coordination/tasks/task-r8/conversations/conversation-r8/events'&&method==='POST'){
     const e=body.event;
     state.items=state.items.map(x=>({...x,threadStatus:'RESPONDED',
       firstResponseAtUtc:e.eventAtUtc,response:{
         state:'RESPONDED_ON_TIME',responseMet:true,
         deliveryConfirmed:false,resolutionConfirmed:false}}));
     state.events.unshift({id:'response-event',type:e.eventType,
       sourceKey:e.sourceKey,note:e.note,eventAtUtc:e.eventAtUtc,
       recordedAtUtc:new Date().toISOString(),actorId:'worker'});
     state.task.revision++;
     return send({status:'RESPONDED',taskRevision:state.task.revision,
       response:{state:'RESPONDED_ON_TIME',deliveryConfirmed:false},
       underlyingBusinessResolved:false});
   }
   if(p==='/api/pems/r8/coordination/tasks/task-r8/reviews'&&method==='POST'){
     state.task={...state.task,status:body.decision==='APPROVE_WORK'?
       'APPROVED':'REWORK',revision:state.task.revision+1};
     state.reviews.push({id:'review1',decision:body.decision,
       feedback:body.feedback,createdAtUtc:new Date().toISOString()});
     return send({status:state.task.status,revision:state.task.revision,
       businessResolved:false,deliveryConfirmed:false});
   }
   if(p==='/api/pems/core/versions')return send({versions:[{
     id:profile===cases?'v8case':'v8seller',
     templateId:'t8',name:profile===cases?'DLY-007 reviewed cases':'DLY-008 reviewed channels',
     version:1,profileKey:profile,status:templateStatus,revision:0,
     readiness:{policyComplete:true}
   }]});
   if(p.startsWith('/api/pems/core/templates/t8/versions/'))return send({
     definition:{policy:{assignment:{assigneeIds:['worker']},
       review:{reviewerId:'reviewer'}}}
   });
   if(p.startsWith('/api/pems/r8/coordination/templates/')&&method==='GET')
     return send({config:profile===cases?{
       clockMode:'ELAPSED_UTC',approvedSourceKeys:['MANUAL_PORTAL'],
       responseTargetsMinutes:null}:{
       clockMode:'ELAPSED_UTC',approvedSourceKeys:['MANUAL_CONTACT'],
       responseTargetsMinutes:{WHATSAPP:120,PHONE:15,EMAIL:1440}
     }});
   if(p.startsWith('/api/pems/r8/coordination/templates/')&&method==='POST')
     return send({status:'PUBLISHED',profileKey:profile});
   if(p==='/api/pems/r8/coordination/assignments'&&method==='POST')
     return send({id:'task-r8',status:'ASSIGNED',revision:1});
   if(p==='/api/pems/core/options')return send({users:[
     {id:'worker',name:'Assigned brand manager',canExecute:true},
     {id:'reviewer',name:'Independent reviewer',canReview:true}
   ]});
   if(p==='/api/pems/sellers')return send({sellers:[
     {Id:'s1',Name:'Seller one',Marketplace:'amazon.in'}
   ]});
   if(p==='/api/pems/r4/status')return send({enabled:false});
   if(p==='/api/pems/r5/buy-box/status')return send({enabled:false});
   if(p==='/api/pems/r6/oos-work/status')return send({enabled:false});
   if(p==='/api/pems/r7/asp/status')return send({enabled:false});
   return send([]);
 });
 return state;
}
