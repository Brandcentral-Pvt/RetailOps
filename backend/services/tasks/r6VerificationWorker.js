'use strict';

// Durable DLY-004 verification. No live stock adapter is bundled. A provider
// receipt timestamp, a manual stock report and a seller ETA are NOT proof.
// When the source is absent, bounded retries lead to an explicit escalation.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const stock=require('./r6OosPolicy');
const {makePersistence,error}=require('./corePersistence');
const {makeAccess,assertCapability}=require('./currentAccess');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const id=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R6_OOS_ENABLED==='true' &&
  process.env.TASKS_R6_VERIFICATION_ENABLED==='true';
// This reports the actual bundled production wiring, not an environment flag.
// No trusted adapter is installed in this revision. Future approved adapters
// must be explicitly passed into startWorker and report their reviewed identity.
const providerConfiguration=()=>({installed:false,adapterKey:null,reason:'NO_APPROVED_R6_PROVIDER_ADAPTER'});
const providerEnabled=()=>process.env.TASKS_R6_TRUSTED_STOCK_ENABLED==='true';
const noProvider={async verifyStock(){return {status:'UNAVAILABLE',diagnostic:'NO_APPROVED_STOCK_PROVIDER'};}};
const diagnostic=v=>String(v||'VERIFICATION_UNAVAILABLE').toUpperCase()
  .replace(/[^A-Z0-9_]/g,'_').slice(0,100);

