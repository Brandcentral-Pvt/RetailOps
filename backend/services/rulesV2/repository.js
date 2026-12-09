'use strict';
const c=require('./contract'),l=require('./lifecycle');
const {randomUUID}=require('node:crypto');
const {pagination}=require('../tasks/corePersistence');
const {canManageRuleTasks}=require('./ruleTasks');
const {byKey}=require('./sources/registry');
const {permitted}=require('./operations');
const missing=()=>Object.assign(new Error('Rule not found.'),{status:404});
function makeRepository({sql,db,authorize,portfolio,allowedSources}){
 const req=(tx,id)=>tx.request().input('id',sql.VarChar(50),id);
 const shape=r=>({id:r.Id,state:r.State,revision:r.Revision,draftVersion:r.DraftVersion,publishedVersion:r.PublishedVersion,createdBy:r.CreatedBy,createdAtUtc:r.CreatedAtUtc,updatedAtUtc:r.UpdatedAtUtc,executionEnabled:r.State==='ACTIVE'});
 async function ready(tx){
  const r=(await tx.request().query("SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name='149_rules_v2_lifecycle.js') AND OBJECT_ID('dbo.RulesV2Rules','U') IS NOT NULL AND OBJECT_ID('dbo.RulesV2Versions','U') IS NOT NULL AND OBJECT_ID('dbo.RulesV2Audit','U') IS NOT NULL AND OBJECT_ID('dbo.RulesV2Receipts','U') IS NOT NULL AND (SELECT COUNT(*) FROM sys.triggers WHERE is_disabled=0 AND name IN('TR_RulesV2Versions_Immutable','TR_RulesV2Audit_Immutable','TR_RulesV2Receipts_Immutable','TR_RulesV2Rules_Guard'))=4 THEN 1 ELSE 0 END ready")).recordset[0];
  if(r?.ready!==1)throw Object.assign(new Error('Rules lifecycle migration is unavailable.'),{status:503});
 }
 async function version(tx,id,n){
  const r=(await req(tx,id).input('version',sql.Int,n).query('SELECT * FROM dbo.RulesV2Versions WHERE RuleId=@id AND Version=@version')).recordset[0];
  if(!r)throw missing();
  return {version:r.Version,config:l.decode(r),hash:r.ConfigHash,createdBy:r.CreatedBy,createdAtUtc:r.CreatedAtUtc};
 }
 async function load(tx,user,id,lock=false){
  const r=(await req(tx,c.id(id)).query('SELECT * FROM dbo.RulesV2Rules '+(lock?'WITH(UPDLOCK,HOLDLOCK) ':'')+'WHERE Id=@id')).recordset[0];
  if(!r)throw missing();
  const draft=await version(tx,id,r.DraftVersion);
  const published=r.PublishedVersion===null?null:r.PublishedVersion===r.DraftVersion?draft:await version(tx,id,r.PublishedVersion);
  await portfolio(tx,user,draft.config,false);
  if(published&&published!==draft)await portfolio(tx,user,published.config,false);
  return {r,draft,published};
 }
 async function insertVersion(tx,id,n,config,actor){
  await req(tx,id).input('version',sql.Int,n).input('name',sql.NVarChar(120),config.name).input('config',sql.NVarChar(sql.MAX),JSON.stringify(config)).input('hash',sql.Char(64),l.hash(config)).input('actor',sql.VarChar(50),actor).query('INSERT dbo.RulesV2Versions(RuleId,Version,Name,ConfigJson,ConfigHash,CreatedBy) VALUES(@id,@version,@name,@config,@hash,@actor)');
 }
 function mutate(args){return db.transaction(tx=>mutateInTransaction(tx,args));}
 async function mutateInTransaction(tx,{actorId,ruleId,kind,input,authoring=false}){
  const cmd=l.command(input,kind),digest=l.hash({kind,ruleId:ruleId??null,...cmd});
   const user=await authorize(tx,actorId,true);await ready(tx);
   if(cmd.config)await portfolio(tx,user,cmd.config,true,{authoring});
   const prior=(await tx.request().input('actor',sql.VarChar(50),user.Id).input('request',sql.VarChar(50),cmd.requestId).query('SELECT * FROM dbo.RulesV2Receipts WITH(UPDLOCK,HOLDLOCK) WHERE ActorId=@actor AND RequestId=@request')).recordset[0];
   if(prior){if(prior.PayloadHash!==digest)throw l.conflict('Request identity already used for another operation.');await load(tx,user,prior.RuleId);return {...JSON.parse(prior.ResultJson),replayed:true};}
   let id=ruleId,next;
   if(kind==='CREATE'){
    id=randomUUID();next={state:'DRAFT',revision:1,draftVersion:1,publishedVersion:null};
    await req(tx,id).input('actor',sql.VarChar(50),user.Id).query("INSERT dbo.RulesV2Rules(Id,CreatedBy,State,Revision,DraftVersion) VALUES(@id,@actor,'DRAFT',1,1)");
    await insertVersion(tx,id,1,cmd.config,user.Id);
   }else{
    const {r,draft}=await load(tx,user,id,true);next=l.transition(r,kind,cmd.expectedRevision);
    if(['PUBLISH','ACTIVATE'].includes(kind))await portfolio(tx,user,draft.config,true);
    if(kind==='SAVE')await insertVersion(tx,id,next.draftVersion,cmd.config,user.Id);
    await req(tx,id).input('state',sql.VarChar(10),next.state).input('revision',sql.Int,next.revision).input('draft',sql.Int,next.draftVersion).input('published',sql.Int,next.publishedVersion).input('expected',sql.Int,cmd.expectedRevision).query("UPDATE dbo.RulesV2Rules SET State=@state,Revision=@revision,DraftVersion=@draft,PublishedVersion=@published,UpdatedAtUtc=SYSUTCDATETIME() WHERE Id=@id AND Revision=@expected; IF @@ROWCOUNT<>1 THROW 54002,'Rule changed.',1;");
   }
   const result={id,...next,executionEnabled:next.state==='ACTIVE'};
   await req(tx,id).input('rev',sql.Int,next.revision).input('actor',sql.VarChar(50),user.Id).input('event',sql.VarChar(20),kind).input('details',sql.NVarChar(sql.MAX),JSON.stringify(result)).query('INSERT dbo.RulesV2Audit(RuleId,Revision,ActorId,Event,DetailsJson) VALUES(@id,@rev,@actor,@event,@details)');
   await req(tx,id).input('actor',sql.VarChar(50),user.Id).input('request',sql.VarChar(50),cmd.requestId).input('hash',sql.Char(64),digest).input('result',sql.NVarChar(sql.MAX),JSON.stringify(result)).query('INSERT dbo.RulesV2Receipts(ActorId,RequestId,PayloadHash,RuleId,ResultJson) VALUES(@actor,@request,@hash,@id,@result)');
   return result;
 }
 async function list({actorId,page=1,limit=25,search='',state='ALL',source='ALL',action='ALL',sort='RECENT'}){
  const p=pagination(page,limit);
  if(typeof search!=='string'||search.length>100||/[\u0000-\u001f]/.test(search))
    throw c.invalid('Search must contain at most 100 characters.');
  if(!['ALL','ACTIVE','PAUSED','DRAFT','UNPUBLISHED'].includes(state))throw c.invalid('Unsupported rule status filter.');
  if(source!=='ALL'&&!byKey.has(source))throw c.invalid('Unsupported rule source filter.');
  if(action!=='ALL'&&!c.actions.includes(action))throw c.invalid('Unsupported rule action filter.');
  const orders={RECENT:'r.UpdatedAtUtc DESC,r.Id',NAME:'v.Name ASC,r.Id',OLDEST:'r.CreatedAtUtc ASC,r.Id'};
  if(typeof sort!=='string'||!Object.hasOwn(orders,sort))throw c.invalid('Unsupported rule sort.');
  const term=search.trim();
  return db.transaction(async tx=>{
   const user=await authorize(tx,actorId,false);await ready(tx);
   // Permission filtering is independent of the user-selected filters. Counts,
   // pagination and directory rows all derive from exactly these visible rules.
   // Check BOTH current pointers, even when a newer draft changes source/action.
   const visible = `FROM dbo.RulesV2Rules r
    JOIN dbo.RulesV2Versions v ON v.RuleId=r.Id AND v.Version=r.DraftVersion
    LEFT JOIN dbo.RulesV2Versions p ON p.RuleId=r.Id AND p.Version=r.PublishedVersion
    WHERE ${permitted('v.ConfigJson')} AND (r.PublishedVersion IS NULL OR (${permitted('p.ConfigJson')}))`;
   // Search either name, and classify a rule by the definition actually used
   // for runs (published when present, otherwise draft).
   const currentSource = "COALESCE(JSON_VALUE(p.ConfigJson,'$.source'),JSON_VALUE(v.ConfigJson,'$.source'))";
   const currentAction = "COALESCE(JSON_VALUE(p.ConfigJson,'$.action'),JSON_VALUE(v.ConfigJson,'$.action'))";
   const unpublished = '(r.PublishedVersion IS NULL OR r.DraftVersion<>r.PublishedVersion)';
   const filtered = visible + `
      AND (@state='ALL' OR r.State=@state OR (@state='UNPUBLISHED' AND ${unpublished}))
      AND (@search='' OR CHARINDEX(@search,v.Name)>0 OR CHARINDEX(@search,p.Name)>0)
      AND (@source='ALL' OR ${currentSource}=@source)
      AND (@action='ALL' OR ${currentAction}=@action)`;
   const result=await tx.request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit)
    .input('allowTasks',sql.Bit,canManageRuleTasks(user)).input('allowed',sql.NVarChar(sql.MAX),JSON.stringify(allowedSources(user)))
    .input('search',sql.NVarChar(100),term).input('state',sql.VarChar(12),state)
    .input('source',sql.VarChar(50),source).input('action',sql.VarChar(20),action)
    .query(`SELECT COUNT_BIG(*) total,
        COUNT_BIG(CASE WHEN r.State='ACTIVE' THEN 1 END) active,
        COUNT_BIG(CASE WHEN r.State='PAUSED' THEN 1 END) paused,
        COUNT_BIG(CASE WHEN r.State='DRAFT' THEN 1 END) draft,
        COUNT_BIG(CASE WHEN ${unpublished} THEN 1 END) needsPublication
      ${visible};
      SELECT COUNT_BIG(*) total ${filtered};
      SELECT r.*,v.Name,p.Name PublishedName,${currentAction} RuleAction,${currentSource} RuleSource,
        COALESCE(JSON_VALUE(COALESCE(p.ConfigJson,v.ConfigJson),'$.sellerScope'),'SELECTED') RuleSellerScope,
        (SELECT COUNT(*) FROM OPENJSON(COALESCE(p.ConfigJson,v.ConfigJson),'$.sellerIds')) RuleSellerCount ${filtered}
      ORDER BY ${orders[sort]} OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`);
   const summary=Object.fromEntries(Object.entries(result.recordsets[0][0]).map(([key,value])=>[key,Number(value)]));
   return {rules:result.recordsets[2].map(r=>({...shape(r),name:r.Name,publishedName:r.PublishedName,
       action:r.RuleAction,source:r.RuleSource,sellerScope:r.RuleSellerScope,sellerCount:r.RuleSellerScope==='ALL_ASSIGNED'?null:Number(r.RuleSellerCount),needsPublication:r.PublishedVersion===null||r.DraftVersion!==r.PublishedVersion})),
     summary,pagination:{page,limit,total:Number(result.recordsets[1][0].total)}};
  });
 }
 async function detail({actorId,ruleId}){
  return db.transaction(async tx=>{const user=await authorize(tx,actorId,false);await ready(tx);const {r,draft,published}=await load(tx,user,ruleId);return {...shape(r),draft,published};});
 }
 async function history({actorId,ruleId,page=1,limit=25}){
  const p=pagination(page,limit);
  return db.transaction(async tx=>{const user=await authorize(tx,actorId,false);await ready(tx);await load(tx,user,ruleId);
   const result=await req(tx,ruleId).input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query('SELECT COUNT_BIG(*) total FROM dbo.RulesV2Audit WHERE RuleId=@id; SELECT Revision revision,ActorId actorId,Event event,CreatedAtUtc createdAtUtc,DetailsJson details FROM dbo.RulesV2Audit WHERE RuleId=@id ORDER BY Revision DESC OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;');
   return {events:result.recordsets[1].map(r=>({...r,details:JSON.parse(r.details)})),pagination:{page,limit,total:Number(result.recordsets[0][0].total)}};
  });
 }
 async function getVersion({actorId,ruleId,versionNumber}){
  if(!Number.isSafeInteger(versionNumber)||versionNumber<1||versionNumber>=2147483647)throw c.invalid('Invalid version.');
  return db.transaction(async tx=>{const user=await authorize(tx,actorId,false);await ready(tx);await load(tx,user,ruleId);const v=await version(tx,ruleId,versionNumber);await portfolio(tx,user,v.config,false);return v;});
 }
 async function loadExecutionRule(tx,user,id,lock=false,includeActivation=lock){
  await ready(tx);
  const rule=await load(tx,user,id,lock);
  if(includeActivation && rule.r.State==='ACTIVE'){
   const audit=await req(tx,rule.r.Id).query("SELECT MAX(Revision) AS revision FROM dbo.RulesV2Audit WHERE RuleId=@id AND Event='ACTIVATE'");
   rule.r.LastActivationRevision=audit.recordset[0].revision;
  }
  return rule;
 }
 return {mutate,mutateInTransaction,list,detail,history,getVersion,loadExecutionRule,loadVersion:version};
}
module.exports={makeRepository};
