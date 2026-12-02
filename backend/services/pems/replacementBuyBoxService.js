'use strict';
const bbx=require('./replacementBuyBoxContract');
const error=(code,message,status=409)=>Object.assign(new Error(message),{code,status});
const fail=message=>error('TASK_BBX_INVALID',message,400);
function pinned(task){
  let v;try{v=JSON.parse(task.ViewDefinitionSnapshot);}catch{throw fail('Invalid pinned task snapshot.');}
  if(v.viewKey!=='BUY_BOX_V1')throw fail('This task does not use the Buy Box view.');
  return bbx.policy(v.buyBox);
}
function isBuyBox(task){
  try{return JSON.parse(task.ViewDefinitionSnapshot).viewKey==='BUY_BOX_V1';}catch{return false;}
}
// A single scoped projection drives paging, KPIs, action preconditions and
// submission. Freshness is evaluated at a pinned instant per transaction.
const projection=`
WITH projected AS (
 SELECT i.Id id,i.SellerId sellerId,i.CatalogId catalogId,i.AsinCode asin,i.Brand brand,i.Marketplace marketplace,
  b.SellerName sellerName,o.Id observationId,o.WinnerMerchantId winnerMerchantId,o.WinnerName winnerName,o.Kind candidateKind,
  o.ObservedAtUtc observedAt,o.ReceivedAtUtc receivedAt,o.Price price,o.Currency currency,o.Diagnostic diagnostic,
  a.Id actionId,a.ObservationId actionObservationId,a.ObservedState actionState,a.Reason reason,a.Disposition disposition,a.Note note,a.ActorId actionActor,a.CreatedAtUtc actionAt,a.TaskRevision actionRevision,
  CASE WHEN c.Id IS NULL OR ISNULL(c.Status,'')<>'Active' OR ISNULL(c.SellerPauseOwned,0)=1 THEN 'EXCLUDED'
       WHEN NOT EXISTS(SELECT 1 FROM OPENJSON(@mappings) WITH(sellerId varchar(50)) m WHERE m.sellerId=i.SellerId) THEN 'UNKNOWN'
       WHEN o.ObservedAtUtc IS NULL OR o.ObservedAtUtc<DATEADD(MINUTE,-@maxAge,@asOf) OR o.ObservedAtUtc>@asOf THEN 'UNKNOWN'
       WHEN o.Kind='NO_FEATURED_OFFER' THEN 'NO_FEATURED_OFFER'
       WHEN o.Kind<>'MARKED_WINNER' OR o.WinnerMerchantId IS NULL THEN 'UNKNOWN'
       WHEN EXISTS(SELECT 1 FROM OPENJSON(@mappings) WITH(sellerId varchar(50),merchantIds nvarchar(max) AS JSON) m CROSS APPLY OPENJSON(m.merchantIds) mi
          WHERE m.sellerId=i.SellerId AND mi.value COLLATE Latin1_General_100_BIN2=o.WinnerMerchantId COLLATE Latin1_General_100_BIN2) THEN 'WON'
       ELSE 'LOST' END outcome
 FROM dbo.PemsTaskCatalogItems i
 JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=i.TaskInstanceId AND b.SellerId=i.SellerId AND b.MarketplaceSnapshot=i.Marketplace
 LEFT JOIN dbo.Asins c ON c.Id=i.CatalogId AND c.SellerId=i.SellerId AND c.AsinCode=i.AsinCode
 OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsBbxObservations o WHERE o.SellerId=i.SellerId AND o.CatalogId=i.CatalogId AND o.AsinCode=i.AsinCode AND o.Marketplace=i.Marketplace AND o.ContextKey=@context AND o.ReceivedAtUtc<=@asOf ORDER BY o.ReceivedAtUtc DESC,o.Id DESC) o
 OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsBbxItemActions a WHERE a.TaskInstanceId=i.TaskInstanceId AND a.ItemId=i.Id ORDER BY a.TaskRevision DESC,a.Id DESC) a
 WHERE i.TaskInstanceId=@tid AND i.SignalCode='BUY_BOX'
), classified AS (
 SELECT *,CASE WHEN actionId IS NOT NULL AND actionRevision>@reworkAfter AND ISNULL(actionObservationId,'')=ISNULL(observationId,'') AND actionState=outcome AND disposition IN('ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER') THEN 1 ELSE 0 END actionCurrent FROM projected
)`;
function request(tx,sql,task,p,asOf){
  return tx.request().input('tid',sql.VarChar(50),task.Id).input('mappings',sql.NVarChar(sql.MAX),JSON.stringify(p.merchantMappings))
    .input('maxAge',sql.Int,p.maxObservationAgeMinutes).input('context',sql.VarChar(40),p.context).input('asOf',sql.DateTime2(3),asOf)
    .input('reworkAfter',sql.Int,task.ReplacementReworkAfterRevision||0);
}
function filters(q={}){
  const page=Number(q.page??1),limit=Number(q.limit??50);
  if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw fail('Invalid page or page size.');
  for(const key of ['search','sellerId','brand'])if(q[key]!=null&&(typeof q[key]!=='string'||q[key].length>150))throw fail('Invalid Buy Box filter.');
  if(q.outcome&&!['WON','LOST','NO_FEATURED_OFFER','UNKNOWN','EXCLUDED'].includes(q.outcome))throw fail('Unsupported outcome filter.');
  return {page,limit,search:q.search||'',sellerId:q.sellerId||'',brand:q.brand||'',outcome:q.outcome||''};
}
const summarySql=`SELECT COUNT_BIG(*) total,COALESCE(SUM(CASE WHEN outcome<>'EXCLUDED' THEN 1 ELSE 0 END),0) eligible,
 COALESCE(SUM(CASE WHEN outcome='WON' THEN 1 ELSE 0 END),0) won,
 COALESCE(SUM(CASE WHEN outcome='LOST' THEN 1 ELSE 0 END),0) lost,
 COALESCE(SUM(CASE WHEN outcome='NO_FEATURED_OFFER' THEN 1 ELSE 0 END),0) noFeaturedOffer,
 COALESCE(SUM(CASE WHEN outcome='UNKNOWN' THEN 1 ELSE 0 END),0) unknown,
 COALESCE(SUM(CASE WHEN outcome='EXCLUDED' THEN 1 ELSE 0 END),0) excluded,
 COALESCE(SUM(CASE WHEN outcome NOT IN('WON','EXCLUDED') AND actionCurrent=1 THEN 1 ELSE 0 END),0) actionsRecorded,
 COALESCE(SUM(CASE WHEN outcome NOT IN('WON','EXCLUDED') AND actionCurrent=0 THEN 1 ELSE 0 END),0) pendingActions
 FROM classified`;
