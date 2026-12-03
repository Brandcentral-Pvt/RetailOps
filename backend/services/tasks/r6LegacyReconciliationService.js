'use strict';

// R6.4 reconciles existing R6 verification evidence against the original
// OosIncidents owner, active catalog and historical OOS observations.
// It NEVER updates OosIncidents, schedules scraping or certifies an adapter.
const {randomUUID}=require('node:crypto');
const contracts=require('./canonicalContracts');
const source=require('./r6OosPolicy');
const policy=require('./r6CutoverPolicy');
const {makeAccess,assertTask,assertCapability}=require('./currentAccess');
const {makePersistence,error,missing,forbidden,conflict,invalid,pagination}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {grantWrite,revokeWrite}=require('../pems/replacementExecutionPersistence');
const outbox=require('../pems/replacementOutbox');
const {GUARDS}=require('../../migrations/128_tasks_r6_legacy_reconciliation');
const newId=()=>randomUUID().replace(/-/g,'').slice(0,24);
const enabled=()=>process.env.TASKS_R6_OOS_ENABLED==='true'&&
  process.env.TASKS_R6_RECONCILIATION_ENABLED==='true';
const dataSafe=v=>v&&typeof v.toISOString==='function'?v.toISOString():v||null;
const mapRecord=row=>{
  const item={
    itemId:row.itemId,incidentId:row.incidentId,
    sellerId:row.sellerId,marketplace:row.marketplace,
    catalogId:row.catalogId,asin:row.asin,
    catalogStatus:row.catalogStatus,catalogSellerId:row.catalogSellerId,
    catalogAsin:row.catalogAsin,sellerActive:Boolean(row.sellerActive),
    sellerMarketplace:row.sellerMarketplace,taskStatus:row.taskStatus,
    outcome:row.outcome,verificationState:row.verificationState,
    proofId:row.proofId,proofSource:row.proofSource,
    proofSellerId:row.proofSellerId,proofMarketplace:row.proofMarketplace,
    proofCatalogId:row.proofCatalogId,proofAsin:row.proofAsin,
    proofPolicyHash:row.proofPolicyHash,proofAdapterKey:row.proofAdapterKey,
    proofObservedAtUtc:dataSafe(row.proofObservedAtUtc),
    proofReceivedAtUtc:dataSafe(row.proofReceivedAtUtc),
    proofRequestStartedAtUtc:dataSafe(row.proofRequestStartedAtUtc),
    proofJobSubmissionId:row.proofJobSubmissionId,
    submissionId:row.submissionId,
    submittedAtUtc:dataSafe(row.submittedAtUtc)
  };
  const legacy=row.legacyId?{
    Id:row.legacyId,SellerId:row.legacySellerId,Channel:row.legacyChannel,
    AsinCode:row.legacyAsin,Status:row.legacyStatus,
    EpisodeKey:row.legacyEpisodeKey,UpdatedAt:dataSafe(row.legacyUpdatedAt)
  }:null;
  const observation=row.observationId?{
    Id:row.observationId,Source:row.observationSource,
    SourceTimestamp:dataSafe(row.observationAtUtc),
    RawQuantity:row.rawQuantity,
    RawAvailability:row.rawAvailability,
    RawStatus:row.rawStatus
  }:null;
  return {item,legacy,observation};
};

