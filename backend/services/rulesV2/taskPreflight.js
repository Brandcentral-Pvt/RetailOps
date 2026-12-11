'use strict';
// Read-only, on demand. Reuse the writer's policy functions, but never claim a
// run, sample catalog records, reserve a route, or assert a future write will pass.
function makePreflight({readDb,authorize,loadRule,portfolio,ready,admissionState,prepare,selectedRouting,selectedBuyBox,planAssigned,alertReady,dispatchEnabled,binding,calendar}){
  return ({actorId,ruleId})=>readDb.transaction(async tx=>{
    const user=await authorize(tx,actorId,true),rule=await loadRule(tx,user,ruleId,false,true);
    const published=rule.published,checks=[];
    const add=(area,state,action)=>checks.push({area,state,action});
    if(!published || rule.r.State!=='ACTIVE')add('Publication','BLOCKED','Rule manager: publish and activate the intended version.');
    if(!published || published.config.action!=='CREATE_TASK')return {checks,eligible:false,version:published?.version??null};
    const config=published.config;
    const check=async(area,advice,fn,severity='BLOCKED')=>{try{return {ok:true,value:await fn()};}catch(e){
      if([401,403,404].includes(e.status))throw e;
      if(![400,409,410,503].includes(e.status))throw e;
      add(area,severity,advice);return {ok:false};}};
    await check('Catalog scope','Rule manager: check source, dates and active sellers.',()=>portfolio(tx,user,config,true));
    await check('Run storage','Database operator: verify Rulesets migrations and integrity guards.',()=>ready(tx));
    await check('Task intake','Tasks operator: inspect the runtime control and admission mode.',()=>admissionState(tx));
    if(config.task.notifyOnMatch)await check('Notification storage','Database operator: verify in-app notification readiness.',()=>alertReady(tx,config));
    if(config.sellerScope==='ALL_ASSIGNED'){
      const plan=await check('Template and routing','Task manager: check the published workflow, calendar, and merchant policy.',()=>planAssigned(tx,user,config));
      if(plan.ok){const {routes,skippedSellers}=plan.value;if(!routes.length)add('Seller routing','BLOCKED','No eligible sellers. Use routing preview to inspect skipped sellers.');
        else if(skippedSellers.length)add('Seller routing','WARNING',`${skippedSellers.length} sellers will be skipped. Review assignments and merchant mappings in preview.`);}
    }else{
      const version=await check('Task template','Task manager: check workflow enablement, published version and calendar.',()=>prepare(tx,user.Id,config));
      if(version.ok){await check('Merchant policy','Task manager: review the Buy Box merchant mapping for each seller.',()=>selectedBuyBox(tx,user,config,version.value));
        const routes=await selectedRouting(tx,{actorId:user.Id,versionId:config.task.templateVersionId,prepared:version.value,sellerIds:config.sellerIds});
        if(!routes.ready)add('Seller routing','WARNING','New matches for sellers without one eligible owner/reviewer will block the run. Inspect the assignment preview.');}
    }
    const trigger=await binding(tx,ruleId);
    if(!trigger?.enabled)add('Automatic trigger','WARNING','Manual runs only until a trigger is approved.');
    else if(!dispatchEnabled() || trigger.version!==published.version || trigger.activationRevision!==rule.r.LastActivationRevision)
      add('Automatic trigger','WARNING','Check dispatcher flags and approval for this activation.');
    else if(trigger.config.kind==='SCHEDULE'){
      const c=await check('Trigger calendar','Schedule manager: approve a current calendar.',()=>calendar(tx,user.Id,trigger.config.calendarId),'WARNING');
      if(c.ok && c.value.revision!==trigger.config.calendarRevision)add('Automatic trigger','WARNING','Reapprove this schedule against the current calendar.');
    }
    return {eligible:!checks.some(c=>c.state==='BLOCKED'),checks,version:published.version};
  });
}
module.exports={makePreflight};
