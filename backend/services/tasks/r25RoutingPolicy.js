'use strict';
// Existing explicit versions retain identical serialized hashes. The opt-in
// supervisor route carries no fixed executor or reviewer IDs in a reusable SOP.
const dynamic=p=>p?.review?.routing==='SUPERVISOR';
const internal=p=>dynamic(p)&&p?.assignment?.strategy==='MANAGER_ASSIGNMENT';
function valid(p){
 if(dynamic(p))return ['SELLER_OWNER','MANAGER_ASSIGNMENT'].includes(p.assignment?.strategy)&&
  !(p.assignment?.assigneeIds?.length)&&!p.review?.reviewerId&&['HUMAN','SYSTEM_FIRST'].includes(p.review?.mode);
 return p?.assignment?.strategy==='EXPLICIT'&&Boolean(p.assignment?.assigneeIds?.length)&&Boolean(p.review?.reviewerId);
}
function matches(p,worker,reviewer,teamId=null){
 if(!valid(p)||!worker||!reviewer||worker===reviewer)return false;
 if(dynamic(p))return internal(p)===Boolean(teamId);
 return !teamId&&p.assignment.assigneeIds.includes(worker)&&p.review.reviewerId===reviewer;
}
module.exports={dynamic,internal,valid,matches};
