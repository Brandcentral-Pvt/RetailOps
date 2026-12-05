'use strict';
const {invalid,forbidden}=require('./corePersistence');
const operations=require('./r14OperationsPolicy');
const {grant}=require('./currentAccess');
const MAX_TASKS=5000,MAX_DAYS=92,DAY=86400000,IST=330*60000;
const GROUPS=['workflow','employee','seller','team'];
const STATES=['ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK','REJECTED','APPROVED','COMPLETED','CANCELLED','RETIRED'];
const OPEN=new Set(['ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK','REJECTED']);
const APPROVE=new Set(['APPROVE','APPROVE_WORK']),RETURN=new Set(['REWORK','RETURN_REWORK']);
function dayKey(date){return new Date(new Date(date).getTime()+IST).toISOString().slice(0,10);}
function calendarDay(value){
 if(typeof value!=='string'||!/^(20\d\d|2100)-\d\d-\d\d$/.test(value))throw invalid('Use a date in YYYY-MM-DD format.');
 const d=new Date(value+'T00:00:00.000Z');
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)throw invalid('Choose a valid calendar date.');
 return d.getTime();
}
function input(raw,now=new Date()){
 const fields=['mode','from','to','profile','groupBy','page','limit'];
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!fields.includes(k)))throw invalid('Unexpected task performance filter.');
 const today=dayKey(now),defaultFrom=new Date(calendarDay(today)-29*DAY).toISOString().slice(0,10);
 const from=raw.from??defaultFrom,to=raw.to??today,begin=calendarDay(from),end=calendarDay(to);
 if(end<begin||(end-begin)/DAY+1>MAX_DAYS)throw invalid('Choose a date range of 1 to 92 calendar days.');
 const groupBy=raw.groupBy??'workflow';
 if(!GROUPS.includes(groupBy))throw invalid('Choose a supported report breakdown.');
 const f=operations.viewInput({mode:raw.mode,profile:raw.profile,page:raw.page,limit:raw.limit});
 return {...f,groupBy,from,to,beginUtc:new Date(begin-IST),endUtc:new Date(end+DAY-IST)};
}
function authorize(user,f,security,exporting=false){
 operations.viewMode(user,f.mode,security);
 if(exporting&&(f.mode!=='management'||!grant(user,'tasks_manage')))throw forbidden();
 if(f.profile!=='ALL'&&!operations.admittedProfiles(user).some(p=>p.profileKey===f.profile))throw forbidden();
}
const counters=()=>({total:0,assigned:0,open:0,awaitingReview:0,approvedStatus:0,humanApproved:0,completedStatus:0,overdue:0,rework:0,cancelled:0,other:0,submitted:0,timedSubmissions:0,onTime:0,late:0,missingDeadline:0,missingSubmission:0,missingApproval:0,reviewed:0,returned:0,resubmitted:0,firstPassApproved:0,reviewSeconds:0,reviewSamples:0});
const millis=value=>value==null?NaN:new Date(value).getTime();
function add(c,row,now){
 const state=row.status,at=now.getTime(),due=millis(row.dueAtUtc);
 c.total++;if(row.assignedTo)c.assigned++;
 if(OPEN.has(state))c.open++;
 if(['SUBMITTED','UNDER_REVIEW'].includes(state))c.awaitingReview++;
 if(state==='APPROVED')c.approvedStatus++;
 if(state==='COMPLETED')c.completedStatus++;
 if(state==='REWORK'||state==='REJECTED')c.rework++;
 if(state==='CANCELLED')c.cancelled++;
 if(!STATES.includes(state)||state==='RETIRED')c.other++;
 if(OPEN.has(state)&&Number.isFinite(due)&&due<at)c.overdue++;
 const submitted=millis(row.submittedAtUtc),reviewed=millis(row.reviewedAtUtc);
 const validSubmission=Boolean(row.submissionId&&row.assignedTo&&row.submittedBy===row.assignedTo&&Number.isFinite(submitted)&&submitted<=at&&Number.isSafeInteger(Number(row.submissionCount))&&Number(row.submissionCount)>0);
 if(validSubmission){
  c.submitted++;
  if(Number(row.submissionCount)>1)c.resubmitted++;
  if(Number.isFinite(due)){c.timedSubmissions++;if(submitted<=due)c.onTime++;else c.late++;}
  else c.missingDeadline++;
 }else if(['SUBMITTED','UNDER_REVIEW','APPROVED','REWORK','REJECTED'].includes(state))c.missingSubmission++;
 const validReview=validSubmission&&row.reviewerId&&row.reviewerId!==row.assignedTo&&row.reviewedBy===row.reviewerId&&
   Number(row.reviewCount)===1&&Number.isFinite(reviewed)&&reviewed>=submitted&&reviewed<=at&&(APPROVE.has(row.decision)||RETURN.has(row.decision));
 if(validReview){
  c.reviewed++;c.reviewSamples++;c.reviewSeconds+=(reviewed-submitted)/1000;
  if(RETURN.has(row.decision))c.returned++;
  if(state==='APPROVED'&&APPROVE.has(row.decision)){c.humanApproved++;if(Number(row.submissionCount)===1)c.firstPassApproved++;}
 }
 if(state==='APPROVED'&&!(validReview&&APPROVE.has(row.decision)))c.missingApproval++;
}
const percent=(n,d)=>d?Math.round(n/d*1000)/10:null;
function finish(c){
 const {reviewSeconds,...data}=c;
 return {...data,onTimePct:percent(c.onTime,c.timedSubmissions),firstPassPct:percent(c.firstPassApproved,c.humanApproved),
  avgReviewMinutes:c.reviewSamples?Math.round(reviewSeconds/c.reviewSamples/6)/10:null};
}
function build(rows,memberships,f,now){
 if(!Array.isArray(rows)||rows.length>MAX_TASKS||!Array.isArray(memberships)||memberships.length>MAX_TASKS*20)throw invalid('Too many task occurrences; narrow the date range or workflow.');
 const totals=counters(),days=new Map(),groups=new Map(),links=new Map(),seen=new Set();
 for(let n=calendarDay(f.from),end=calendarDay(f.to);n<=end;n+=DAY)days.set(new Date(n).toISOString().slice(0,10),counters());
 for(const m of memberships){
  if(!links.has(m.taskId))links.set(m.taskId,new Map());
  links.get(m.taskId).set(m.kind+':'+m.groupId,{key:m.kind+':'+m.groupId,id:m.groupId,label:m.label||m.groupId});
 }
 for(const row of rows){
  if(seen.has(row.id))throw new Error('Duplicate task occurrence in scoped report.');
  seen.add(row.id);const key=dayKey(row.occurrenceAtUtc);
  if(!days.has(key))throw new Error('Task occurrence outside scoped date range.');
  add(totals,row,now);add(days.get(key),row,now);
  let targets;
  if(f.groupBy==='workflow'){const p=operations.profiles.find(x=>x.profileKey===row.profileKey);if(!p)throw new Error('Unknown canonical profile.');targets=[{key:'workflow:'+p.profileKey,id:p.profileKey,label:p.label}];}
  else if(f.groupBy==='employee')targets=[{key:row.assignedTo?'employee:'+row.assignedTo:'unassigned',id:row.assignedTo||null,label:row.assigneeName||row.assignedTo||'Unassigned'}];
  else{
   targets=[...(links.get(row.id)?.values()||[])];
   if(!targets.length)targets=[{key:f.groupBy==='seller'?'internal':'sellerScoped',id:null,label:f.groupBy==='seller'?'Internal team tasks':'Seller-scoped tasks'}];
  }
  for(const target of targets){
   if(!groups.has(target.key))groups.set(target.key,{...target,counts:counters()});
   add(groups.get(target.key).counts,row,now);
  }
 }
 const items=[...groups.values()].map(({counts,...g})=>({...g,...finish(counts)})).sort((a,b)=>b.total-a.total||a.key.localeCompare(b.key));
 return {asOfUtc:now.toISOString(),period:{from:f.from,to:f.to,timeZone:'Asia/Kolkata',basis:'CANONICAL_OCCURRENCE_UTC'},mode:f.mode,profile:f.profile,groupBy:f.groupBy,
  totals:finish(totals),daily:[...days].map(([date,c])=>({date,...finish(c)})),
  groups:items.slice((f.page-1)*f.limit,f.page*f.limit),pagination:{page:f.page,limit:f.limit,total:items.length},
  semantics:{cohort:'Canonical task occurrences in the selected IST date range, evaluated using current authorization and current state. Not a historical as-of snapshot.',approval:'Human approval requires the latest sealed submission and its matching independent decision. Marketplace recovery and delivery are not inferred.',sla:'On-time submission compares the latest sealed submission against the currently recorded task deadline. Only receipts with a deadline are in the denominator.',quality:'First-pass acceptance is approval of a task with exactly one sealed submission. Review time is elapsed calendar time from the latest submission to its matched decision.',sellerGroupsNonAdditive:f.groupBy==='seller'},
  // The full aggregate is internal to the request; the HTTP overview strips it.
  allGroups:items};
}
function csv(report){
 const fields=['total','assigned','open','awaitingReview','humanApproved','approvedStatus','completedStatus','overdue','rework','cancelled','other','submitted','timedSubmissions','onTime','late','onTimePct','reviewed','returned','resubmitted','firstPassApproved','firstPassPct','reviewSamples','avgReviewMinutes','missingSubmission','missingApproval','missingDeadline'];
 const cell=v=>{let s=String(v??'');if(/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 const context=[report.period.from,report.period.to,report.period.timeZone,report.asOfUtc,report.mode,report.profile,report.groupBy];
 const header=['From','To','Timezone','Snapshot UTC','Scope','Workflow filter','Breakdown','Group ID','Group',...fields];
 const row=g=>[...context,g.id??'',g.label,...fields.map(k=>g[k])];
 return [header,row({id:null,label:'Unique task total',...report.totals}),...report.allGroups.map(row)].map(r=>r.map(cell).join(',')).join('\r\n');
}
module.exports={MAX_TASKS,MAX_DAYS,GROUPS,dayKey,input,authorize,build,csv};