function makeLegacyReconciliation({sql,getPool,resolveAccessProfile,security,
  explicitSeller,generateId=newId,control,clock=()=>new Date()}={}){
  const db=makePersistence({sql,getPool,generateId});
  const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
  const dependencies={security,explicitSeller};
  async function schema(tx){
    await db.schemaReady(tx);
    const guards=GUARDS.map(([table,trigger])=>({table,trigger}));
    try{
      const ready=(await tx.request()
        .input('migration',sql.NVarChar(200),'128_tasks_r6_legacy_reconciliation.js')
        .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(
          "IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready; "+
          "ELSE SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration) "+
          "OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g "+
          "LEFT JOIN sys.triggers t ON t.name=g.[trigger] "+
          "AND t.parent_id=OBJECT_ID('dbo.'+g.[table],'U') "+
          "WHERE t.object_id IS NULL OR t.is_disabled=1) "+
          "THEN 0 ELSE 1 END ready"
        )).recordset[0]?.ready;
      if(ready!==1)throw new Error('R6 reconciliation migration or integrity guards unavailable');
    }catch(cause){
      throw Object.assign(error('TASKS_R6_RECONCILIATION_SCHEMA_UNAVAILABLE',
        'Legacy OOS reconciliation is not installed.',503),{cause});
    }
  }
  async function transaction(write,fn){
    if(!enabled())throw error('TASKS_R6_RECONCILIATION_DISABLED',
      'R6 legacy OOS reconciliation is not activated.',409);
    return db.transaction(async tx=>{
      await schema(tx);
      if(write)await runtime.assertAllowed('write',{transaction:tx,force:true});
      return fn(tx);
    });
  }
  async function authorization(tx,actorId,taskId,mode='view'){
    const user=await access.actor(tx,actorId);
    assertCapability(user,'tasks_view');
    const row=(await tx.request().input('task',sql.VarChar(50),contracts.id(taskId)).query(
      "SELECT t.Id,t.Status,t.ReplacementRevision,t.ReplacementVersionId,"+
      "t.AssignedTo,t.ReviewerId,p.ConfigJson,p.ConfigHash "+
      "FROM dbo.PemsTaskInstances t WITH(UPDLOCK,HOLDLOCK) "+
      "JOIN dbo.PemsR6OosPolicies p ON p.VersionId=t.ReplacementVersionId "+
      "JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId "+
      "WHERE t.Id=@task AND v.ProfileKey='OOS_REPLENISHMENT'"
    )).recordset[0];
    if(!row)throw missing('Exact canonical OOS task not found.');
    const config=source.policy(JSON.parse(row.ConfigJson));
    if(source.hash(config)!==row.ConfigHash)
      throw error('TASKS_R6_INTEGRITY','Published source contract hash changed.',503);
    const sellers=await access.taskPortfolio(tx,row.Id);
    // This is a reviewer-owned reconciliation operation. Even a global
    // manager cannot impersonate an independent assigned reviewer.
    if(mode==='review'&&(row.ReviewerId!==user.Id||row.AssignedTo===user.Id))
      throw forbidden();
    assertTask(user,row,sellers,mode,dependencies);
    if(mode==='review')access.assertPortfolio(user,sellers,{active:true});
    return {user,row,config,sellers};
  }
  function selection(){
    return [
      "SELECT i.Id itemId,i.SellerId sellerId,i.Marketplace marketplace,",
      "i.CatalogId catalogId,i.AsinCode asin,i.LegacyIncidentId incidentId,",
      "t.Status taskStatus,",
      "cat.Status catalogStatus,cat.SellerId catalogSellerId,cat.AsinCode catalogAsin,",
      "seller.IsActive sellerActive,seller.Marketplace sellerMarketplace,",
      "outcome.State outcome,outcome.VerifiedProofId proofId,",
      "job.State verificationState,job.SubmissionId proofJobSubmissionId,",
      "proof.SourceKey proofSource,proof.SellerId proofSellerId,",
      "proof.Marketplace proofMarketplace,proof.CatalogId proofCatalogId,",
      "proof.AsinCode proofAsin,proof.PolicyHash proofPolicyHash,",
      "proof.AdapterKey proofAdapterKey,proof.ObservedAtUtc proofObservedAtUtc,",
      "proof.ReceivedAtUtc proofReceivedAtUtc,",
      "proof.RequestStartedAtUtc proofRequestStartedAtUtc,",
      "latestSubmission.Id submissionId,latestSubmission.SubmittedAtUtc submittedAtUtc,",
      "old.Id legacyId,old.SellerId legacySellerId,old.Channel legacyChannel,",
      "old.AsinCode legacyAsin,old.Status legacyStatus,",
      "old.EpisodeKey legacyEpisodeKey,old.UpdatedAt legacyUpdatedAt,",
      "obs.Id observationId,obs.Source observationSource,",
      "obs.SourceTimestamp observationAtUtc,obs.RawQuantity rawQuantity,",
      "obs.RawAvailability rawAvailability,obs.RawStatus rawStatus",
      "FROM dbo.PemsR6OosItems i",
      "JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId",
      "LEFT JOIN dbo.Asins cat ON cat.Id=i.CatalogId",
      "LEFT JOIN dbo.Sellers seller ON seller.Id=i.SellerId",
      "LEFT JOIN dbo.OosIncidents old ON old.Id=i.LegacyIncidentId",
      "LEFT JOIN dbo.PemsR6ItemOutcomes outcome ON outcome.ItemId=i.Id",
      "LEFT JOIN dbo.PemsR6TrustedStockProofs proof ON proof.Id=outcome.VerifiedProofId",
      "LEFT JOIN dbo.PemsR6VerificationJobs job ON job.Id=proof.JobId",
      "OUTER APPLY(SELECT TOP(1) s.Id,s.SubmittedAtUtc FROM dbo.PemsR6OosSubmissions s",
      "WHERE s.TaskInstanceId=i.TaskInstanceId ORDER BY s.TaskRevision DESC) latestSubmission",
      // Historical rows are only selected through an actual run with exact
      // seller, marketplace, ASIN and valid observation row. They are never
      // substituted for an independently certified stock provider.
      "OUTER APPLY(SELECT TOP(1) o.Id,o.Source,o.SourceTimestamp,o.RawQuantity,",
      "o.RawAvailability,o.RawStatus FROM dbo.OosObservations o",
      "JOIN dbo.OosRuns run ON run.Id=o.RunId AND run.SellerId=i.SellerId",
      "AND run.Channel=i.Marketplace",
      "WHERE o.SellerId=i.SellerId AND o.Channel=i.Marketplace",
      "AND o.AsinCode=i.AsinCode AND o.IsValid=1",
      "ORDER BY CASE WHEN o.SourceTimestamp IS NULL THEN 1 ELSE 0 END,",
      "o.SourceTimestamp DESC,o.CreatedAt DESC,o.Id DESC) obs"
    ].join(' ');
  }
  async function loadRecords(tx,taskId,itemId=null,page=1,limit=25){
    const req=tx.request().input('task',sql.VarChar(50),taskId)
      .input('item',sql.VarChar(50),itemId||'')
      .input('skip',sql.Int,(page-1)*limit)
      .input('take',sql.Int,limit);
    const query=selection()+" WHERE i.TaskInstanceId=@task AND (@item='' OR i.Id=@item) "+
      "ORDER BY i.SellerId,i.AsinCode,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY";
    return (await req.query(query)).recordset;
  }
  async function latestReviews(tx,taskId,itemIds){
    if(!itemIds.length)return [];
    return (await tx.request().input('task',sql.VarChar(50),taskId)
      .input('items',sql.NVarChar(sql.MAX),JSON.stringify(itemIds)).query(
      "WITH ranked AS(SELECT r.Id id,r.ItemId itemId,r.IncidentId incidentId,"+
      "r.ProofId proofId,r.Decision decision,r.Reason reason,"+
      "r.SnapshotHash snapshotHash,r.ReviewedBy reviewerId,"+
      "r.ReviewedAtUtc reviewedAtUtc,"+
      "ROW_NUMBER() OVER(PARTITION BY r.ItemId ORDER BY r.ReviewedAtUtc DESC,r.Id DESC) rn "+
      "FROM dbo.PemsR6LegacyReconciliationReviews r "+
      "JOIN OPENJSON(@items) x ON x.value=r.ItemId "+
      "WHERE r.TaskInstanceId=@task) "+
      "SELECT id,itemId,incidentId,proofId,decision,reason,snapshotHash,"+
      "reviewerId,reviewedAtUtc FROM ranked WHERE rn=1"
    )).recordset;
  }
  function evaluated(row,config,hash,now){
    const original=mapRecord(row);
    return policy.assess({...original,config,policyHash:hash,atUtc:now});
  }
  async function status({actorId}){
    // A disabled module must still avoid a cross-portfolio status signal.
    const pool=await getPool();
    const tx=new sql.Transaction(pool);
    await tx.begin();
    try{
      const actor=await access.actor(tx,actorId);
      assertCapability(actor,'tasks_view');
      await tx.commit();
    }catch(e){await tx.rollback().catch(()=>{});throw e;}
    return {enabled:enabled(),profileKey:'OOS_REPLENISHMENT',
      reviewOnly:true,liveProviderCertified:false,automatedLegacyClosure:false,
      legacyClosureEnabled:false};
  }
  async function preview({actorId,taskId,page=1,limit=25}){
    const p=pagination(page,limit);
    if(p.limit>50)throw invalid('Reconciliation page size cannot exceed 50.');
    return transaction(false,async tx=>{
      const {row,config}=await authorization(tx,actorId,taskId,'view');
      const records=await loadRecords(tx,row.Id,null,p.page,p.limit);
      const total=Number((await tx.request().input('task',sql.VarChar(50),row.Id).query(
        "SELECT COUNT_BIG(*) n FROM dbo.PemsR6OosItems WHERE TaskInstanceId=@task"
      )).recordset[0].n);
      const now=clock().toISOString();
      const reviews=await latestReviews(tx,row.Id,records.map(r=>r.itemId));
      const last=new Map();
      for(const r of reviews)if(!last.has(r.itemId))last.set(r.itemId,r);
      const items=records.map(rec=>{
        const assessed=evaluated(rec,config,row.ConfigHash,now);
        const review=last.get(rec.itemId)||null;
        return {...assessed,itemId:rec.itemId,incidentId:rec.incidentId,
          asin:rec.asin,sellerId:rec.sellerId,marketplace:rec.marketplace,
          proofObservedAtUtc:dataSafe(rec.proofObservedAtUtc),
          latestReview:review};
      });
      const matched=items.filter(x=>x.evidenceMatched).length;
      const missing=items.filter(x=>x.blockers.includes('NO_SEALED_R6_RECOVERY')).length;
      const contradicting=items.filter(x=>x.blockers.some(b=>
        b.startsWith('NEWER_LEGACY'))).length;
      return {taskId:row.Id,taskRevision:row.ReplacementRevision,
        currentAtUtc:now,items,pagination:{page,limit,total,hasMore:page*limit<total},
        pageSummary:{evidenceMatched:matched,missingR6Proof:missing,conflictingHistory:contradicting,
          held:items.length-matched},
        liveProviderCertified:false,automatedLegacyClosure:false,
        guidance:'Historical evidence review only. No live certified provider or authorized automatic closure path is installed.'};
    });
  }
  async function preflight({actorId,taskId}){
    return transaction(false,async tx=>{
      const {row,config,sellers}=await authorization(tx,actorId,taskId,'view');
      const count=Number((await tx.request()
        .input('task',sql.VarChar(50),row.Id).query(
        "SELECT COUNT_BIG(*) n FROM dbo.PemsR6OosItems WHERE TaskInstanceId=@task"
      )).recordset[0]?.n||0);
      // R6.2 limits a task to 200 pinned incidents. Refuse an unexpectedly
      // large task instead of making a damaging unbounded OOS history scan.
      if(count>200)throw error('TASKS_R6_RECONCILIATION_SCOPE_TOO_LARGE',
        'Split or reconcile the unusually large task scope before a cutover dry run.',409);
      const records=await loadRecords(tx,row.Id,null,1,Math.max(count,1));
      if(records.length!==count)throw conflict('Incident source scope changed during cutover preflight.');
      const now=clock().toISOString();
      const reviewed=await latestReviews(tx,row.Id,records.map(r=>r.itemId));
      const latest=new Map(reviewed.map(r=>[r.itemId,r]));
      const blockers={},bySeller={};
      let evidenceMatched=0,held=0,acknowledged=0,legacyOpen=0,legacyClosed=0;
      const signatures=[];
      for(const record of records){
        const result=evaluated(record,config,row.ConfigHash,now);
        signatures.push({itemId:record.itemId,snapshotHash:result.snapshotHash,
          status:result.status,blockers:result.blockers});
        if(result.evidenceMatched)evidenceMatched++;else held++;
        if(record.legacyStatus==='OPEN')legacyOpen++;
        else if(record.legacyId)legacyClosed++;
        const current=latest.get(record.itemId);
        if(current?.decision==='ACKNOWLEDGED'&&result.evidenceMatched&&
          current.snapshotHash===result.snapshotHash)acknowledged++;
        const seller=record.sellerId;
        if(!bySeller[seller])bySeller[seller]={total:0,matched:0,held:0};
        bySeller[seller].total++;
        if(result.evidenceMatched)bySeller[seller].matched++;
        else bySeller[seller].held++;
        for(const reason of result.blockers){
          // Source certification is an explicitly separate release gate.
          blockers[reason]=(blockers[reason]||0)+1;
        }
      }
      signatures.sort((a,b)=>a.itemId.localeCompare(b.itemId));
      return {taskId:row.Id,versionId:row.ReplacementVersionId,
        currentRevision:row.ReplacementRevision,evaluatedAtUtc:now,
        total:count,authorizedSellers:sellers.length,
        summary:{evidenceMatched,held,acknowledged,legacyOpen,legacyClosed},
        blockerCounts:blockers,
        sellerSummary:Object.entries(bySeller).map(([sellerId,result])=>({sellerId,...result}))
          .sort((a,b)=>a.sellerId.localeCompare(b.sellerId)),
        reportHash:source.hash({taskId:row.Id,versionId:row.ReplacementVersionId,
          policyHash:row.ConfigHash,signatures}),
        liveProviderCertified:false,cutoverReady:false,automatedLegacyClosure:false,
        advice:'This is a dry run. Certified independent provider and authorized legacy closure are unavailable.'};
    });
  }
  async function review({actorId,taskId,requestId,expectedRevision,review}){
    const command=contracts.command({requestId,expectedRevision});
    const input=policy.decision(review);
    return transaction(true,async tx=>{
      const {user,row,config}=await authorization(tx,actorId,taskId,'review');
      const receipt=await db.receipt(tx,'R6_RECON_REVIEW',row.Id,user.Id,command,input);
      if(receipt.replay)return receipt.replay;
      if(row.ReplacementRevision!==expectedRevision||
         !['SUBMITTED','APPROVED'].includes(row.Status))
        throw conflict('OOS reconciliation requires a current sealed submission and reviewer state.');
      const records=await loadRecords(tx,row.Id,input.itemId,1,2);
      if(records.length!==1)throw missing('Exact OOS incident no longer belongs to this task.');
      const candidate=evaluated(records[0],config,row.ConfigHash,clock().toISOString());
      if(candidate.snapshotHash!==input.snapshotHash)
        throw conflict('OOS source or incident changed. Refresh the current evidence before reviewing.');
      if(input.decision==='ACKNOWLEDGED'&&!candidate.evidenceMatched)
        throw conflict('Cannot acknowledge mismatched, stale or missing independent source evidence.');
      // ACKNOWLEDGED means an independent reviewer inspected the pinned facts.
      // It is never a certification, a provider approval, or legacy closure.
      const mapped=mapRecord(records[0]);
      if(!mapped.item.submissionId)
        throw conflict('OOS reconciliation needs a durable latest submission.');
      if(input.decision==='ACKNOWLEDGED'&&
         mapped.item.proofJobSubmissionId!==mapped.item.submissionId)
        throw conflict('Recovered proof belongs to an older submission.');
      await grantWrite(tx,sql,row.Id);
      const id=generateId();
      const details={...candidate,reason:input.reason,
        recordedBy:user.Id,recordedAs:input.decision,legacyCaseUnchanged:true};
      await tx.request().input('id',sql.VarChar(50),id)
        .input('task',sql.VarChar(50),row.Id)
        .input('item',sql.VarChar(50),input.itemId)
        .input('incident',sql.VarChar(50),mapped.item.incidentId)
        .input('submission',sql.VarChar(50),mapped.item.submissionId)
        .input('proof',sql.VarChar(50),candidate.evidenceMatched?mapped.item.proofId:null)
        .input('hash',sql.Char(64),input.snapshotHash)
        .input('request',sql.VarChar(50),command.requestId)
        .input('decision',sql.VarChar(22),input.decision)
        .input('reason',sql.NVarChar(1200),input.reason)
        .input('details',sql.NVarChar(sql.MAX),JSON.stringify(details))
        .input('actor',sql.VarChar(50),user.Id).query(
          "INSERT dbo.PemsR6LegacyReconciliationReviews("+
          "Id,TaskInstanceId,ItemId,IncidentId,SubmissionId,ProofId,"+
          "SnapshotHash,RequestId,Decision,Reason,DetailsJson,ReviewedBy) "+
          "VALUES(@id,@task,@item,@incident,@submission,@proof,@hash,@request,"+
          "@decision,@reason,@details,@actor)"
        );
      await db.audit(tx,{kind:'TASK',resourceId:row.Id,taskId:row.Id,
        actorId:user.Id,action:'R6_LEGACY_RECONCILIATION_'+input.decision,
        details:{itemId:input.itemId,incidentId:mapped.item.incidentId,
          evidenceHash:input.snapshotHash,reviewId:id,legacyClosure:false}});
      await outbox.append(tx,sql,row,row.ReplacementRevision,'R6_RECON_'+id);
      await revokeWrite(tx,sql,row.Id);
      return db.putReceipt(tx,'R6_RECON_REVIEW',row.Id,user.Id,command,receipt.payloadHash,
        {id,taskId:row.Id,itemId:input.itemId,incidentId:mapped.item.incidentId,
          decision:input.decision,reviewedBy:user.Id,legacyStatus:mapped.legacy?.Status||'MISSING',
          legacyClosed:false,providerCertified:false});
    });
  }
  return {status,preview,preflight,review};
}
let live;
function service(){
 if(!live){
  const db=require('../../database/db');
  live=makeLegacyReconciliation({...db,
    resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
    security:require('../sellerSecurity'),
    explicitSeller:require('../adsCanonicalScope').explicitSeller});
 }
 return live;
}
module.exports={enabled,makeLegacyReconciliation,
  status:args=>service().status(args),
  preview:args=>service().preview(args),
  preflight:args=>service().preflight(args),
  review:args=>service().review(args)};