async function workspace(tx,sql,task,query){
  const p=pinned(task),asOf=new Date(),f=filters(query);
  const summary=(await request(tx,sql,task,p,asOf).query(projection+summarySql)).recordset[0];
  const sellerGroups=(await request(tx,sql,task,p,asOf).query(projection+`SELECT sellerId,MAX(sellerName) sellerName,COUNT(*) total,SUM(CASE WHEN outcome='UNKNOWN' THEN 1 ELSE 0 END) unknown,SUM(CASE WHEN outcome='LOST' THEN 1 ELSE 0 END) lost FROM classified GROUP BY sellerId ORDER BY sellerName,sellerId;`)).recordset;
  const make=()=>request(tx,sql,task,p,asOf).input('search',sql.NVarChar(150),f.search).input('seller',sql.VarChar(150),f.sellerId).input('brand',sql.NVarChar(150),f.brand).input('outcome',sql.VarChar(30),f.outcome);
  const where=" WHERE (@search='' OR CHARINDEX(@search,asin)>0 OR CHARINDEX(@search,ISNULL(brand,''))>0) AND (@seller='' OR sellerId=@seller) AND (@brand='' OR brand=@brand) AND (@outcome='' OR outcome=@outcome)";
  const total=(await make().query(projection+'SELECT COUNT_BIG(*) n FROM classified'+where)).recordset[0].n;
  const items=(await make().input('skip',sql.Int,(f.page-1)*f.limit).input('take',sql.Int,f.limit).query(projection+'SELECT * FROM classified'+where+' ORDER BY sellerId,brand,asin,id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;')).recordset;
  return {summary,sellerGroups,items,pagination:{page:f.page,limit:f.limit,total:Number(total)},asOf:asOf.toISOString(),policyVersionId:task.ReplacementVersionId,context:p.context,maxObservationAgeMinutes:p.maxObservationAgeMinutes,verificationEnabled:false};
}
async function itemAction(tx,sql,generateId,task,actorId,raw){
  const p=pinned(task),a=bbx.action(raw),asOf=new Date();
  const row=(await request(tx,sql,task,p,asOf).input('item',sql.VarChar(50),a.itemId).query(projection+'SELECT * FROM classified WHERE id=@item;')).recordset[0];
  if(!row)throw error('TASK_BBX_ITEM_NOT_FOUND','Buy Box item not found on this task.',404);
  if(['WON','EXCLUDED'].includes(row.outcome))throw error('TASK_BBX_ITEM_NOT_ACTIONABLE','This item does not currently require remediation.');
  if((row.observationId||null)!==a.observationId)throw error('TASK_BBX_OBSERVATION_CHANGED','A new observation arrived. Refresh before recording an action.');
  if(a.evidenceId){
    const e=(await tx.request().input('tid',sql.VarChar(50),task.Id).input('eid',sql.VarChar(50),a.evidenceId).query('SELECT e.Id FROM dbo.PemsEvidence e JOIN dbo.PemsReplacementEvidenceBlobs b ON b.EvidenceId=e.Id WHERE e.Id=@eid AND e.TaskInstanceId=@tid;')).recordset[0];
    if(!e)throw error('TASK_BBX_EVIDENCE_NOT_FOUND','Evidence not found on this task.',404);
  }
  let incidentId=null;
  if(['LOST','NO_FEATURED_OFFER'].includes(row.outcome)){
    const r=tx.request().input('item',sql.VarChar(50),row.id).input('seller',sql.VarChar(50),row.sellerId).input('catalog',sql.VarChar(50),row.catalogId).input('market',sql.VarChar(50),row.marketplace).input('new',sql.VarChar(50),generateId());
    incidentId=(await r.query(`DECLARE @existing varchar(50); SELECT @existing=Id FROM dbo.PemsTaskIncidents WITH(UPDLOCK,HOLDLOCK) WHERE SellerId=@seller AND Marketplace=@market AND CatalogId=@catalog AND SignalCode='BUY_BOX' AND ClosedAtUtc IS NULL;
      IF @existing IS NULL BEGIN SET @existing=@new; INSERT dbo.PemsTaskIncidents(Id,OpeningItemId,SellerId,Marketplace,CatalogId,SignalCode) VALUES(@existing,@item,@seller,@market,@catalog,'BUY_BOX'); END; SELECT @existing id;`)).recordset[0].id;
  }
  const actionId=generateId();
  await tx.request().input('id',sql.VarChar(50),actionId).input('tid',sql.VarChar(50),task.Id).input('item',sql.VarChar(50),a.itemId)
    .input('obs',sql.VarChar(50),a.observationId).input('state',sql.VarChar(30),row.outcome).input('reason',sql.VarChar(30),a.reason)
    .input('disposition',sql.VarChar(30),a.disposition).input('note',sql.NVarChar(2000),a.note).input('evidence',sql.VarChar(50),a.evidenceId)
    .input('actor',sql.VarChar(50),actorId).input('incident',sql.VarChar(50),incidentId).input('rev',sql.Int,task.ReplacementRevision+1)
    .query('INSERT dbo.PemsBbxItemActions(Id,TaskInstanceId,ItemId,ObservationId,ObservedState,Reason,Disposition,Note,EvidenceId,ActorId,IncidentId,TaskRevision) VALUES(@id,@tid,@item,@obs,@state,@reason,@disposition,@note,@evidence,@actor,@incident,@rev);');
  return {actionId,incidentId};
}
async function prepareSubmission(tx,sql,task){
  const p=pinned(task),asOf=new Date(),summary=(await request(tx,sql,task,p,asOf).query(projection+summarySql)).recordset[0];
  if(!Number(summary.eligible))throw error('TASK_BBX_NO_ELIGIBLE_WORK','No eligible Buy Box items. Do not submit an empty portfolio as monitored.');
  if(Number(summary.pendingActions))throw error('TASK_BBX_ACTIONS_PENDING','Every lost, no-offer or unknown item requires a current recorded action or blocked dependency.');
  return {policy:p,asOf,summary};
}
async function sealItems(tx,sql,task,submissionId,prepared){
  await request(tx,sql,task,prepared.policy,prepared.asOf).input('sid',sql.VarChar(50),submissionId)
    .query(projection+`INSERT dbo.PemsBbxSubmissionItems(SubmissionId,TaskInstanceId,ItemId,ObservationId,ActionId,Outcome)
      SELECT @sid,@tid,id,observationId,CASE WHEN actionCurrent=1 THEN actionId ELSE NULL END,outcome FROM classified;`);
}
async function history(tx,sql,task,itemId){
  const p=pinned(task);
  const item=(await tx.request().input('tid',sql.VarChar(50),task.Id).input('item',sql.VarChar(50),itemId)
    .query("SELECT Id FROM dbo.PemsTaskCatalogItems WHERE TaskInstanceId=@tid AND Id=@item AND SignalCode='BUY_BOX';")).recordset[0];
  if(!item)throw error('TASK_BBX_ITEM_NOT_FOUND','Buy Box item not found on this task.',404);
  const req=()=>tx.request().input('tid',sql.VarChar(50),task.Id).input('item',sql.VarChar(50),itemId).input('context',sql.VarChar(40),p.context);
  const observations=(await req().query(`SELECT TOP(50) o.Id id,o.Kind kind,o.WinnerMerchantId winnerMerchantId,o.WinnerName winnerName,o.ObservedAtUtc observedAt,o.ReceivedAtUtc receivedAt,o.Diagnostic diagnostic,o.Price price,o.Currency currency
    FROM dbo.PemsTaskCatalogItems i JOIN dbo.PemsBbxObservations o ON o.SellerId=i.SellerId AND o.Marketplace=i.Marketplace AND o.CatalogId=i.CatalogId AND o.AsinCode=i.AsinCode
    WHERE i.TaskInstanceId=@tid AND i.Id=@item AND o.ContextKey=@context ORDER BY o.ReceivedAtUtc DESC,o.Id DESC;`)).recordset;
  const actions=(await req().query('SELECT TOP(50) Id id,ObservationId observationId,ObservedState observedState,Reason reason,Disposition disposition,Note note,ActorId actorId,CreatedAtUtc createdAt,EvidenceId evidenceId,IncidentId incidentId FROM dbo.PemsBbxItemActions WHERE TaskInstanceId=@tid AND ItemId=@item ORDER BY TaskRevision DESC,Id DESC;')).recordset;
  return {observations,actions};
}
module.exports={pinned,isBuyBox,workspace,itemAction,prepareSubmission,sealItems,history};
