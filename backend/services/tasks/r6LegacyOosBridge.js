'use strict';

// R6 continuation: read-only, current-permission view of historical OOS.
// Never creates tasks, writes incidents or certifies recovered inventory.
const { randomUUID } = require('node:crypto');
const contracts = require('./canonicalContracts');
const { makeAccess, assertCapability, assertTask } = require('./currentAccess');
const { makePersistence, invalid, forbidden, missing, pagination, error } = require('./corePersistence');

const enabled = () => process.env.TASKS_R6_LEGACY_BRIDGE_ENABLED === 'true';
const mkId = () => randomUUID().replace(/-/g, '').slice(0, 24);

function verifyBindingScope(sellers, bindings, normalizeMarketplace) {
  const portfolio = new Map(sellers.map(s => [String(s.Id), normalizeMarketplace(s.Marketplace)]));
  if (!portfolio.size) throw forbidden();
  const covered = new Set(), seen = new Set(), problems = [];
  for (const binding of bindings) {
    const sellerId = String(binding.sellerId || '');
    const marketplace = normalizeMarketplace(binding.marketplace);
    if (!portfolio.has(sellerId) || portfolio.get(sellerId) !== marketplace) throw forbidden();
    const key = sellerId + ':' + marketplace;
    if (seen.has(key)) problems.push({bindingId:binding.id,reason:'DUPLICATE_SELLER_CHANNEL'});
    seen.add(key);
    covered.add(sellerId);
    if (!binding.linked) problems.push({bindingId:binding.id,reason:'RUN_MISSING_OR_SCOPE_MISMATCH'});
  }
  for (const seller of sellers) {
    if (!covered.has(String(seller.Id)))
      problems.push({sellerId:seller.Id,reason:'NO_LEGACY_RUN_BINDING'});
  }
  return {bindings:bindings.length,boundSellers:covered.size,problems,safeToCutOver:false};
}

function normalizeRunRow(row) {
  return {
    id:row.id,sellerId:row.sellerId,marketplace:row.channel,
    state:row.state,legacyRunId:row.legacyRunId,linked:Boolean(row.linked),
    runDate:row.linked?row.runDate:null,
    runStatus:row.linked?row.runStatus:null
  };
}