function makeVerificationR6({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=id,provider=noProvider,control}={}){
  const db=makePersistence({sql,getPool,generateId});
  const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
  async function claim(options={}){
    if(!enabled())return null;
    const now=options.now===undefined?new Date():new Date(options.now);
    const leaseMinutes=options.leaseMinutes===undefined?5:options.leaseMinutes;
    if(!Number.isFinite(now.getTime())||!Number.isInteger(leaseMinutes)||
      leaseMinutes<1||leaseMinutes>30)throw new TypeError('Invalid R6 verifier clock or lease.');
    return db.transaction(async tx=>{
      const state=await runtime.currentState({transaction:tx,force:true});
      if(state.mode==='RETIRED')return null;
      const token=generateId();
      const picked=(await tx.request().input('now',sql.DateTime2(3),now)
        .input('token',sql.VarChar(50),token).input('lease',sql.Int,leaseMinutes).query(`
        ;WITH candidate AS(
          SELECT TOP(1) j.*
          FROM dbo.PemsR6VerificationJobs j WITH(UPDLOCK,ROWLOCK)
          JOIN dbo.PemsTaskInstances t ON t.Id=j.TaskInstanceId
          WHERE ((j.State IN('PENDING','RETRY')
                     AND (j.NextAttemptAtUtc<=@now OR j.DeadlineAtUtc<=@now))
                  OR (j.State='LEASED' AND j.LeaseUntilUtc<=@now))
            AND j.DueAtUtc<=@now
            AND t.Status IN('SUBMITTED','APPROVED')
          ORDER BY j.NextAttemptAtUtc,j.Id
        )
        UPDATE candidate SET State='LEASED',LeaseToken=@token,
          LeaseUntilUtc=DATEADD(MINUTE,@lease,@now),
          AttemptCount=CASE WHEN AttemptCount<MaxAttempts THEN AttemptCount+1
            ELSE AttemptCount END,UpdatedAtUtc=@now;
        SELECT TOP(1) * FROM dbo.PemsR6VerificationJobs
        WHERE LeaseToken=@token AND State='LEASED';`)).recordset[0];
      if(!picked)return null;
      return {...picked,leaseToken:token,now:now.toISOString(),
        testClock:options.now!==undefined,runtimeEpoch:state.epoch};
    });
  }
  async function scope(claimed){
    return db.transaction(async tx=>{
      const context=(await tx.request().input('job',sql.VarChar(50),claimed.Id).query(`
        SELECT j.Id jobId,j.TaskInstanceId taskId,j.ItemId itemId,
          j.SubmissionId submissionId,j.RuntimeEpoch epoch,j.VersionId versionId,
          j.PolicyHash policyHash,i.LegacyIncidentId incidentId,
          i.SellerId sellerId,i.Marketplace marketplace,i.CatalogId catalogId,
          i.AsinCode asin,t.AssignedTo assignedTo,t.Status taskStatus,
          s.SubmittedAtUtc submittedAtUtc,
          p.ConfigJson policyJson,p.ConfigHash configHash
        FROM dbo.PemsR6VerificationJobs j
        JOIN dbo.PemsR6OosItems i ON i.Id=j.ItemId
          AND i.TaskInstanceId=j.TaskInstanceId
        JOIN dbo.PemsTaskInstances t ON t.Id=j.TaskInstanceId
        JOIN dbo.PemsR6OosSubmissions s ON s.Id=j.SubmissionId
          AND s.TaskInstanceId=j.TaskInstanceId
        JOIN dbo.PemsR6OosPolicies p ON p.VersionId=j.VersionId
        WHERE j.Id=@job;`)).recordset[0];
      if(!context)throw error('TASKS_R6_JOB_MISSING','OOS verification job unavailable.',404);
      const config=stock.policy(JSON.parse(context.policyJson));
      if(stock.hash(config)!==context.policyHash||context.policyHash!==context.configHash)
        throw error('TASKS_R6_INTEGRITY','Pinned OOS source policy differs from the job.',503);
      const who=await access.actor(tx,context.assignedTo);
      assertCapability(who,'tasks_execute');
      const sellers=await access.taskPortfolio(tx,context.taskId);
      access.assertPortfolio(who,sellers,{active:true});
      if(!['SUBMITTED','APPROVED'].includes(context.taskStatus)||
         context.epoch!==claimed.RuntimeEpoch)
        throw error('TASKS_R6_STALE_JOB','OOS verification job was superseded.',409);
      return {...context,config};
    });
  }
  async function finalize(claimed,result){
    if(!claimed)return {processed:false};
    return db.transaction(async tx=>{
      const job=(await tx.request().input('id',sql.VarChar(50),claimed.Id)
        .input('token',sql.VarChar(50),claimed.leaseToken).query(`
        SELECT * FROM dbo.PemsR6VerificationJobs WITH(UPDLOCK,HOLDLOCK)
        WHERE Id=@id AND State='LEASED' AND LeaseToken=@token;`)).recordset[0];
      if(!job)return {processed:false,stale:true};
      const now=claimed.testClock?new Date(claimed.now):new Date();
      if(now<new Date(job.DueAtUtc)||now>=new Date(job.LeaseUntilUtc))
        return {processed:false,stale:true,reason:'LEASE_EXPIRED_OR_NOT_DUE'};
      const state=await runtime.currentState({transaction:tx,force:true});
      if(state.mode==='RETIRED')return {processed:false,retired:true};
      const row=(await tx.request().input('id',sql.VarChar(50),job.TaskInstanceId).query(`
        SELECT Id,Status,AssignedTo,ReviewerId,ReplacementRevision,ReplacementVersionId
        FROM dbo.PemsTaskInstances WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`)).recordset[0];
      const item=(await tx.request().input('id',sql.VarChar(50),job.ItemId).query(`
        SELECT * FROM dbo.PemsR6OosItems WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`)).recordset[0];
      const sealed=(await tx.request().input('id',sql.VarChar(50),job.SubmissionId).query(`
        SELECT * FROM dbo.PemsR6OosSubmissions WHERE Id=@id;`)).recordset[0];
      const policyRow=(await tx.request().input('id',sql.VarChar(50),job.VersionId).query(`
        SELECT p.ConfigJson,p.ConfigHash,v.PolicyJson
        FROM dbo.PemsR6OosPolicies p
        JOIN dbo.PemsTaskTemplateVersions v ON v.Id=p.VersionId
        WHERE p.VersionId=@id;`)).recordset[0];
      const latest=sealed&&(await tx.request().input('task',sql.VarChar(50),
        job.TaskInstanceId).query(`
        SELECT TOP(1) Id FROM dbo.PemsR6OosSubmissions
        WHERE TaskInstanceId=@task ORDER BY TaskRevision DESC;`)).recordset[0]?.Id;
      const outcome=(await tx.request().input('item',sql.VarChar(50),job.ItemId).query(`
        SELECT State FROM dbo.PemsR6ItemOutcomes WHERE ItemId=@item;`)).recordset[0];
      // Validate current catalog eligibility and exact still-open legacy case
      // before any recovered-stock decision. Old pinned identities alone do
      // not authorize verification of an archived or reassigned ASIN.
      const activeCatalog=(await tx.request()
        .input('catalog',sql.VarChar(50),item?.CatalogId||'')
        .input('seller',sql.VarChar(50),item?.SellerId||'')
        .input('asin',sql.NVarChar(100),item?.AsinCode||'')
        .input('market',sql.VarChar(50),item?.Marketplace||'').query(`
        SELECT TOP(1) a.Id FROM dbo.Asins a
        JOIN dbo.Sellers s ON s.Id=a.SellerId
        WHERE a.Id=@catalog AND a.SellerId=@seller AND a.AsinCode=@asin
          AND a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0
          AND s.Marketplace=@market AND s.IsActive=1;`)).recordset[0];
      const legacyCase=(await tx.request()
        .input('id',sql.VarChar(50),item?.LegacyIncidentId||'')
        .input('seller',sql.VarChar(50),item?.SellerId||'')
        .input('asin',sql.VarChar(50),item?.AsinCode||'')
        .input('market',sql.VarChar(30),item?.Marketplace||'').query(`
        SELECT TOP(1) Id FROM dbo.OosIncidents
        WHERE Id=@id AND SellerId=@seller AND AsinCode=@asin AND Channel=@market
          AND Status='OPEN';`)).recordset[0];

      const ready=row&&item&&sealed&&policyRow&&activeCatalog&&legacyCase&&
        state.epoch===job.RuntimeEpoch&&
        row.ReplacementVersionId===job.VersionId&&job.PolicyHash===policyRow.ConfigHash&&
        sealed.TaskInstanceId===job.TaskInstanceId&&sealed.VersionId===job.VersionId&&
        latest===sealed.Id&&['SUBMITTED','APPROVED'].includes(row.Status)&&
        outcome?.State!=='VERIFIED';
      if(!ready){
        await tx.request().input('id',sql.VarChar(50),job.Id).query(`
          UPDATE dbo.PemsR6VerificationJobs SET State='CANCELLED',
            LeaseToken=NULL,LeaseUntilUtc=NULL,
            LastDiagnostic='SUPERSEDED_OR_STALE_SCOPE',UpdatedAtUtc=SYSUTCDATETIME()
          WHERE Id=@id;`);
        return {processed:true,state:'CANCELLED',reason:'SUPERSEDED_OR_STALE_SCOPE'};
      }
      const config=stock.policy(JSON.parse(policyRow.ConfigJson));
      if(stock.hash(config)!==job.PolicyHash)
        throw error('TASKS_R6_INTEGRITY','Immutable source policy has changed.',503);
      let currentScope=true;
      try{
        const executor=await access.actor(tx,row.AssignedTo);
        assertCapability(executor,'tasks_execute');
        access.assertPortfolio(executor,await access.taskPortfolio(tx,row.Id),{active:true});
      }catch{currentScope=false;}
      const expired=now>new Date(job.DeadlineAtUtc);
      const provided=providerEnabled()&&currentScope&&!expired?result?.proof:null;
      const expected={sellerId:item.SellerId,marketplace:item.Marketplace,
        catalogId:item.CatalogId,asin:item.AsinCode};
      let verdict=currentScope&&!expired
        ?stock.verifyRecovery({policy:config,expected,
          submittedAtUtc:new Date(sealed.SubmittedAtUtc).toISOString(),
          asOfUtc:now.toISOString(),proof:provided})
        :{recovered:false,state:'UNVERIFIED',
          reason:currentScope?'VERIFICATION_DEADLINE_EXPIRED':'CURRENT_SELLER_SCOPE_REVOKED'};
      if(!provided && currentScope && !expired)
        verdict={recovered:false,state:'UNVERIFIED',
          reason:diagnostic(result?.diagnostic||'NO_APPROVED_STOCK_PROVIDER')};
      // Conflicting quantity/sellability is a verification failure, never a
      // valid outcome or an unhandled SQL CHECK error.
      if(!['VERIFIED_RECOVERED','NOT_RECOVERED','UNVERIFIED'].includes(verdict.state))
        verdict={recovered:false,state:'UNVERIFIED',
          reason:diagnostic(verdict.reason||'CONFLICTING_PROVIDER_EVIDENCE')};
      const adapterIdentityValid=provided&&typeof provided.adapterKey==='string'&&
        /^[A-Z][A-Z0-9_]{2,49}$/.test(provided.adapterKey)&&
        typeof provided.requestId==='string'&&
        /^[A-Za-z0-9_.:-]{1,100}$/.test(provided.requestId);
      if(provided&&!adapterIdentityValid)
        verdict={recovered:false,state:'UNVERIFIED',reason:'INVALID_PROVIDER_RECEIPT_IDENTITY'};
      let proofId=null;
      const admissible=adapterIdentityValid&&
        ['VERIFIED_RECOVERED','NOT_RECOVERED'].includes(verdict.state);
      if(admissible){
        const prior=(await tx.request().input('job',sql.VarChar(50),job.Id)
          .input('adapter',sql.VarChar(50),provided.adapterKey)
          .input('request',sql.VarChar(100),provided.requestId).query(`
          SELECT TOP(1) Id FROM dbo.PemsR6TrustedStockProofs
          WHERE JobId=@job AND AdapterKey=@adapter AND ProviderRequestId=@request;`)).recordset[0];
        if(prior)verdict={recovered:false,state:'UNVERIFIED',reason:'REUSED_PROVIDER_REQUEST'};
        else {
          const obs=stock.observation(provided.observation);
          proofId=generateId();
          await tx.request().input('id',sql.VarChar(50),proofId)
            .input('job',sql.VarChar(50),job.Id)
            .input('adapter',sql.VarChar(50),provided.adapterKey)
            .input('request',sql.VarChar(100),provided.requestId)
            .input('source',sql.VarChar(30),obs.source)
            .input('seller',sql.VarChar(50),obs.sellerId)
            .input('market',sql.VarChar(50),obs.marketplace)
            .input('catalog',sql.VarChar(50),obs.catalogId)
            .input('asin',sql.NVarChar(100),obs.asin)
            .input('quantity',sql.Decimal(18,4),obs.quantity)
            .input('availability',sql.VarChar(20),obs.availability)
            .input('started',sql.DateTime2(3),new Date(provided.requestStartedAtUtc))
            .input('observed',sql.DateTime2(3),new Date(obs.observedAtUtc))
            .input('received',sql.DateTime2(3),new Date(obs.receivedAtUtc))
            .input('policy',sql.Char(64),job.PolicyHash)
            .input('payload',sql.Char(64),stock.hash(provided)).query(`
            INSERT dbo.PemsR6TrustedStockProofs(Id,JobId,AdapterKey,ProviderRequestId,SourceKey,
              SellerId,Marketplace,CatalogId,AsinCode,Quantity,Availability,
              RequestStartedAtUtc,ObservedAtUtc,ReceivedAtUtc,PolicyHash,PayloadHash)
            VALUES(@id,@job,@adapter,@request,@source,@seller,@market,@catalog,@asin,
              @quantity,@availability,@started,@observed,@received,@policy,@payload);`);
        }
      }
      await tx.request().input('id',sql.VarChar(50),generateId())
        .input('job',sql.VarChar(50),job.Id).input('attempt',sql.Int,job.AttemptCount)
        .input('decision',sql.VarChar(25),verdict.state)
        .input('diagnostic',sql.VarChar(100),diagnostic(verdict.reason))
        .input('proof',sql.VarChar(50),proofId).query(`
        INSERT dbo.PemsR6VerificationAttempts(Id,JobId,AttemptNumber,Decision,Diagnostic,ProofId)
        VALUES(@id,@job,@attempt,@decision,@diagnostic,@proof);`);
      const won=verdict.recovered===true&&proofId!==null;
      const terminal=job.AttemptCount>=job.MaxAttempts||expired||
        now.getTime()+config.followUpMinutes*60000>new Date(job.DeadlineAtUtc).getTime();
      const next=won?'RECOVERED':terminal?'ESCALATED':'RETRY';
      if(won){
        await tx.request().input('item',sql.VarChar(50),item.Id)
          .input('proof',sql.VarChar(50),proofId).query(`
          UPDATE dbo.PemsR6ItemOutcomes SET State='VERIFIED',VerifiedProofId=@proof,
            LastDiagnostic='FRESH_PROVIDER_VERIFIED',
            UpdatedAtUtc=SYSUTCDATETIME()
          WHERE ItemId=@item AND State IN('OPEN','ESCALATED');`);
        // The original OosIncidents row remains authoritative until a
        // separately approved cross-system closure/reconciliation contract.
      }else if(terminal){
        let reviewerId=null;
        try{
          const reviewer=await access.actor(tx,row.ReviewerId);
          assertCapability(reviewer,'tasks_approve');
          access.assertPortfolio(reviewer,await access.taskPortfolio(tx,row.Id),{active:true});
          if(reviewer.Id!==row.AssignedTo)reviewerId=reviewer.Id;
        }catch{/* Always retain a named fallback rather than substitute a user. */}
        let queue=null;
        try{
          const p=JSON.parse(policyRow.PolicyJson);
          queue=p.escalation?.fallbackQueue||p.review?.fallbackQueue;
        }catch{/* Malformed policy is handled as unrouted. */}
        if(typeof queue!=='string'||!/^[A-Za-z0-9_]{3,100}$/.test(queue))
          queue='UNROUTED_ADMIN_REVIEW_REQUIRED';
        const reason=!currentScope?'ROUTING_REQUIRED':
          verdict.state==='NOT_RECOVERED'?'STILL_OUT_OF_STOCK':
          queue==='UNROUTED_ADMIN_REVIEW_REQUIRED'?'POLICY_UNAVAILABLE':
          'VERIFICATION_UNAVAILABLE';
        await tx.request().input('id',sql.VarChar(50),generateId())
          .input('task',sql.VarChar(50),job.TaskInstanceId)
          .input('item',sql.VarChar(50),job.ItemId)
          .input('submission',sql.VarChar(50),job.SubmissionId)
          .input('reason',sql.VarChar(35),reason)
          .input('reviewer',sql.VarChar(50),reviewerId)
          .input('queue',sql.VarChar(100),queue)
          .input('details',sql.NVarChar(sql.MAX),JSON.stringify({
            diagnostic:diagnostic(verdict.reason),attempts:job.AttemptCount,
            policyHash:job.PolicyHash,legacyIncidentId:item.LegacyIncidentId,
            recipientAuthorized:Boolean(reviewerId),verified:false
          })).query(`
          IF NOT EXISTS(SELECT 1 FROM dbo.PemsR6VerificationEscalations WITH(UPDLOCK,HOLDLOCK)
            WHERE SubmissionId=@submission AND ItemId=@item)
            INSERT dbo.PemsR6VerificationEscalations(Id,TaskInstanceId,ItemId,SubmissionId,
              Reason,ReviewerId,FallbackQueue,DetailsJson)
            VALUES(@id,@task,@item,@submission,@reason,@reviewer,@queue,@details);`);
        await tx.request().input('item',sql.VarChar(50),item.Id)
          .input('reason',sql.VarChar(100),diagnostic(verdict.reason)).query(`
          UPDATE dbo.PemsR6ItemOutcomes SET State='ESCALATED',LastDiagnostic=@reason,
            UpdatedAtUtc=SYSUTCDATETIME() WHERE ItemId=@item AND State IN('OPEN','ESCALATED');`);
      }
      await tx.request().input('id',sql.VarChar(50),job.Id)
        .input('next',sql.VarChar(15),next)
        .input('diagnostic',sql.VarChar(100),diagnostic(verdict.reason))
        .input('proof',sql.VarChar(50),won?proofId:null)
        .input('retry',sql.DateTime2(3),new Date(now.getTime()+config.followUpMinutes*60000))
        .query(`
        UPDATE dbo.PemsR6VerificationJobs SET State=@next,
          LastDiagnostic=@diagnostic,VerifiedProofId=@proof,
          NextAttemptAtUtc=@retry,LeaseToken=NULL,LeaseUntilUtc=NULL,
          UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id;`);
      await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,
        actorId:'SYSTEM_R6',action:won?'R6_STOCK_VERIFIED':
          terminal?'R6_STOCK_ESCALATED':'R6_STOCK_RETRY',
        details:{jobId:job.Id,itemId:item.Id,legacyIncidentId:item.LegacyIncidentId,
          attempt:job.AttemptCount,decision:verdict.state,reason:verdict.reason,
          providerProofId:proofId,stockRecovered:won,legacyIncidentUnchanged:true}});
      await grantWrite(tx,sql,row.Id);
      const eventType=(won?'R6_VERIFIED_':terminal?'R6_ESCALATED_':'R6_RETRY_')+
        job.Id+'_'+job.AttemptCount;
      await outbox.append(tx,sql,row,row.ReplacementRevision,eventType);
      await revokeWrite(tx,sql,row.Id);
      return {processed:true,state:next,decision:verdict.state,
        reason:verdict.reason,proofId,legacyIncidentUnchanged:true};
    });
  }
  async function runOnce(options={}){
    if(!enabled())return {processed:false,disabled:true};
    const job=await claim(options);
    if(!job)return {processed:false};
    let output={status:'UNAVAILABLE',diagnostic:'NO_APPROVED_STOCK_PROVIDER'};
    try{
      const context=await scope(job);
      if(providerEnabled()&&typeof provider.verifyStock==='function'){
        output=await provider.verifyStock({
          jobId:job.Id,taskId:context.taskId,itemId:context.itemId,
          sellerId:context.sellerId,marketplace:context.marketplace,
          catalogId:context.catalogId,asin:context.asin,policy:context.config,
          submittedAtUtc:new Date(context.submittedAtUtc).toISOString(),
          requestStartedAtUtc:new Date().toISOString()
        });
      }
    }catch(err){
      output={status:'UNAVAILABLE',diagnostic:'CURRENT_SCOPE_OR_PROVIDER_UNAVAILABLE'};
    }
    return finalize(job,output);
  }
  return {claim,scope,finalize,runOnce};
}
let worker,active=false,stopped=false,timer;
function startWorker({logger=require('../../utils/logger'),intervalMs=60000}={}){
  if(worker||stopped||!enabled())return false;
  const db=require('../../database/db');
  worker=makeVerificationR6({...db,resolveAccessProfile:
    require('../accessProfileService').resolveAccessProfile,
    security:require('../sellerSecurity'),
    explicitSeller:require('../adsCanonicalScope').explicitSeller});
  async function tick(){
    if(active||!enabled())return;
    active=true;
    try{
      for(let i=0;i<10;i++){
        const result=await worker.runOnce();
        if(!result.processed)break;
      }
    }catch(e){logger.error('R6 stock verification failed',{error:e.message});}
    finally{active=false;}
  }
  timer=setInterval(tick,intervalMs);timer.unref?.();
  void tick();
  return true;
}
function stopWorker(){stopped=true;if(timer)clearInterval(timer);worker=null;timer=null;}
module.exports={enabled,providerEnabled,providerConfiguration,makeVerificationR6,startWorker,stopWorker};
