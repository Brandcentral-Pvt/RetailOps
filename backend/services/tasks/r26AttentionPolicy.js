'use strict';
const REMINDER_MINUTES=30;
const WORK=new Set(['ASSIGNED','ACCEPTED','IN_PROGRESS','REWORK','REJECTED']);
const REVIEW=new Set(['SUBMITTED','UNDER_REVIEW']);
const TIMING=new Set(['DUE_SOON','OVERDUE','SLA_ESCALATED']);
const phase=status=>WORK.has(status)?'WORK':REVIEW.has(status)?'REVIEW':'CLOSED';
function snapshot(row,definition,at=new Date()){
 const stage=phase(row.Status),due=row.DueDate==null?null:new Date(row.DueDate);
 const valid=due!==null&&Number.isFinite(due.getTime()),remaining=valid?due.getTime()-new Date(at).getTime():null;
 const delay=definition?.policy?.escalation?.afterMinutes;
 return {stage,state:stage==='CLOSED'?'CLOSED':!valid?'NO_DEADLINE':remaining<=0?'OVERDUE':remaining<=REMINDER_MINUTES*60000?'DUE_SOON':'ON_TRACK',
  dueAtUtc:valid?due.toISOString():null,reminderMinutes:REMINDER_MINUTES,
  escalationAfterMinutes:Number.isSafeInteger(delay)&&delay>=1&&delay<=525600?delay:null,
  systemFirst:definition?.policy?.review?.mode==='SYSTEM_FIRST'};
}
function timing(row,definition,openedAt,at=new Date()){
 const s=snapshot(row,definition,at);
 if(s.stage==='CLOSED'||!s.dueAtUtc)return [];
 const result=s.state==='DUE_SOON'?['DUE_SOON']:s.state==='OVERDUE'?['OVERDUE']:[];
 const anchor=Math.max(Date.parse(s.dueAtUtc),new Date(openedAt).getTime());
 if(s.state==='OVERDUE'&&s.escalationAfterMinutes!==null&&new Date(at).getTime()-anchor>=s.escalationAfterMinutes*60000)result.push('SLA_ESCALATED');
 return result;
}
function stillRelevant(event,row){
 if(event.AssignmentRevision!==row.CurrentAssignmentRevision||event.AssigneeId!==row.AssignedTo||event.ReviewerId!==row.ReviewerId)return false;
 if(TIMING.has(event.Kind))return event.CycleRevision===row.CurrentCycleRevision&&phase(row.Status)!=='CLOSED';
 if(event.Audience==='SUPERVISOR')return ['SUBMITTED','UNDER_REVIEW','APPROVED','REWORK'].includes(row.Status);
 return true;
}
function label(kind,stage,systemFirst){
 switch(kind){
  case 'ASSIGNED':return 'New task assigned';
  case 'REASSIGNED':return 'Task reassigned to you';
  case 'SUBMITTED':return systemFirst?'Work submitted; verification is separate':'Work submitted for review';
  case 'REWORK':return 'Task returned for rework';
  case 'REJECTED':return 'Task rejected; review the required changes';
  case 'APPROVED':return 'Task work approved';
  case 'CANCELLED':return 'Task cancelled';
  case 'DUE_SOON':return stage==='REVIEW'?'Task deadline approaching; review pending':'Task due soon';
  case 'OVERDUE':return stage==='REVIEW'?'Overall task deadline passed; review pending':'Task overdue';
  case 'SLA_ESCALATED':return stage==='REVIEW'?'Pending review escalated':'Overdue task escalated';
  default:return 'Task update';
 }
}
module.exports={REMINDER_MINUTES,WORK,REVIEW,TIMING,phase,snapshot,timing,stillRelevant,label};
