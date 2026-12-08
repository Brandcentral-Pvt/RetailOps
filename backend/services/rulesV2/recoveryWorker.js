'use strict';

const {makePersistence}=require('../tasks/corePersistence');
const {makeRunStore}=require('./runStore');

function makeRecovery({sql,getRulesExecutionPool}) {
  const db=makePersistence({sql,getPool:getRulesExecutionPool,maxAttempts:1});
  const store=makeRunStore(sql);
  return ()=>db.transaction(async tx=>{
    await tx.request().query('SET LOCK_TIMEOUT 1000;');
    return store.settleExpiredManual(tx);
  });
}

// Reconciliation is not dispatch: this only closes expired manual claims
// and never creates tasks, retries a rule or changes its approval.
let timer,busy=false;
function startRecoveryWorker({logger=console,intervalMs=30000,recover}={}) {
  if(timer)return false;
  const settle=recover||makeRecovery(require('../../database/db'));
  const poll=async()=>{
    if(busy)return;
    busy=true;
    try{
      const count=await settle();
      if(count)logger.info?.('Interrupted manual Rulesets executions reconciled',{count});
    }catch(err){
      // A legacy long-running writer may still own the row. Do not force it
      // to fail or claim success: retry the bounded maintenance read later.
      logger.warn?.('Rulesets recovery check deferred',{code:err.code||'RULES_RECOVERY_UNAVAILABLE'});
    }finally{busy=false;}
  };
  timer=setInterval(()=>void poll(),intervalMs);timer.unref?.();void poll();
  return true;
}
function stopRecoveryWorker(){clearInterval(timer);timer=null;}
module.exports={makeRecovery,startRecoveryWorker,stopRecoveryWorker};
