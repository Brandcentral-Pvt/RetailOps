'use strict';

// Durable, lease-fenced DLY-002 system-first verification. HTTP endpoints never
// accept trusted offer proof. In production no authoritative adapter is bundled;
// without an explicitly wired provider, jobs retry and escalate UNVERIFIABLE,
// never claim recovery from a generic scraper timestamp or merchant name.
const { randomUUID }=require('node:crypto');
const contracts=require('./canonicalContracts');
const proofPolicy=require('./r5BuyBoxPolicy');
const { makePersistence,error,forbidden }=require('./corePersistence');
const { makeAccess,assertCapability }=require('./currentAccess');
const { makeControl }=require('../taskRuntimeControl');
const outbox=require('../pems/replacementOutbox');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const id=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R5_BUY_BOX_ENABLED==='true';
// This reports the actual bundled production wiring, not an environment flag.
// No trusted adapter is installed in this revision. Future approved adapters
// must be explicitly passed into startWorker and report their reviewed identity.
const trustedProvider=require('./r5TrustedProvider');
const providerConfiguration=()=>trustedProvider.configuration();
const providerEnabled=()=>process.env.TASKS_R5_TRUSTED_PROVIDER_ENABLED==='true';
const noProvider={async verifyOffer(){return {status:'UNAVAILABLE',diagnostic:'NO_APPROVED_PROVIDER_ADAPTER'};}};
const bounded=message=>String(message||'VERIFICATION_UNAVAILABLE').replace(/[^A-Z0-9_]/g,'_').slice(0,70);
function makeVerificationR5({sql,getPool,resolveAccessProfile,security,explicitSeller,
  generateId=id,provider=noProvider,control}={}){
  const db=makePersistence({sql,getPool,generateId});
  const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
  async function transact(fn){return db.transaction(fn);}
  async function claim(options={}){
    const testClock=Object.hasOwn(options,'now');
    const {now=new Date(),leaseMinutes=5}=options;
    if(!enabled())return null;
    const at=new Date(now);
    if(!Number.isFinite(at.getTime()))throw new TypeError('Invalid verification run instant.');
    return transact(async tx=>{
      const mode=await runtime.currentState({transaction:tx,force:true});
      if(mode.mode==='RETIRED')return null;
      const token=generateId();
      const picked=(await tx.request().input('now',sql.DateTime2(3),at)
        .input('token',sql.VarChar(50),token).input('lease',sql.Int,leaseMinutes).query(`
        ;WITH candidate AS (
          SELECT TOP(1) j.*
          FROM dbo.PemsR5VerificationJobs j WITH(UPDLOCK,ROWLOCK)
          JOIN dbo.PemsTaskInstances t ON t.Id=j.TaskInstanceId
          WHERE ((j.State IN('PENDING','RETRY') AND
                    (j.NextAttemptAtUtc<=@now OR j.DeadlineAtUtc<=@now))
                 OR (j.State='LEASED' AND j.LeaseUntilUtc<=@now))
            AND j.DueAtUtc<=@now
            AND t.Status IN('SUBMITTED','APPROVED')
          ORDER BY j.NextAttemptAtUtc,j.Id
        )
        UPDATE candidate SET State='LEASED',LeaseToken=@token,
          LeaseUntilUtc=DATEADD(MINUTE,@lease,@now),
          AttemptCount=AttemptCount+1,UpdatedAtUtc=@now
        ;
        SELECT TOP(1) * FROM dbo.PemsR5VerificationJobs WHERE LeaseToken=@token AND State='LEASED';`)).recordset[0];
      if(!picked)return null;
      return {...picked,leaseToken:token,now:at.toISOString(),testClock,runtimeEpoch:mode.epoch};
    });
  }
  async function scope(claimed){
    return transact(async tx=>{
      const job=(await tx.request().input('id',sql.VarChar(50),claimed.Id).query(`
        SELECT j.Id jobId,j.ItemId itemId,j.TaskInstanceId taskId,j.SubmissionId submissionId,
          j.TaskRevision taskRevision,j.PolicyHash policyHash,j.RuntimeEpoch epoch,
          i.SellerId sellerId,i.Marketplace marketplace,i.CatalogId catalogId,
          i.AsinCode asinCode,i.MerchantIdsJson merchantIdsJson,
          t.AssignedTo assignedTo,t.ReviewerId reviewerId,t.Status status,
          t.ReplacementRevision currentRevision,
          s.SubmittedAtUtc submittedAtUtc,p.ConfigJson configJson,p.ConfigHash configHash
        FROM dbo.PemsR5VerificationJobs j JOIN dbo.PemsR5BuyBoxItems i ON i.Id=j.ItemId
        JOIN dbo.PemsTaskInstances t ON t.Id=j.TaskInstanceId
        JOIN dbo.PemsR5BuyBoxSubmissions s ON s.Id=j.SubmissionId
        JOIN dbo.PemsR5BuyBoxPolicies p ON p.VersionId=j.VersionId
        WHERE j.Id=@id;`)).recordset[0];
      if(!job)throw error('TASKS_R5_JOB_MISSING','Verification job unavailable.',404);
      const config=proofPolicy.policy(JSON.parse(job.configJson));
      if(proofPolicy.hash(config)!==job.configHash||job.policyHash!==job.configHash)
        throw error('TASKS_R5_INTEGRITY','Pinned policy hash mismatch.',503);
      const user=await access.actor(tx,job.assignedTo);
      assertCapability(user,'tasks_execute');
      const sellers=await access.taskPortfolio(tx,job.taskId);
      access.assertPortfolio(user,sellers,{active:true});
      if(!['SUBMITTED','APPROVED'].includes(job.status)||
        job.epoch!==claimed.RuntimeEpoch)throw error('TASKS_R5_STALE_JOB','Verification job is stale.',409);
      return {...job,config,merchantIds:JSON.parse(job.merchantIdsJson)};
    });
  }
  async function finalize(claimed,observation){
    if(!claimed)return {processed:false};
    return transact(async tx=>{
      const job=(await tx.request().input('id',sql.VarChar(50),claimed.Id)
        .input('token',sql.VarChar(50),claimed.leaseToken).query(`
        SELECT * FROM dbo.PemsR5VerificationJobs WITH(UPDLOCK,HOLDLOCK)
        WHERE Id=@id AND State='LEASED' AND LeaseToken=@token;`)).recordset[0];
      if(!job)return {processed:false,stale:true};
      // Real provider requests finish after the lease was claimed. Use actual
      // completion time in production. Controlled CI may pin a synthetic clock.
      const now=claimed.testClock?new Date(claimed.now):new Date();
      if(now.getTime()<new Date(job.DueAtUtc).getTime() ||
        now.getTime()>=new Date(job.LeaseUntilUtc).getTime())
        return {processed:false,stale:true,reason:'NOT_DUE_OR_LEASE_EXPIRED'};
      const state=await runtime.currentState({transaction:tx,force:true});
      if(state.mode==='RETIRED')return {processed:false,retired:true};
      // SQL Server transactions own one connection. Query in order, never
      // Promise.all competing requests on the same transaction.
      const task=await tx.request().input('id',sql.VarChar(50),job.TaskInstanceId).query(`
          SELECT Id,Status,AssignedTo,ReviewerId,ReplacementRevision,ReplacementVersionId,DueDate
          FROM dbo.PemsTaskInstances WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`);
      const item=await tx.request().input('id',sql.VarChar(50),job.ItemId).query(`
          SELECT * FROM dbo.PemsR5BuyBoxItems WITH(UPDLOCK,HOLDLOCK) WHERE Id=@id;`);
      const submission=await tx.request().input('id',sql.VarChar(50),job.SubmissionId).query(`
          SELECT * FROM dbo.PemsR5BuyBoxSubmissions WHERE Id=@id;`);
      const configRow=await tx.request().input('id',sql.VarChar(50),job.VersionId).query(`
          SELECT ConfigJson,ConfigHash FROM dbo.PemsR5BuyBoxPolicies WHERE VersionId=@id;`);
      const row=task.recordset[0],work=item.recordset[0],sealed=submission.recordset[0],pinned=configRow.recordset[0];
      const receivedAt=now.toISOString();
      const ready=row&&work&&sealed&&pinned&&state.epoch===job.RuntimeEpoch&&
        ['SUBMITTED','APPROVED'].includes(row.Status)&&
        row.ReplacementVersionId===job.VersionId&&job.PolicyHash===pinned.ConfigHash&&
        sealed.TaskInstanceId===job.TaskInstanceId&&sealed.VersionId===job.VersionId;
      const currentLatest=ready&&(await tx.request().input('task',sql.VarChar(50),job.TaskInstanceId).query(`
        SELECT TOP(1) Id FROM dbo.PemsR5BuyBoxSubmissions WHERE TaskInstanceId=@task
        ORDER BY TaskRevision DESC;`)).recordset[0]?.Id===sealed.Id;
      if(!ready||!currentLatest||['VERIFIED','EXCLUDED'].includes(work.Outcome)) {
        await tx.request().input('id',sql.VarChar(50),job.Id).query(`
          UPDATE dbo.PemsR5VerificationJobs SET State='CANCELLED',LeaseToken=NULL,LeaseUntilUtc=NULL,
            LastDiagnostic='SUPERSEDED_OR_STALE_SCOPE',UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id;`);
        return {processed:true,state:'CANCELLED',reason:'SUPERSEDED_OR_STALE_SCOPE'};
      }
      let config;
      try{config=proofPolicy.policy(JSON.parse(pinned.ConfigJson));}
      catch{throw error('TASKS_R5_INTEGRITY','Published verification policy is malformed.',503);}
      let accessOkay=true;
      try{
        const executor=await access.actor(tx,row.AssignedTo);
        assertCapability(executor,'tasks_execute');
        access.assertPortfolio(executor,await access.taskPortfolio(tx,row.Id),{active:true});
      }catch{accessOkay=false;}
      const expired=now.getTime()>new Date(job.DeadlineAtUtc).getTime();
      const providerProof=providerEnabled()&&accessOkay&&!expired ? observation?.proof : null;
      let verdict=accessOkay && !expired ?
        proofPolicy.assess({proof:providerProof,mapping:JSON.parse(work.MerchantIdsJson),
          asOfUtc:receivedAt,submittedAtUtc:new Date(sealed.SubmittedAtUtc).toISOString(),
          policy:config,expected:{sellerId:work.SellerId,catalogId:work.CatalogId,
            asinCode:work.AsinCode,marketplace:work.Marketplace}})
        :{decision:'UNKNOWN',reason:accessOkay?'VERIFICATION_DEADLINE_EXPIRED':'CURRENT_SELLER_SCOPE_REVOKED'};
      if(verdict.reason==='NO_TRUSTED_PROVIDER_PROOF'&&observation?.diagnostic)verdict.reason=bounded(observation.diagnostic);
      // Internal adapter proof has actual time and source request provenance.
      // Untrusted imported observations and manual attestations never enter
      // the trusted-proof ledger nor enable RECOVERED.
      let proofId=null;
      if(providerProof && ['WON','LOST','NO_FEATURED_OFFER'].includes(verdict.decision)){
        const reused=(await tx.request().input('job',sql.VarChar(50),job.Id)
          .input('adapter',sql.VarChar(50),providerProof.adapterKey)
          .input('request',sql.VarChar(100),providerProof.providerRequestId).query(`
          SELECT TOP(1) Id FROM dbo.PemsR5TrustedProofs
          WHERE JobId=@job AND AdapterKey=@adapter AND ProviderRequestId=@request;`)).recordset[0];
        if(reused)verdict={decision:'UNKNOWN',reason:'DUPLICATE_PROVIDER_REQUEST'};
      }
      if(providerProof && ['WON','LOST','NO_FEATURED_OFFER'].includes(verdict.decision)){
        const observationId=generateId(),requestId=String(providerProof.providerRequestId).slice(0,50);
        await tx.request().input('id',sql.VarChar(50),observationId)
          .input('run',sql.VarChar(50),job.Id+':'+job.AttemptCount)
          .input('request',sql.VarChar(50),requestId)
          .input('seller',sql.VarChar(50),work.SellerId)
          .input('catalog',sql.VarChar(50),work.CatalogId)
          .input('asin',sql.NVarChar(100),work.AsinCode)
          .input('context',sql.VarChar(40),config.context)
          .input('kind',sql.VarChar(30),providerProof.kind)
          .input('merchant',sql.VarChar(50),providerProof.winnerMerchantId||null)
          .input('observed',sql.DateTime2(3),new Date(providerProof.observedAtUtc))
          .input('received',sql.DateTime2(3),now)
          .input('hash',sql.Char(64),proofPolicy.hash(providerProof))
          .input('diagnostic',sql.VarChar(50),providerProof.trust==='DIRECT_PAGE_OBSERVATION'?'DIRECT_PAGE_OBSERVATION':'PROVIDER_ATTESTED').query(`
          INSERT dbo.PemsBbxObservations(Id,RunId,RequestId,SellerId,CatalogId,AsinCode,Marketplace,
            ContextKey,Provider,Kind,WinnerMerchantId,Diagnostic,ReceivedAtUtc,ObservedAtUtc,PayloadHash)
          VALUES(@id,@run,@request,@seller,@catalog,@asin,'amazon.in',
            @context,'R5_TRUSTED_ADAPTER',@kind,@merchant,@diagnostic,@received,@observed,@hash);`);
        proofId=generateId();
        await tx.request().input('id',sql.VarChar(50),proofId).input('job',sql.VarChar(50),job.Id)
          .input('obs',sql.VarChar(50),observationId).input('adapter',sql.VarChar(50),providerProof.adapterKey)
          .input('request',sql.VarChar(100),providerProof.providerRequestId)
          .input('context',sql.VarChar(40),config.context)
          .input('started',sql.DateTime2(3),new Date(providerProof.requestStartedAtUtc))
          .input('observed',sql.DateTime2(3),new Date(providerProof.observedAtUtc))
          .input('captured',sql.DateTime2(3),now)
          .input('hash',sql.Char(64),job.PolicyHash).input('payload',sql.Char(64),proofPolicy.hash(providerProof)).query(`
          INSERT dbo.PemsR5TrustedProofs(Id,JobId,ObservationId,AdapterKey,ProviderRequestId,
            ContextKey,RequestStartedAtUtc,ObservedAtUtc,CapturedAtUtc,PinnedPolicyHash,PayloadHash)
          VALUES(@id,@job,@obs,@adapter,@request,@context,@started,@observed,@captured,@hash,@payload);`);
      }
      await tx.request().input('id',sql.VarChar(50),generateId())
        .input('job',sql.VarChar(50),job.Id).input('attempt',sql.Int,job.AttemptCount)
        .input('decision',sql.VarChar(32),verdict.decision)
        .input('diagnostic',sql.VarChar(100),bounded(verdict.reason))
        .input('proof',sql.VarChar(50),proofId).query(`
        INSERT dbo.PemsR5VerificationAttempts(Id,JobId,AttemptNumber,Decision,Diagnostic,ProofId)
        VALUES(@id,@job,@attempt,@decision,@diagnostic,@proof);`);
      const previous=(await tx.request().input('job',sql.VarChar(50),job.Id).query(`
        SELECT TOP(5) Decision FROM dbo.PemsR5VerificationAttempts WHERE JobId=@job
        ORDER BY AttemptNumber DESC;`)).recordset.map(x=>x.Decision);
      const successes=previous.findIndex(s=>s!=='WON')<0?previous.length:previous.findIndex(s=>s!=='WON');
      const won=verdict.decision==='WON'&&successes>=config.requiredSuccesses;
      const terminal=job.AttemptCount>=job.MaxAttempts || expired ||
        now.getTime()+config.retryIntervalMinutes*60000>new Date(job.DeadlineAtUtc).getTime();
      const next=won?'RECOVERED':terminal?'ESCALATED':'RETRY';
      if(verdict.decision==='LOST'||verdict.decision==='NO_FEATURED_OFFER'){
        const exists=(await tx.request().input('seller',sql.VarChar(50),work.SellerId)
          .input('market',sql.VarChar(50),work.Marketplace)
          .input('catalog',sql.VarChar(50),work.CatalogId).query(`
          SELECT TOP(1) Id FROM dbo.PemsTaskIncidents WITH(UPDLOCK,HOLDLOCK)
          WHERE SellerId=@seller AND Marketplace=@market AND CatalogId=@catalog
            AND SignalCode='BUY_BOX' AND ClosedAtUtc IS NULL;`)).recordset[0];
        if(!exists){
          const incidentId=generateId();
          await tx.request().input('id',sql.VarChar(50),incidentId).input('item',sql.VarChar(50),work.Id)
            .input('seller',sql.VarChar(50),work.SellerId).input('market',sql.VarChar(50),work.Marketplace)
            .input('catalog',sql.VarChar(50),work.CatalogId).query(`
            INSERT dbo.PemsTaskIncidents(Id,OpeningItemId,SellerId,Marketplace,CatalogId,SignalCode)
            VALUES(@id,@item,@seller,@market,@catalog,'BUY_BOX');`);
          await tx.request().input('id',sql.VarChar(50),work.Id).input('incident',sql.VarChar(50),incidentId).query(`
            UPDATE dbo.PemsR5BuyBoxItems SET IncidentId=@incident WHERE Id=@id AND IncidentId IS NULL;`);
          // Incident identity becomes immutable after first assignment.
        }
      }
      if(won){
        await tx.request().input('item',sql.VarChar(50),work.Id)
          .input('proof',sql.VarChar(50),proofId).query(`
          UPDATE dbo.PemsR5BuyBoxItems SET Outcome='VERIFIED',VerifiedProofId=@proof,
            OutcomeUpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@item AND Outcome IN('OPEN','ESCALATED');`);
        // Only evidence-backed recovery can close the shared open incident.
        await tx.request().input('seller',sql.VarChar(50),work.SellerId)
          .input('market',sql.VarChar(50),work.Marketplace)
          .input('catalog',sql.VarChar(50),work.CatalogId).query(`
          UPDATE dbo.PemsTaskIncidents SET ClosedAtUtc=SYSUTCDATETIME()
          WHERE SellerId=@seller AND Marketplace=@market AND CatalogId=@catalog
            AND SignalCode='BUY_BOX' AND ClosedAtUtc IS NULL;`);
      }else if(terminal){
        let reviewerId=null;
        try{
          const reviewer=await access.actor(tx,row.ReviewerId);
          assertCapability(reviewer,'tasks_approve');
          access.assertPortfolio(reviewer,await access.taskPortfolio(tx,row.Id),{active:true});
          reviewerId=reviewer.Id;
        }catch{/* Explicit configured fallback queue, never an arbitrary recipient. */}
        const reason=!accessOkay?'ROUTING_REQUIRED':
          verdict.decision==='LOST'||verdict.decision==='NO_FEATURED_OFFER'?'STILL_LOST':
          'VERIFICATION_UNAVAILABLE';
        await tx.request().input('id',sql.VarChar(50),generateId())
          .input('task',sql.VarChar(50),job.TaskInstanceId).input('item',sql.VarChar(50),job.ItemId)
          .input('submission',sql.VarChar(50),job.SubmissionId).input('reason',sql.VarChar(30),reason)
          .input('reviewer',sql.VarChar(50),reviewerId)
          .input('queue',sql.VarChar(100),config.fallbackQueue)
          .input('details',sql.NVarChar(sql.MAX),JSON.stringify({
            diagnostic:verdict.reason,attempts:job.AttemptCount,proofId,policyHash:job.PolicyHash,
            currentPermission:accessOkay?'VALID':'REVOKED'})).query(`
          IF NOT EXISTS(SELECT 1 FROM dbo.PemsR5Escalations WITH(UPDLOCK,HOLDLOCK)
            WHERE SubmissionId=@submission AND ItemId=@item)
            INSERT dbo.PemsR5Escalations(Id,TaskInstanceId,ItemId,SubmissionId,Reason,
              ReviewerId,FallbackQueue,DetailsJson)
            VALUES(@id,@task,@item,@submission,@reason,@reviewer,@queue,@details);`);
        await tx.request().input('item',sql.VarChar(50),work.Id).query(`
          UPDATE dbo.PemsR5BuyBoxItems SET Outcome='ESCALATED',
            OutcomeUpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@item AND Outcome IN('OPEN','ESCALATED');`);
      }
      await tx.request().input('id',sql.VarChar(50),job.Id).input('state',sql.VarChar(14),next)
        .input('diagnostic',sql.VarChar(70),bounded(verdict.reason))
        .input('proof',sql.VarChar(50),won?proofId:null)
        .input('next',sql.DateTime2(3),new Date(now.getTime()+config.retryIntervalMinutes*60000)).query(`
        UPDATE dbo.PemsR5VerificationJobs SET State=@state,LeaseToken=NULL,LeaseUntilUtc=NULL,
          LastDiagnostic=@diagnostic,VerifiedProofId=@proof,NextAttemptAtUtc=@next,
          UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id;`);
      await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,
        actorId:'SYSTEM_R5',action:won?'R5_VERIFIED_RECOVERY':terminal?'R5_VERIFICATION_ESCALATED':'R5_VERIFICATION_RETRY',
        details:{jobId:job.Id,itemId:job.ItemId,decision:verdict.decision,reason:verdict.reason,
          attempt:job.AttemptCount,proofId,source:'TRUSTED_PROVIDER_GATE'}});
      // Migration119 only accepts invalidations from a transaction that
      // owns the exact task write grant. A system worker must obey that rule.
      await grantWrite(tx,sql,row.Id);
      // R4 outbox uniqueness includes the unchanged parent task revision.
      // A verification attempt is NOT an employee edit, so preserve the
      // task revision while making each job/attempt event uniquely identifiable.
      const eventId=job.Id+'_'+job.AttemptCount;
      const eventType=(won?'R5_WON_':terminal?'R5_ESC_':'R5_RETRY_')+eventId;
      await outbox.append(tx,sql,row,row.ReplacementRevision,eventType);
      await revokeWrite(tx,sql,row.Id);
      return {processed:true,state:next,decision:verdict.decision,reason:verdict.reason,proofId};
    });
  }
  async function runOnce(options={}){
    if(!enabled())return {processed:false,disabled:true};
    const job=await claim(options);
    if(!job)return {processed:false};
    let context,verification={status:'UNAVAILABLE',diagnostic:'NO_APPROVED_PROVIDER_ADAPTER'};
    try{
      context=await scope(job);
      if(providerEnabled()&&typeof provider.verifyOffer==='function'){
        verification=await provider.verifyOffer({
          jobId:job.Id,taskId:context.taskId,itemId:context.itemId,
          sellerId:context.sellerId,marketplace:context.marketplace,
          catalogId:context.catalogId,asinCode:context.asinCode,
          context:context.config.context,catalogMonitoring:context.config.catalogMonitoring===true,merchantIds:context.merchantIds,
          submittedAtUtc:new Date(context.submittedAtUtc).toISOString(),
          requestStartedAtUtc:new Date().toISOString()
        });
      }
    }catch(err){
      verification={status:'UNAVAILABLE',diagnostic:'CURRENT_SCOPE_OR_PROVIDER_UNAVAILABLE'};
    }
    return finalize(job,verification);
  }
  return {claim,scope,finalize,runOnce};
}
let worker,stopped=false,active=false,timer;
function startWorker({logger=require('../../utils/logger'),intervalMs=60000}={}){
  if(worker||!enabled()||stopped)return false;
  const db=require('../../database/db');
  worker=makeVerificationR5({...db,provider:trustedProvider.makeProvider(),resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
    security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
  async function tick(){
    if(active||!enabled())return;
    active=true;
    try{
      for(let n=0;n<10;n++){
        const result=await worker.runOnce();
        if(!result.processed)break;
      }
    }catch(err){logger.error('R5 verification worker failed',{error:err.message});}
    finally{active=false;}
  }
  timer=setInterval(tick,intervalMs);timer.unref?.();
  void tick();
  return true;
}
function stopWorker(){stopped=true;if(timer)clearInterval(timer);worker=null;timer=null;}
module.exports={enabled,providerEnabled,providerConfiguration,makeVerificationR5,startWorker,stopWorker};
