'use strict';
// Cache only immutable-shaped financial resultsets. Never cache dashboard
// authorization, live actions, alerts, task snapshots or manager options.
const {createHash}=require('node:crypto');
const gms=require('../migrations/096_gms_report_revision').sources;
const ads=require('../migrations/108_ads_report_revision').sources;
const TTL=120,MAX_BYTES=1500000,MAX_DAYS=366;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sorted=values=>[...new Set((Array.isArray(values)?values:[]).map(String))].sort();
const sets=['gmsDaily','adsDaily','sellerRows','sellingRows','topRows','sparkRows','portfolioRows'];
const validData=data=>!!data&&sets.every(k=>Array.isArray(data[k]));
const guid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function bounded(fn,ms=150){
 let timer;
 try{return await Promise.race([Promise.resolve().then(fn).catch(()=>null),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);timer.unref?.();})]);}
 finally{clearTimeout(timer);}
}
async function readRevision(pool){
 const request=pool.request();
 const checks=[...gms,...ads].map(s=>"EXISTS(SELECT 1 FROM sys.triggers WHERE object_id=OBJECT_ID(N'dbo."+s.trigger+"') AND parent_id=OBJECT_ID(N'dbo."+s.table+"') AND is_disabled=0)").join(' AND ');
 let timer;
 try{
  const result=await Promise.race([request.query("SELECT 'gms' AS domain,SourceName AS source,CONVERT(varchar(36),Revision) AS revision FROM dbo.GmsReportRevision WITH(READCOMMITTEDLOCK) WHERE "+checks+" UNION ALL SELECT 'ads',SourceName,CONVERT(varchar(36),Revision) FROM dbo.AdsReportRevision WITH(READCOMMITTEDLOCK) WHERE "+checks+";"),new Promise(resolve=>{timer=setTimeout(()=>{try{request.cancel?.();}catch{}resolve(null);},750);timer.unref?.();})]);
  const rows=result?.recordset;
  if(!Array.isArray(rows)||rows.length!==gms.length+ads.length)return null;
  const map=new Map(rows.map(r=>[r.domain+':'+r.source,r.revision]));
  const expected=[...gms.map(s=>'gms:'+s.name),...ads.map(s=>'ads:'+s.name)];
  if(!expected.every(k=>guid.test(map.get(k)||'')))return null;
  return expected.map(k=>map.get(k)).join(':');
 }catch{return null;}finally{clearTimeout(timer);}
}
function identity({user,scope,mode,startDate,endDate,days}){
 const id=user?.Id||user?.id||user?._id;
 if(!id||scope.empty||!Number.isSafeInteger(days)||days<1||days>MAX_DAYS||!['overview','products','full'].includes(mode))return null;
 const fingerprint=digest({version:1,id:String(id),role:user?.role?.Name||user?.role?.name||user?.RoleName||user?.role||null,
  permissions:sorted(user?.permissions),scope:{global:scope.isGlobal===true,unrestricted:scope.unrestricted===true,ids:sorted(scope.sellerIds),manager:scope.managerId??null},mode,startDate,endDate,days});
 return {fingerprint,userHash:digest(String(id)),mode};
}
const abort=signal=>{if(signal?.aborted){const e=Error('Dashboard request cancelled');e.code='ECANCEL';throw e;}};
function createFinancialCache({cache,read=readRevision,now=()=>Date.now()}={}){
 return async function loadFinancial(args){
  const {pool,load,signal,refresh=false}=args;
  const direct=async status=>{abort(signal);const data=await load();abort(signal);return {data,status,readAt:new Date(now()).toISOString()};};
  const keyInfo=identity(args);
  if(process.env.DASHBOARD_FINANCIAL_CACHE_ENABLED==='false'||!keyInfo)return direct('bypass');
  let store=cache;
  try{store=store||require('./cacheService');}catch{return direct('bypass');}
  if(!await bounded(()=>store.isEnabled()))return direct('bypass');
  const key=store.key('dashboard-financial-v1',keyInfo.userHash,keyInfo.mode);
  const cached=refresh?null:await bounded(()=>store.get(key));
  const revision=await bounded(()=>read(pool),800);
  abort(signal);
  if(!revision)return direct('no-revision');
  if(cached?.fingerprint===keyInfo.fingerprint&&cached.revision===revision&&validData(cached.data)&&typeof cached.readAt==='string'&&Number.isFinite(Date.parse(cached.readAt))&&now()-Date.parse(cached.readAt)>=0&&now()-Date.parse(cached.readAt)<TTL*1000){
   return {data:cached.data,status:'hit',readAt:cached.readAt};
  }
  const data=await load();abort(signal);
  const readAt=new Date(now()).toISOString();
  const after=await bounded(()=>read(pool),800);
  abort(signal);
  if(!after||after!==revision)return {data,status:'revision-changed',readAt};
  const entry={fingerprint:keyInfo.fingerprint,revision,data,readAt};
  if(!validData(data)||Buffer.byteLength(JSON.stringify(entry),'utf8')>MAX_BYTES)return {data,status:'oversize',readAt};
  await bounded(()=>store.set(key,entry,TTL));
  return {data,status:refresh?'refresh':'miss',readAt};
 };
}
module.exports={createFinancialCache,readRevision,identity,loadFinancial:createFinancialCache()};
