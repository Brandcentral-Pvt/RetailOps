'use strict';

const { randomUUID } = require('node:crypto');
const { makePersistence, invalid, conflict, missing, error, pagination } = require('./corePersistence');
const { makeAccess } = require('./currentAccess');
const { makeControl } = require('../taskRuntimeControl');
const contracts = require('./canonicalContracts');
const planner = require('./r4CalendarPlanner');
const { TABLES,INTEGRITY } = require('../../migrations/124_tasks_business_calendars');

const enabled = () => process.env.TASKS_R4_MANAGEMENT_ENABLED === 'true'
  && process.env.TASKS_R4_CALENDAR_ENABLED === 'true';
const makeId = () => randomUUID().replace(/-/g,'').slice(0,24);
function makeBusinessCalendars({ sql,getPool,resolveAccessProfile,security,explicitSeller,generateId=makeId,control }={}){
  const db=makePersistence({sql,getPool,generateId});
  const access=makeAccess({sql,resolveAccessProfile,security,explicitSeller,id:contracts.id});
  const runtime=control||makeControl({sql,getPool,isEnabled:()=>true});
  function gate(){if(!enabled())throw error('TASKS_CALENDAR_DISABLED','Business calendars are disabled.',409);}
  async function schema(tx){
    await db.schemaReady(tx);
    const guards=[...TABLES.map(table=>({table,trigger:'TR_TasksControl_'+table})),
      ...INTEGRITY.map(([table,trigger])=>({table,trigger}))];
    try{
      const check=(await tx.request()
        .input('migration',sql.NVarChar(200),'124_tasks_business_calendars.js')
        .input('tables',sql.NVarChar(sql.MAX),JSON.stringify(TABLES))
        .input('guards',sql.NVarChar(sql.MAX),JSON.stringify(guards)).query(`
        IF OBJECT_ID('dbo.SchemaMigrations','U') IS NULL SELECT 0 ready;
        ELSE SELECT CASE WHEN
          NOT EXISTS(SELECT 1 FROM dbo.SchemaMigrations WHERE Name=@migration)
          OR EXISTS(SELECT 1 FROM OPENJSON(@tables) j WHERE OBJECT_ID('dbo.'+j.value,'U') IS NULL)
          OR EXISTS(SELECT 1 FROM OPENJSON(@guards) WITH([table] sysname,[trigger] sysname) g
            LEFT JOIN sys.triggers tr ON tr.name=g.[trigger] AND tr.parent_id=OBJECT_ID('dbo.'+g.[table],'U')
            WHERE tr.object_id IS NULL OR tr.is_disabled=1)
          THEN 0 ELSE 1 END ready;`)).recordset[0].ready;
      if(check!==1)throw new Error('Calendar migration receipt or database triggers missing.');
    }catch(cause){throw Object.assign(error('TASKS_CALENDAR_SCHEMA_UNAVAILABLE','Business calendar schema is unavailable.',503),{cause});}
  }
  async function transaction(write,fn){
    gate();
    return db.transaction(async tx=>{
      await schema(tx);
      if(write)await runtime.assertAllowed('write',{transaction:tx,force:true});
      return fn(tx);
    });
  }
  async function administrator(tx,actorId){return access.administrator(tx,actorId);}
  function checked(row){
    if(!row)throw missing('Business calendar not found.');
    let definition;
    try{definition=planner.calendarDefinition(JSON.parse(row.DefinitionJson));}
    catch(cause){throw Object.assign(error('TASKS_CALENDAR_INTEGRITY','Stored calendar definition is malformed.',503),{cause});}
    if(planner.calendarHash(definition)!==row.DefinitionHash)
      throw error('TASKS_CALENDAR_INTEGRITY','Business calendar hash mismatch.',503);
    return {id:row.Id,name:row.Name,timeZone:row.TimeZone,revision:row.Revision,
      definition,hash:row.DefinitionHash,createdAtUtc:row.CreatedAtUtc,updatedAtUtc:row.UpdatedAtUtc};
  }
  async function readCalendar(tx,calendarId,lock=false){
    const row=(await tx.request().input('id',sql.VarChar(50),contracts.id(calendarId)).query(`
      SELECT Id,Name,TimeZone,Revision,DefinitionJson,DefinitionHash,CreatedAtUtc,UpdatedAtUtc
      FROM dbo.PemsTaskBusinessCalendars ${lock?'WITH(UPDLOCK,HOLDLOCK)':''} WHERE Id=@id;`)).recordset[0];
    return checked(row);
  }
  async function status({actorId}){
    return db.transaction(async tx=>{
      await administrator(tx,actorId);
      if(!enabled())return {enabled:false};
      await schema(tx);
      return {enabled:true,forecastOnly:true,automaticAdmission:false};
    });
  }
  async function list({actorId,page=1,limit=25}){
    const p=pagination(page,limit);
    return transaction(null,async tx=>{
      await administrator(tx,actorId);
      const total=(await tx.request().query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskBusinessCalendars;')).recordset[0].total;
      const rows=(await tx.request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(`
        SELECT Id,Name,TimeZone,Revision,DefinitionJson,DefinitionHash,CreatedAtUtc,UpdatedAtUtc
        FROM dbo.PemsTaskBusinessCalendars ORDER BY Name,Id OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return {calendars:rows.map(checked),pagination:{page,limit,total:Number(total)}};
    });
  }
  async function get({actorId,calendarId}){
    return transaction(null,async tx=>{await administrator(tx,actorId);return readCalendar(tx,calendarId);});
  }
  async function getForRule(tx,actorId,calendarId){
    gate();
    await schema(tx);
    await administrator(tx,actorId);
    return readCalendar(tx,calendarId,true);
  }
  async function versions({actorId,calendarId,page=1,limit=25}){
    const p=pagination(page,limit);
    return transaction(null,async tx=>{
      await administrator(tx,actorId);
      const current=await readCalendar(tx,calendarId);
      const request=()=>tx.request().input('id',sql.VarChar(50),calendarId);
      const total=(await request().query('SELECT COUNT_BIG(*) total FROM dbo.PemsTaskCalendarVersions WHERE CalendarId=@id;')).recordset[0].total;
      const rows=(await request().input('skip',sql.Int,p.skip).input('take',sql.Int,p.limit).query(`
        SELECT Id id,Revision revision,DefinitionHash hash,ChangedBy changedBy,CreatedAtUtc createdAtUtc
        FROM dbo.PemsTaskCalendarVersions WHERE CalendarId=@id
        ORDER BY Revision DESC OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`)).recordset;
      return {calendarId,revision:current.revision,versions:rows,pagination:{page,limit,total:Number(total)}};
    });
  }
  async function create({actorId,requestId,expectedRevision,definition}){
    const cmd=contracts.command({requestId,expectedRevision});
    if(expectedRevision!==0)throw conflict('A new calendar starts at revision zero.');
    const d=planner.calendarDefinition(definition),fingerprint=planner.calendarHash(d);
    return transaction('write',async tx=>{
      const user=await administrator(tx,actorId);
      const receipt=await db.receipt(tx,'CALENDAR_CREATE','global',user.Id,cmd,{definition:d});
      if(receipt.replay)return receipt.replay;
      const id=generateId(),vid=generateId();
      await tx.request().input('id',sql.VarChar(50),id).input('name',sql.NVarChar(160),d.name)
        .input('zone',sql.VarChar(80),d.timeZone).input('json',sql.NVarChar(sql.MAX),JSON.stringify(d))
        .input('hash',sql.Char(64),fingerprint).input('actor',sql.VarChar(50),user.Id).query(`
        INSERT dbo.PemsTaskBusinessCalendars(Id,Name,TimeZone,Revision,DefinitionJson,DefinitionHash,CreatedBy,UpdatedBy)
        VALUES(@id,@name,@zone,1,@json,@hash,@actor,@actor);`);
      await tx.request().input('id',sql.VarChar(50),vid).input('calendar',sql.VarChar(50),id)
        .input('json',sql.NVarChar(sql.MAX),JSON.stringify(d)).input('hash',sql.Char(64),fingerprint)
        .input('actor',sql.VarChar(50),user.Id).query(`
        INSERT dbo.PemsTaskCalendarVersions(Id,CalendarId,Revision,DefinitionJson,DefinitionHash,ChangedBy)
        VALUES(@id,@calendar,1,@json,@hash,@actor);`);
      await db.audit(tx,{kind:'CALENDAR',resourceId:id,actorId:user.Id,action:'BUSINESS_CALENDAR_CREATED',
        details:{revision:1,hash:fingerprint,timeZone:d.timeZone}});
      return db.putReceipt(tx,'CALENDAR_CREATE','global',user.Id,cmd,receipt.payloadHash,
        {id,revision:1,hash:fingerprint});
    });
  }
  async function revise({actorId,calendarId,requestId,expectedRevision,definition}){
    const cmd=contracts.command({requestId,expectedRevision}),d=planner.calendarDefinition(definition);
    const fingerprint=planner.calendarHash(d);
    return transaction('write',async tx=>{
      const user=await administrator(tx,actorId);
      const current=await readCalendar(tx,calendarId,true);
      const receipt=await db.receipt(tx,'CALENDAR_REVISION',calendarId,user.Id,cmd,{definition:d});
      if(receipt.replay)return receipt.replay;
      if(current.revision!==expectedRevision)throw conflict('Business calendar changed; review the latest revision.');
      if(d.timeZone!==current.timeZone)throw invalid('Time zone is part of the calendar identity. Create another calendar instead.');
      if(fingerprint===current.hash)return db.putReceipt(tx,'CALENDAR_REVISION',calendarId,user.Id,cmd,receipt.payloadHash,
        {id:calendarId,revision:current.revision,hash:fingerprint,unchanged:true});
      const next=expectedRevision+1;
      const update=await tx.request().input('id',sql.VarChar(50),calendarId).input('rev',sql.Int,expectedRevision)
        .input('name',sql.NVarChar(160),d.name).input('json',sql.NVarChar(sql.MAX),JSON.stringify(d))
        .input('hash',sql.Char(64),fingerprint).input('actor',sql.VarChar(50),user.Id).query(`
        UPDATE dbo.PemsTaskBusinessCalendars SET Name=@name,DefinitionJson=@json,
          DefinitionHash=@hash,UpdatedBy=@actor,Revision=Revision+1,UpdatedAtUtc=SYSUTCDATETIME()
        WHERE Id=@id AND Revision=@rev;
        SELECT @@ROWCOUNT n;`);
      if(update.recordset[0]?.n!==1)throw conflict('Calendar revision changed before commit.');
      await tx.request().input('id',sql.VarChar(50),generateId()).input('calendar',sql.VarChar(50),calendarId)
        .input('rev',sql.Int,next).input('json',sql.NVarChar(sql.MAX),JSON.stringify(d))
        .input('hash',sql.Char(64),fingerprint).input('actor',sql.VarChar(50),user.Id).query(`
        INSERT dbo.PemsTaskCalendarVersions(Id,CalendarId,Revision,DefinitionJson,DefinitionHash,ChangedBy)
        VALUES(@id,@calendar,@rev,@json,@hash,@actor);`);
      await db.audit(tx,{kind:'CALENDAR',resourceId:calendarId,actorId:user.Id,action:'BUSINESS_CALENDAR_REVISED',
        details:{revision:next,hash:fingerprint}});
      return db.putReceipt(tx,'CALENDAR_REVISION',calendarId,user.Id,cmd,receipt.payloadHash,
        {id:calendarId,revision:next,hash:fingerprint});
    });
  }
  async function preview({actorId,calendarId,policy,startDate,days=35,groupKey='main',now}){
    if(!policy||typeof policy!=='object'||Array.isArray(policy))throw invalid('An exact schedule policy is required.');
    return transaction(null,async tx=>{
      await administrator(tx,actorId);
      const calendar=await readCalendar(tx,calendarId);
      return planner.forecast({calendar,policy,startDate,days,groupKey,...(now?{now}:{})});
    });
  }
  return {status,list,get,getForRule,versions,create,revise,preview};
}
let live;
function service(){
  if(!live){
    const db=require('../../database/db');
    live=makeBusinessCalendars({...db,resolveAccessProfile:require('../accessProfileService').resolveAccessProfile,
      security:require('../sellerSecurity'),explicitSeller:require('../adsCanonicalScope').explicitSeller});
  }
  return live;
}
const methods=['status','list','get','versions','create','revise','preview'];
module.exports={enabled,makeBusinessCalendars,...Object.fromEntries(methods.map(name=>[name,args=>service()[name](args)]))};
