'use strict';
const contracts=require('./canonicalContracts');
const r25Scope=require('./r25Scope');
const policy=require('./r14OperationsPolicy');
const productivity=require('./r27ProductivityPolicy');
const productivitySources=require('./r27ProductivitySources');
const {makeAccess,grant,assertCapability}=require('./currentAccess');
const {makeTaskReadPersistence,invalid,forbidden,error}=require('./corePersistence');
const {makeControl}=require('../taskRuntimeControl');
const {randomUUID}=require('node:crypto');
const {operationsEnabled,operationsPauseReason}=require('./workspaceAvailability');
const enabled=()=>operationsEnabled(process.env);
const uuid=()=>randomUUID().replace(/-/g,'').slice(0,24);
const number=v=>Number(v??0);
const terminal="('APPROVED','CANCELLED','COMPLETED','RETIRED')";
const activeJobs="('PENDING','LEASED','RETRY','ESCALATED')";
const bucketSql="(@bucket='ALL' OR (@bucket='OPEN' AND Status NOT IN"+terminal+") OR (@bucket='REVIEW' AND Status='SUBMITTED') OR (@bucket='APPROVED' AND Status='APPROVED') OR (@bucket='OVERDUE' AND Overdue=1) OR (@bucket='REWORK' AND Status='REWORK') OR (@bucket='CANCELLED' AND Status='CANCELLED'))";
// No provider credentials, external thread/account IDs, private evidence or
// narrative bodies are returned by this cross-profile console.
function makeOperationsR14({sql,getPool,getTaskWorkspaceReadPool,resolveAccessProfile,security,explicitSeller,control,clock=()=>new Date(),env=process.env,isEnabled=()=>operationsEnabled(env)}){
 const db=makeTaskReadPersistence({sql,getPool,getTaskWorkspaceReadPool,generateId:uuid});
 const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
 const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
 async function current(tx,actorId){const user=await access.actor(tx,actorId);assertCapability(user,'tasks_view');return user;}
 async function schema(tx){
   await db.schemaReady(tx);
   const ready=(await tx.request().query("SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='136_tasks_r14_operations_indexes.js') AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PemsTaskInstances') AND name='IX_R14CanonicalAssignee' AND is_disabled=0) THEN 1 ELSE 0 END ready")).recordset[0]?.ready;
   if(ready!==1)throw error('TASKS_R14_SCHEMA_UNAVAILABLE','Operational console migration is not available.',503);
 }
 async function status({actorId}){
   return db.transaction(async tx=>{
     const user=await current(tx,actorId);
     const cutover=await require('../legacyTaskAdmission').current(tx);
     if(!isEnabled())return {enabled:false,reason:operationsPauseReason(env),legacyMode:cutover.mode};
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     return {enabled:true,legacyMode:cutover.mode,runtimeMode:state.mode,canManage:grant(user,'tasks_manage')&&security.globalUser(user),canReview:grant(user,'tasks_approve')};
   });
 }
 async function profileHealth(tx,user,state){
   const allowed=policy.admittedProfiles(user);
   const definitions=allowed.map(p=>({profileKey:p.profileKey,migration:p.migration,table:p.table,guard:p.guard}));
   const rows=(await tx.request().input('profiles',sql.NVarChar(sql.MAX),JSON.stringify(definitions)).query(
     "SELECT p.profileKey,CASE WHEN m.Name IS NOT NULL AND OBJECT_ID('dbo.'+p.[table],'U') IS NOT NULL AND tr.object_id IS NOT NULL AND tr.is_disabled=0 THEN 1 ELSE 0 END ready "+
     "FROM OPENJSON(@profiles) WITH(profileKey varchar(50),migration nvarchar(200),[table] sysname,guard sysname) p "+
     "OUTER APPLY(SELECT TOP(1) Name FROM dbo.SchemaMigrations WHERE Name=p.migration) m "+
     "LEFT JOIN sys.triggers tr ON tr.parent_id=OBJECT_ID('dbo.'+p.[table],'U') AND tr.name=p.guard"
   )).recordset;
   return allowed.map(p=>policy.health(p,rows.find(r=>r.profileKey===p.profileKey),state,env));
 }
 function scopeRequest(tx,user,filters,now,epoch,exporting=false,internalReady=false,period=null){
   const p=tx.request().input('actor',sql.VarChar(50),user.Id)
     .input('now',sql.DateTime2(3),now).input('epoch',sql.Int,epoch)
     .input('profile',sql.VarChar(50),filters.profile).input('bucket',sql.VarChar(20),filters.bucket)
     .input('selectedSeller',sql.VarChar(50),filters.sellerId??'')
     .input('queue',sql.VarChar(30),filters.queue).input('search',sql.NVarChar(120),filters.search)
     .input('skip',sql.Int,exporting?0:(filters.page-1)*filters.limit).input('take',sql.Int,exporting?5001:filters.limit)
     .input('actionSkip',sql.Int,(filters.actionPage-1)*filters.actionLimit).input('actionTake',sql.Int,filters.actionLimit)
     .input('ads',sql.Bit,grant(user,'adsreport_view')).input('targets',sql.Bit,grant(user,'targets_view'))
     .input('profiles',sql.NVarChar(sql.MAX),JSON.stringify(policy.admittedProfiles(user).map(x=>({profileKey:x.profileKey,renderer:x.renderer}))));
   if(period)p.input('r27From',sql.DateTime2(3),period.beginUtc).input('r27To',sql.DateTime2(3),period.endUtc).input('r27Group',sql.VarChar(20),period.groupBy);
   const sellerWhere=security.bindScope(p,sql,user,{},'s');
   // Materialize exactly the current seller and marketplace entitlement once.
   // A multi-seller task is not partially visible: one missing or changed
   // seller invalidates the complete aggregate, counts and action queue.
   const role=filters.mode==='employee'?'t.AssignedTo=@actor':filters.mode==='review'?"t.ReviewerId=@actor AND t.AssignedTo<>@actor AND t.Status IN('SUBMITTED','APPROVED','REWORK'"+(period?",'UNDER_REVIEW'":"")+")":'1=1';
   const internalClause=internalReady?" OR (portfolio.SellerCount=0 AND v.ProfileKey='MANAGEMENT_REQUEST' AND t.SellerId IS NULL AND JSON_VALUE(v.PolicyJson,'$.assignment.strategy')='MANAGER_ASSIGNMENT' AND JSON_VALUE(v.PolicyJson,'$.review.routing')='SUPERVISOR' AND EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes its JOIN dbo.Teams tt ON tt.Id=its.TeamId WHERE its.TaskId=t.Id AND JSON_VALUE(t.ViewDefinitionSnapshot,'$.teamId')=its.TeamId "+(filters.mode==='management'?'':" AND EXISTS(SELECT 1 FROM dbo.TeamMembers tm WHERE tm.TeamId=its.TeamId AND tm.UserId=@actor)")+") )":"";
   // Reporting uses the same whole-portfolio predicate, with a bounded
   // occurrence range and stricter current assignment checks before any count.
   const reportScope=period?" AND t.Status<>'DRAFT' AND t.ReplacementOccurrenceUtc>=@r27From AND t.ReplacementOccurrenceUtc<@r27To "+
     "AND JSON_VALUE(CASE WHEN ISJSON(t.ViewDefinitionSnapshot)=1 THEN t.ViewDefinitionSnapshot ELSE '{}' END,'$.profileKey')=v.ProfileKey "+
     "AND JSON_VALUE(CASE WHEN ISJSON(t.ViewDefinitionSnapshot)=1 THEN t.ViewDefinitionSnapshot ELSE '{}' END,'$.versionId')=v.Id "+
     "AND (portfolio.SellerCount=0 OR ISNULL(JSON_VALUE(v.PolicyJson,'$.assignment.strategy'),'')<>'MANAGER_ASSIGNMENT') "+
     (filters.mode==='management'?"":"AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=t.Id AND NOT EXISTS(SELECT 1 FROM dbo.UserSellers us WHERE us.UserId=t.AssignedTo AND us.SellerId=b.SellerId)) ")+
     (internalReady?"AND (portfolio.SellerCount=0 OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes i WHERE i.TaskId=t.Id)) "+(filters.mode==='review'?"AND (portfolio.SellerCount>0 OR EXISTS(SELECT 1 FROM dbo.PemsTaskInternalScopes i JOIN dbo.TeamMembers tm ON tm.TeamId=i.TeamId AND tm.UserId=t.AssignedTo WHERE i.TaskId=t.Id)) ":""):""):"";
   const base="SELECT s.Id,s.Marketplace,"+security.marketplaceSql('s')+" MarketNormalized INTO #R14Allowed FROM dbo.Sellers s"+sellerWhere+" AND s.IsActive=1 AND NULLIF(LTRIM(RTRIM(s.Marketplace)),'') IS NOT NULL;CREATE UNIQUE CLUSTERED INDEX IX_R14Allowed ON #R14Allowed(Id);"+
     "SELECT t.Id,v.ProfileKey,t.Title,t.Priority,t.Status,t.AssignedTo,t.ReviewerId,t.DueDate,t.ReplacementRevision,portfolio.SellerCount,"+(period?"t.ReplacementOccurrenceUtc,t.AssigneeName,":"")+"CAST(CASE WHEN t.DueDate<@now AND t.Status NOT IN"+terminal+" THEN 1 ELSE 0 END AS bit) Overdue "+
     "INTO #R14Scope FROM dbo.PemsTaskInstances t JOIN dbo.PemsTaskTemplateVersions v ON v.Id=t.ReplacementVersionId AND v.TemplateId=t.TemplateId AND v.Status='PUBLISHED' AND v.ContractSchemaVersion=1 "+
     "JOIN dbo.PemsTaskTemplateProfiles tp ON tp.TemplateId=t.TemplateId AND tp.ProfileKey=v.ProfileKey "+
     "JOIN OPENJSON(@profiles) WITH(profileKey varchar(50),renderer varchar(80)) p ON p.profileKey=v.ProfileKey "+
     "LEFT JOIN dbo.PemsR12PerformancePolicies rp ON rp.VersionId=v.Id LEFT JOIN dbo.PemsR13ReportPolicies bp ON bp.VersionId=v.Id "+
     "CROSS APPLY(SELECT COUNT_BIG(*) SellerCount FROM dbo.PemsTaskBrands b WHERE b.TaskInstanceId=t.Id) portfolio "+
     "WHERE "+role+(filters.mode==='review'?" AND EXISTS(SELECT 1 FROM dbo.UserSupervisors sup WHERE sup.UserId=t.AssignedTo AND sup.SupervisorId=@actor)":"")+" AND (portfolio.SellerCount>0"+internalClause+") AND JSON_VALUE(CASE WHEN ISJSON(t.ViewDefinitionSnapshot)=1 THEN t.ViewDefinitionSnapshot ELSE '{}' END,'$.r4Renderer')=p.renderer "+
     "AND NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b LEFT JOIN #R14Allowed a ON a.Id=b.SellerId WHERE b.TaskInstanceId=t.Id AND (a.Id IS NULL OR a.MarketNormalized IS NULL OR b.MarketplaceSnapshot IS NULL OR b.MarketplaceSnapshot='' OR a.MarketNormalized<>b.MarketplaceSnapshot)) "+
     "AND (@selectedSeller='' OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands sb JOIN #R14Allowed sa ON sa.Id=sb.SellerId WHERE sb.TaskInstanceId=t.Id AND sb.SellerId=@selectedSeller)) "+
     "AND (v.ProfileKey NOT IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') OR (rp.VersionId IS NOT NULL AND (JSON_VALUE(rp.ConfigJson,'$.includeAds')='false' OR @ads=1) AND (JSON_VALUE(rp.ConfigJson,'$.includeTargets')='false' OR @targets=1))) "+
     "AND (v.ProfileKey NOT IN('ADS_WALLET_REPORT','GMS_DAILY_REPORT') OR bp.VersionId IS NOT NULL) "+
     "AND (v.ProfileKey NOT IN('TOP_ASIN_MONITORING','GMS_ANALYSIS','ADS_WALLET_REPORT','GMS_DAILY_REPORT') OR NOT EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b JOIN #R14Allowed a ON a.Id=b.SellerId WHERE b.TaskInstanceId=t.Id AND a.Marketplace<>'amazon.in'))"+reportScope+";"+
     "CREATE UNIQUE CLUSTERED INDEX IX_R14Scope ON #R14Scope(Id);"+
     "SELECT * INTO #R14Selected FROM #R14Scope WHERE (@profile='ALL' OR ProfileKey=@profile) AND "+bucketSql+" AND (@search='' OR CHARINDEX(@search,COALESCE(Title,''))>0 OR CHARINDEX(@search,Id)>0);"+
     "CREATE UNIQUE CLUSTERED INDEX IX_R14Selected ON #R14Selected(Id);";
   return {p,base};
 }
 // Resolve display metadata only AFTER whole-portfolio authorization and
 // pagination. Join the current assignee/reviewer IDs, not stale snapshots.
 // Single-seller names come from the scoped seller, never from an ASIN brand.
 const taskOrder=" ORDER BY t.Overdue DESC,CASE t.Priority WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 WHEN 'P3' THEN 3 WHEN 'P4' THEN 4 ELSE 5 END,CASE WHEN t.DueDate IS NULL THEN 1 ELSE 0 END,t.DueDate,t.Id";
 function worklistPage(internalReady){
   return ";WITH workPage AS (SELECT t.* FROM #R14Selected t"+taskOrder+" OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY) "+
     "SELECT t.Id id,t.ProfileKey profileKey,t.Title title,t.Priority priority,t.Status status,t.AssignedTo assignedTo,t.ReviewerId reviewerId,t.DueDate dueAtUtc,t.ReplacementRevision revision,t.SellerCount sellerCount,t.Overdue overdue,"+
     "NULLIF(LTRIM(RTRIM(CONCAT(LTRIM(RTRIM(w.FirstName)),' ',LTRIM(RTRIM(w.LastName))))),'') assigneeName,"+
     "NULLIF(LTRIM(RTRIM(CONCAT(LTRIM(RTRIM(r.FirstName)),' ',LTRIM(RTRIM(r.LastName))))),'') reviewerName,"+
     "CASE WHEN s.Id IS NOT NULL THEN COALESCE(NULLIF(LTRIM(RTRIM(s.Name)),''),NULLIF(LTRIM(RTRIM(b.SellerName)),'')) END sellerName,"+
     (internalReady?"COALESCE(NULLIF(LTRIM(RTRIM(tm.Name)),''),NULLIF(LTRIM(RTRIM(i.TeamName)),'')) teamName ":"CAST(NULL AS nvarchar(200)) teamName ")+
     "FROM workPage t LEFT JOIN dbo.Users w ON w.Id=t.AssignedTo LEFT JOIN dbo.Users r ON r.Id=t.ReviewerId "+
     "LEFT JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=t.Id AND t.SellerCount=1 "+
     "LEFT JOIN #R14Allowed a ON a.Id=b.SellerId AND a.MarketNormalized=b.MarketplaceSnapshot "+
     "LEFT JOIN dbo.Sellers s ON s.Id=a.Id "+
     (internalReady?"LEFT JOIN dbo.PemsTaskInternalScopes i ON i.TaskId=t.Id AND t.SellerCount=0 LEFT JOIN dbo.Teams tm ON tm.Id=i.TeamId ":"")+
     taskOrder+";";
 }
 const followupSql=`
 CREATE TABLE #R14Actions(ActionKey nvarchar(160) COLLATE DATABASE_DEFAULT NOT NULL,Kind varchar(30) COLLATE DATABASE_DEFAULT NOT NULL,TaskId varchar(50) COLLATE DATABASE_DEFAULT NOT NULL,SellerId varchar(50) COLLATE DATABASE_DEFAULT NULL,OwnerId varchar(50) COLLATE DATABASE_DEFAULT NULL,DueAt datetime2(3) NULL,State varchar(60) COLLATE DATABASE_DEFAULT NOT NULL,SourceLabel nvarchar(150) COLLATE DATABASE_DEFAULT NOT NULL);
 INSERT #R14Actions
 SELECT 'HANDOFF:'+h.Id,'HANDOFF',t.Id,NULL,h.OwnerId,h.DueAtUtc,h.State,'Recorded task handoff'
 FROM #R14Selected t JOIN dbo.PemsTaskHandoffs h ON h.TaskInstanceId=t.Id WHERE t.Status NOT IN('CANCELLED','RETIRED') AND h.State IN('REQUESTED','ACCEPTED','RETURNED');
 INSERT #R14Actions
 SELECT 'CASE:'+c.Id,'CASE',t.Id,c.SellerId,c.OwnerId,c.NextFollowUpAtUtc,c.Status,'Provider case follow-up'
 FROM #R14Selected t JOIN dbo.PemsR8TaskBindings b ON b.TaskInstanceId=t.Id JOIN dbo.PemsR8Cases c ON c.Id=b.CaseId AND c.SellerId=b.SellerId AND c.Marketplace=b.Marketplace
 WHERE t.ProfileKey='SUPPORT_CASES' AND t.Status NOT IN('CANCELLED','RETIRED') AND c.Status<>'FINAL_DISPOSITION_RECORDED';
 INSERT #R14Actions
 SELECT 'COMMUNICATION:'+c.Id,'COMMUNICATION',t.Id,c.SellerId,c.OwnerId,c.NextFollowUpAtUtc,c.Status,'Seller communication follow-up'
 FROM #R14Selected t JOIN dbo.PemsR8TaskBindings b ON b.TaskInstanceId=t.Id JOIN dbo.PemsR8Conversations c ON c.Id=b.ConversationId AND c.SellerId=b.SellerId AND c.Marketplace=b.Marketplace
 WHERE t.ProfileKey='SELLER_COMMUNICATION' AND t.Status NOT IN('CANCELLED','RETIRED') AND c.Status<>'CLOSED_WITH_REASON';

 INSERT #R14Actions
 SELECT 'ASP_HANDOFF:'+h.Id,'ASP_HANDOFF',t.Id,c.SellerId,h.OwnerId,h.DeadlineAtUtc,h.State,'Vendor correction handoff evidence'
 FROM #R14Selected t JOIN dbo.PemsR7VendorHandoffs h ON h.TaskInstanceId=t.Id JOIN dbo.PemsR7PriceCases c ON c.Id=h.PriceCaseId
 WHERE t.ProfileKey='ASP_RECONCILIATION' AND t.Status NOT IN('CANCELLED','RETIRED') AND h.State='REQUESTED';
 INSERT #R14Actions
 SELECT 'DF_EXCEPTION:'+b.OrderId,'DF_EXCEPTION',t.Id,b.SellerId,e.ActorId,e.NextFollowUpAtUtc,'EXCEPTION_RECORDED','Recorded DF order exception'
 FROM #R14Selected t JOIN dbo.PemsR9TaskBindings b ON b.TaskInstanceId=t.Id
 CROSS APPLY(SELECT TOP(1) EventType,ActorId,NextFollowUpAtUtc FROM dbo.PemsR9OrderEvents e WHERE e.OrderId=b.OrderId AND e.EventType IN('EXCEPTION_RECORDED','EXCEPTION_CLEARED') ORDER BY e.OccurredAtUtc DESC,e.RecordedAtUtc DESC,e.Id DESC) e
 WHERE t.ProfileKey='DF_ORDER_OPERATIONS' AND t.Status NOT IN('CANCELLED','RETIRED') AND e.EventType='EXCEPTION_RECORDED';
 INSERT #R14Actions
 SELECT 'PO_REQUEST:'+f.Id,'PO_REQUEST',t.Id,f.SellerId,COALESCE(JSON_VALUE(lastEvent.EventJson,'$.ownerId'),JSON_VALUE(f.RequestJson,'$.ownerId')),
 TRY_CONVERT(datetime2(3),LEFT(COALESCE(JSON_VALUE(lastEvent.EventJson,'$.dueAtUtc'),JSON_VALUE(f.RequestJson,'$.dueAtUtc')),23),126),'OPEN','PO request follow-up'
 FROM #R14Selected t JOIN dbo.PemsR10FollowupBindings b ON b.TaskInstanceId=t.Id JOIN dbo.PemsR10Followups f ON f.Id=b.FollowupId
 OUTER APPLY(SELECT TOP(1) EventJson FROM dbo.PemsR10FollowupEvents e WHERE e.FollowupId=f.Id ORDER BY e.SequenceNo DESC) lastEvent
 WHERE t.ProfileKey='PO_LIFECYCLE' AND t.Status NOT IN('CANCELLED','RETIRED') AND ISNULL(JSON_VALUE(lastEvent.EventJson,'$.kind'),'') NOT IN('CONFIRMED_LINE','WITHDRAWN_CONFIRMED');
 INSERT #R14Actions
 SELECT 'PERFORMANCE:'+r.Id,'PERFORMANCE_FINDING',t.Id,r.SellerId,d.OwnerId,d.DueAtUtc,d.DecisionKind,'Recorded monitoring disposition'
 FROM #R14Selected t CROSS APPLY(SELECT TOP(1) Id FROM dbo.PemsR12Snapshots s WHERE s.TaskInstanceId=t.Id ORDER BY s.TaskRevision DESC) snap
 JOIN dbo.PemsR12Rows r ON r.SnapshotId=snap.Id
 CROSS APPLY(SELECT TOP(1) DecisionKind,OwnerId,DueAtUtc FROM dbo.PemsR12Decisions d WHERE d.SnapshotRowId=r.Id ORDER BY d.TaskRevision DESC) d
 WHERE t.ProfileKey IN('TOP_ASIN_MONITORING','GMS_ANALYSIS') AND d.DecisionKind<>'NO_ACTION' AND t.Status NOT IN('CANCELLED','RETIRED');
 INSERT #R14Actions
 SELECT CONCAT('REPORT_ACTION:',n.Id,':',a.[key]),'REPORT_ACTION',t.Id,b.SellerId,JSON_VALUE(a.value,'$.ownerId'),
 TRY_CONVERT(datetime2(3),LEFT(JSON_VALUE(a.value,'$.dueAtUtc'),23),126),'RECORDED','Recorded report exception action'
 FROM #R14Selected t JOIN dbo.PemsR13Brands b ON b.TaskInstanceId=t.Id
 CROSS APPLY(SELECT TOP(1) Id FROM dbo.PemsR13Captures c WHERE c.TaskInstanceId=t.Id ORDER BY c.TaskRevision DESC) snap
 CROSS APPLY(SELECT TOP(1) Id,NarrativeJson,CaptureId FROM dbo.PemsR13Narratives n WHERE n.BrandId=b.Id ORDER BY n.TaskRevision DESC) n
 CROSS APPLY OPENJSON(n.NarrativeJson,'$.actions') a
 WHERE n.CaptureId=snap.Id AND t.Status NOT IN('CANCELLED','RETIRED') AND NOT EXISTS(SELECT 1 FROM dbo.PemsR13Assignments a JOIN dbo.PemsTaskInstances newer ON newer.Id=a.TaskInstanceId WHERE a.CorrectionOfTaskId=t.Id AND newer.Status='APPROVED');
 INSERT #R14Actions
 SELECT 'REPORT_DELIVERY:'+a.Id,'REPORT_DELIVERY',t.Id,b.SellerId,t.AssignedTo,NULL,COALESCE(e.Kind,'NOT_ATTEMPTED'),'Approved artifact delivery'
 FROM #R14Selected t CROSS APPLY(SELECT TOP(1) Id FROM dbo.PemsR13Submissions s WHERE s.TaskInstanceId=t.Id ORDER BY s.TaskRevision DESC) sub
 JOIN dbo.PemsR13Reviews r ON r.SubmissionId=sub.Id AND r.Decision='APPROVE_WORK'
 JOIN dbo.PemsR13Artifacts a ON a.SubmissionId=sub.Id JOIN dbo.PemsR13Brands b ON b.Id=a.BrandId
 OUTER APPLY(SELECT TOP(1) Kind FROM dbo.PemsR13DeliveryEvents e WHERE e.ArtifactId=a.Id ORDER BY e.SequenceNumber DESC) e
 WHERE t.Status='APPROVED' AND b.DestinationId IS NOT NULL AND ISNULL(e.Kind,'')<>'CONFIRMED_MANUAL'
 AND NOT EXISTS(SELECT 1 FROM dbo.PemsR13Assignments a JOIN dbo.PemsTaskInstances newer ON newer.Id=a.TaskInstanceId WHERE a.CorrectionOfTaskId=t.Id AND newer.Status='APPROVED');
 `;
 const verificationSql=`
 SELECT j.Id,j.TaskInstanceId,j.State,j.RuntimeEpoch,j.NextAttemptAtUtc,j.DeadlineAtUtc,j.LeaseUntilUtc,CAST('R5' AS varchar(2)) Phase INTO #R14Jobs
 FROM #R14Selected t JOIN dbo.PemsR5VerificationJobs j ON j.TaskInstanceId=t.Id WHERE t.ProfileKey='BUY_BOX_RECOVERY' AND t.Status IN('SUBMITTED','APPROVED')
 AND j.SubmissionId=(SELECT TOP(1) s.Id FROM dbo.PemsR5BuyBoxSubmissions s WHERE s.TaskInstanceId=t.Id ORDER BY s.TaskRevision DESC)
 UNION ALL SELECT j.Id,j.TaskInstanceId,j.State,j.RuntimeEpoch,j.NextAttemptAtUtc,j.DeadlineAtUtc,j.LeaseUntilUtc,'R6'
 FROM #R14Selected t JOIN dbo.PemsR6VerificationJobs j ON j.TaskInstanceId=t.Id WHERE t.ProfileKey='OOS_REPLENISHMENT' AND t.Status IN('SUBMITTED','APPROVED')
 AND j.SubmissionId=(SELECT TOP(1) s.Id FROM dbo.PemsR6OosSubmissions s WHERE s.TaskInstanceId=t.Id ORDER BY s.TaskRevision DESC);
 `;
 const actionSql=followupSql+verificationSql+`
 INSERT #R14Actions
 SELECT CONCAT('VERIFICATION:',j.Phase,':',j.Id),'VERIFICATION',t.Id,NULL,t.AssignedTo,j.DeadlineAtUtc,
 CASE WHEN j.RuntimeEpoch<>@epoch AND j.State IN('PENDING','LEASED','RETRY') THEN 'STALE_RUNTIME_EPOCH' WHEN j.State='LEASED' AND j.LeaseUntilUtc<=@now THEN 'LEASE_EXPIRED' ELSE j.State END,'Verification job (not business recovery)'
 FROM #R14Jobs j JOIN #R14Selected t ON t.Id=j.TaskInstanceId WHERE j.State IN`+activeJobs+`;
 -- Shared business references can occur in multiple daily tasks. Prefer a
 -- nonterminal visible task and keep one row per business identity.
 ;WITH ranked AS(SELECT a.*,ROW_NUMBER() OVER(PARTITION BY a.ActionKey ORDER BY CASE WHEN t.Status IN`+terminal+` THEN 1 ELSE 0 END,t.DueDate DESC,t.Id DESC) ordinal FROM #R14Actions a JOIN #R14Selected t ON t.Id=a.TaskId
 WHERE (a.SellerId IS NULL OR EXISTS(SELECT 1 FROM dbo.PemsTaskBrands b JOIN #R14Allowed s ON s.Id=b.SellerId WHERE b.TaskInstanceId=t.Id AND b.SellerId=a.SellerId AND b.MarketplaceSnapshot=s.MarketNormalized)))
 SELECT ActionKey,Kind,TaskId,SellerId,OwnerId,DueAt,State,SourceLabel INTO #R14Queue FROM ranked WHERE ordinal=1;
 `;
 async function read({actorId,...raw},exporting=false){
   if(!isEnabled())throw error('TASKS_R14_DISABLED','Operational console is not enabled.',409);
   const f=policy.viewInput(raw);
   const section=f.section||'all';
   const includeQueue=!exporting&&['all','queue'].includes(section);
   const includeVerification=!exporting&&['all','verification'].includes(section);
   return db.transaction(async tx=>{
     const user=await current(tx,actorId);policy.viewMode(user,f.mode,security);
     // Export is a management capability. The file contains task metadata
     // only, no financial source values or private evidence.
     if(exporting){if(f.mode!=='management')throw forbidden();assertCapability(user,'tasks_manage');}
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true}),now=clock();
     const health=await profileHealth(tx,user,state);
     const internalReady=await r25Scope.schema(tx,sql,{optional:true});
     const {p,base}=scopeRequest(tx,user,f,now,state.epoch,exporting,internalReady);
     const counts="SELECT COUNT_BIG(*) total,COUNT_BIG(CASE WHEN Status NOT IN"+terminal+" THEN 1 END) openCount,COUNT_BIG(CASE WHEN Status='SUBMITTED' THEN 1 END) awaitingReview,COUNT_BIG(CASE WHEN Status='APPROVED' THEN 1 END) approved,COUNT_BIG(CASE WHEN Overdue=1 THEN 1 END) overdue,COUNT_BIG(CASE WHEN Status='REWORK' THEN 1 END) rework,COUNT_BIG(CASE WHEN Status NOT IN"+terminal+" AND (ReviewerId IS NULL OR ReviewerId=AssignedTo) THEN 1 END) routingRequired FROM #R14Scope;";
     const result=await p.query(base+counts+"SELECT ProfileKey profileKey,COUNT_BIG(*) total,COUNT_BIG(CASE WHEN Status NOT IN"+terminal+" THEN 1 END) openCount,COUNT_BIG(CASE WHEN Status='SUBMITTED' THEN 1 END) awaitingReview,COUNT_BIG(CASE WHEN Status='APPROVED' THEN 1 END) approved,COUNT_BIG(CASE WHEN Overdue=1 THEN 1 END) overdue FROM #R14Scope GROUP BY ProfileKey;"+
       "SELECT COUNT_BIG(*) total FROM #R14Selected;"+worklistPage(internalReady)+
       (includeQueue?actionSql:includeVerification?verificationSql:'')+(includeQueue?
       "SELECT COUNT_BIG(*) total,COUNT_BIG(CASE WHEN DueAt<@now THEN 1 END) overdue,COUNT_BIG(CASE WHEN OwnerId IS NULL THEN 1 END) unowned FROM #R14Queue WHERE @queue='ALL' OR Kind=@queue;"+
       "SELECT Kind kind,COUNT_BIG(*) total,COUNT_BIG(CASE WHEN DueAt<@now THEN 1 END) overdue FROM #R14Queue GROUP BY Kind;"+
       "SELECT q.ActionKey id,q.Kind kind,q.TaskId taskId,t.ProfileKey profileKey,q.SellerId sellerId,q.OwnerId ownerId,q.DueAt dueAtUtc,q.State state,q.SourceLabel label,CAST(CASE WHEN q.DueAt<@now THEN 1 ELSE 0 END AS bit) overdue FROM #R14Queue q JOIN #R14Selected t ON t.Id=q.TaskId WHERE @queue='ALL' OR q.Kind=@queue ORDER BY CASE WHEN q.DueAt<@now THEN 0 ELSE 1 END,CASE WHEN q.DueAt IS NULL THEN 1 ELSE 0 END,q.DueAt,q.ActionKey OFFSET @actionSkip ROWS FETCH NEXT @actionTake ROWS ONLY;":'')+
       (includeVerification?"SELECT Phase phase,State state,COUNT_BIG(*) total,COUNT_BIG(CASE WHEN State='LEASED' AND LeaseUntilUtc<=@now THEN 1 END) expiredLeases,COUNT_BIG(CASE WHEN State IN('PENDING','LEASED','RETRY') AND RuntimeEpoch<>@epoch THEN 1 END) staleEpoch,COUNT_BIG(CASE WHEN State IN('PENDING','RETRY') AND NextAttemptAtUtc<=@now THEN 1 END) dueJobs FROM #R14Jobs GROUP BY Phase,State;":'')+
       "DROP TABLE #R14Selected;DROP TABLE #R14Scope;DROP TABLE #R14Allowed;"+(includeQueue?"DROP TABLE #R14Queue;DROP TABLE #R14Actions;":'')+((includeQueue||includeVerification)?"DROP TABLE #R14Jobs;":''));
     const sets=result.recordsets||[];
     if(sets.length!==4+(includeQueue?3:0)+(includeVerification?1:0))throw error('TASKS_R14_READ_UNAVAILABLE','Operational source query returned incomplete results.',503);
     const rowShape=r=>{const p=policy.profiles.find(x=>x.profileKey===r.profileKey);const h=health.find(x=>x.profileKey===r.profileKey);return {...r,sellerCount:number(r.sellerCount),overdue:!!r.overdue,link:h?.enabled&&h.schemaReady?policy.route(p,f.mode,r.id):null};};
     const rows=sets[3].map(rowShape);
     if(exporting){if(number(sets[2][0]?.total)>5000)throw invalid('Export exceeds 5000 tasks; narrow the scoped filters.');return {fileName:'retailops-canonical-task-workload-'+now.toISOString().slice(0,10)+'.csv',csv:policy.csv(rows),count:rows.length,asOfUtc:now.toISOString()};}
     const counters=x=>Object.fromEntries(Object.entries(x||{}).map(([k,v])=>[k,number(v)]));
     const profiles=health.map(h=>{const stats=sets[1].find(x=>x.profileKey===h.profileKey),{profileKey,...rest}=stats||{};return {...h,counts:{total:0,openCount:0,awaitingReview:0,approved:0,overdue:0,...counters(rest)},link:h.enabled&&h.schemaReady?policy.route(policy.profiles.find(p=>p.profileKey===h.profileKey),f.mode):null};});
     return {asOfUtc:now.toISOString(),runtime:{mode:state.mode,epoch:state.epoch},mode:f.mode,section,profiles,counts:counters(sets[0][0]),rows,pagination:{page:f.page,limit:f.limit,total:number(sets[2][0]?.total)},
       actions:includeQueue?sets[6].map(r=>({...r,overdue:!!r.overdue,link:profiles.find(p=>p.profileKey===r.profileKey)?.link?policy.route(policy.profiles.find(p=>p.profileKey===r.profileKey),f.mode,r.taskId):null})):null,
       actionCounts:includeQueue?counters(sets[4][0]):null,actionGroups:includeQueue?sets[5].map(({kind,...x})=>({kind,...counters(x)})):null,actionPagination:includeQueue?{page:f.actionPage,limit:f.actionLimit,total:number(sets[4][0]?.total)}:null,
       verification:includeVerification?sets[includeQueue?7:4].map(({phase,state,...x})=>({phase,state,...counters(x)})):null,
       semantics:{humanApprovalIsNotBusinessRecovery:true,actionQueue:'Recorded follow-ups and current verification/delivery states, not proof of unresolved external outcome. Specialist workflows own updates.',coverage:'Canonical profile-bound occurrences only; inactive or unauthorized portfolios are excluded as a whole. Legacy totals are separate.',health:'Schema/flag indicators only, not live provider certification.'}};
   });
 }

 async function readProductivity({actorId,...raw},exporting=false){
   if(!isEnabled())throw error('TASKS_R14_DISABLED','Canonical operational reporting is not enabled.',409);
   const now=clock(),f=productivity.input(raw,now);
   return db.transaction(async tx=>{
     const user=await current(tx,actorId);
     productivity.authorize(user,f,security,exporting);
     await schema(tx);
     const state=await runtime.currentState({transaction:tx,force:true});
     const installed=await r25Scope.schema(tx,sql,{optional:true});
     // Internal team work has no marketplace. A market-restricted global
     // manager must not infer counts from that independent scope.
     const internalReady=installed&&(f.mode!=='management'||security.marketScope(user)===null);
     const {p,base}=scopeRequest(tx,user,f,now,state.epoch,false,internalReady,f);
     const result=await p.query(base+productivitySources.query(internalReady));
     const sets=result.recordsets||[],count=Number(sets[0]?.[0]?.total);
     if(!Number.isSafeInteger(count)||count<0)throw error('TASKS_R27_READ_UNAVAILABLE','Task performance source returned incomplete results.',503);
     if(count>productivity.MAX_TASKS)throw invalid('More than 5,000 matching task occurrences; narrow the date range or workflow.');
     if(sets.length!==3||sets[1].length!==count)throw error('TASKS_R27_READ_UNAVAILABLE','Task performance source returned incomplete results.',503);
     const report=productivity.build(sets[1],sets[2],f,now);
     if(exporting)return {fileName:'retailops-task-performance-'+f.from+'_'+f.to+'.csv',csv:productivity.csv(report),count:report.allGroups.length,asOfUtc:report.asOfUtc};
     const {allGroups,...overview}=report;
     return overview;
   });
 }
 return {status,overview:args=>read(args,false),exportWorkload:args=>read(args,true),productivity:args=>readProductivity(args,false),exportProductivity:args=>readProductivity(args,true)};
}
let live;
function service(){if(!live){const db=require('../../database/db');live=makeOperationsR14({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});}return live;}
module.exports={enabled,makeOperationsR14,status:args=>service().status(args),overview:args=>service().overview(args),exportWorkload:args=>service().exportWorkload(args),productivity:args=>service().productivity(args),exportProductivity:args=>service().exportProductivity(args)};