function makeLegacyOosBridge({sql,getPool,resolveAccessProfile,security,explicitSeller}={}) {
  const db = makePersistence({sql,getPool,generateId:mkId});
  const access = makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const dependencies = {security,explicitSeller};

  async function current(tx,actorId) {
    const actor = await access.actor(tx,actorId);
    assertCapability(actor,'tasks_view');
    return actor;
  }

  async function status({actorId}) {
    return db.transaction(async tx=>{
      await current(tx,actorId);
      return {enabled:enabled(),profileKey:'OOS_REPLENISHMENT',
        legacyReadOnly:true,canonicalR6ExecutionEnabled:false,
        certifiedRecoveryEnabled:false};
    });
  }

  async function continuity({actorId,taskId,page=1,limit=25}) {
    if(!enabled())throw error('TASKS_R6_BRIDGE_DISABLED','R6 legacy continuity is disabled.',409);
    const p=pagination(page,limit);
    if(p.limit>50)throw invalid('R6 OOS page size must not exceed 50.');
    taskId=contracts.id(taskId);
    return db.transaction(async tx=>{
      const actor=await current(tx,actorId);
      const task=(await tx.request().input('task',sql.VarChar(50),taskId).query(
        "SELECT i.Id,i.Status,i.Title,i.AssignedTo,i.ReviewerId,t.TaskCode "+
        "FROM dbo.PemsTaskInstances i WITH(HOLDLOCK) JOIN dbo.PemsTaskTemplates t ON t.Id=i.TemplateId "+
        "WHERE i.Id=@task AND (t.TaskCode='OOS-RECON-001' OR EXISTS("+
        "SELECT 1 FROM dbo.PemsTaskTemplateProfiles cp "+
        "WHERE cp.TemplateId=i.TemplateId AND cp.ProfileKey='OOS_REPLENISHMENT'))"
      )).recordset[0];
      if(!task)throw missing('The requested task is not an OOS monitoring task.');
      const sellers=await access.taskPortfolio(tx,taskId);
      assertTask(actor,task,sellers,'view',dependencies);
      // A run is linked only when its run ID, seller, channel and optional
      // stored task ID all agree with this task's existing binding.
      const bound=(await tx.request().input('task',sql.VarChar(50),taskId).query(
        "SELECT b.Id id,b.SellerId sellerId,b.Channel channel,b.State state, "+
        "b.OosRunId legacyRunId,CASE WHEN r.Id IS NULL THEN 0 ELSE 1 END linked, "+
        "r.RunDate runDate,r.Status runStatus FROM dbo.OosTaskBindings b "+
        "LEFT JOIN dbo.OosRuns r ON r.Id=b.OosRunId AND r.SellerId=b.SellerId "+
        "AND r.Channel=b.Channel AND (r.TaskInstanceId IS NULL OR r.TaskInstanceId=b.TaskInstanceId) "+
        "WHERE b.TaskInstanceId=@task ORDER BY b.SellerId,b.Channel,b.Id"
      )).recordset;
      const bindings=bound.map(normalizeRunRow);
      const overview=verifyBindingScope(sellers,bindings,security.market);
      // The new bridge never infers time from CreatedAt/receipt timestamps.
      const sources=(await tx.request().input('task',sql.VarChar(50),taskId).query(
        "SELECT o.Source source,COUNT_BIG(*) records, "+
        "SUM(CASE WHEN o.SourceTimestamp IS NULL THEN CONVERT(bigint,1) ELSE CONVERT(bigint,0) END) withoutObservationTime, "+
        "MAX(o.SourceTimestamp) latestObservedAtUtc FROM dbo.OosObservations o "+
        "WHERE o.IsValid=1 AND EXISTS(SELECT 1 FROM dbo.OosTaskBindings b "+
        "JOIN dbo.OosRuns r ON r.Id=b.OosRunId AND r.SellerId=b.SellerId "+
        "AND r.Channel=b.Channel AND (r.TaskInstanceId IS NULL OR r.TaskInstanceId=b.TaskInstanceId) "+
        "WHERE b.TaskInstanceId=@task AND o.RunId=r.Id AND o.SellerId=b.SellerId AND o.Channel=b.Channel) "+
        "GROUP BY o.Source ORDER BY o.Source"
      )).recordset.map(s=>({source:s.source,records:Number(s.records),
        withoutObservationTime:Number(s.withoutObservationTime),
        latestObservedAtUtc:s.latestObservedAtUtc||null}));
      // Shared incidents are visible only in an exactly bound, authorized
      // seller/channel. There is no cross-run fallback to a nearby seller.
      const filter = "FROM dbo.OosIncidents i WHERE i.Status='OPEN' AND EXISTS("+
        "SELECT 1 FROM dbo.OosTaskBindings b JOIN dbo.OosRuns r ON r.Id=b.OosRunId "+
        "AND r.SellerId=b.SellerId AND r.Channel=b.Channel "+
        "AND (r.TaskInstanceId IS NULL OR r.TaskInstanceId=b.TaskInstanceId) "+
        "WHERE b.TaskInstanceId=@task AND b.SellerId=i.SellerId AND b.Channel=i.Channel)";
      const count=(await tx.request().input('task',sql.VarChar(50),taskId)
        .query("SELECT COUNT_BIG(*) total "+filter)).recordset[0];
      const incidents=(await tx.request().input('task',sql.VarChar(50),taskId)
        .input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(
        "SELECT i.Id id,i.SellerId sellerId,i.Channel marketplace,i.AsinCode asin,"+
        "i.Status status,i.OwnerId ownerId,i.CommunicationStatus communicationStatus,"+
        "i.NextAction nextAction,i.EtaDate etaDate,i.FollowUpDate followUpDate,i.OpenedAt openedAtUtc "+
        filter+" ORDER BY i.OpenedAt,i.Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY"
      )).recordset;
      return {
        task:{id:task.Id,title:task.Title,status:task.Status,reviewerId:task.ReviewerId},
        sellers:sellers.map(s=>({id:s.Id,marketplace:s.Marketplace})),
        overview,bindings,sources,incidents,
        pagination:{page:p.page,limit:p.limit,total:Number(count.total)},
        warning:'Read-only legacy history. Task review and seller ETA are not verified stock recovery.',
        recoveryCertification:'UNAVAILABLE_PENDING_TRUSTED_SOURCE'
      };
    });
  }
  return {status,continuity};
}

let live;
function service(){
  if(!live){
    const db=require('../../database/db');
    live=makeLegacyOosBridge({...db,
      resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
      security:require('../sellerSecurity'),
      explicitSeller:require('../adsCanonicalScope').explicitSeller});
  }
  return live;
}
module.exports={
  enabled,verifyBindingScope,normalizeRunRow,makeLegacyOosBridge,
  status:args=>service().status(args),
  continuity:args=>service().continuity(args)
};
