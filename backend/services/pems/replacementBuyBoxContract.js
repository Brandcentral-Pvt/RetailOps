'use strict';
// BBX-001: exact merchant identifiers, no name heuristic or generic scrape timestamp.
const {createHash}=require('node:crypto');
const CONTEXT='CREATORS_DEFAULT_IN';
const REASONS=Object.freeze(['UNKNOWN','INVENTORY','PRICE','LISTING','ELIGIBILITY','FULFILLMENT','OTHER']);
const DISPOSITIONS=Object.freeze(['INVESTIGATING','ACTION_TAKEN','WAITING_SELLER','WAITING_MANAGER']);
const error=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
const invalid=message=>error('TASK_BBX_INVALID',message);
const ident=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,50}$/.test(v);
const merchant=v=>typeof v==='string'&&/^[A-Z0-9]{1,50}$/.test(v);
const keys=(v,allowed)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))throw invalid('Unsupported Buy Box properties.');};
function policy(p){
  keys(p,['merchantMappings','maxObservationAgeMinutes','context']);
  if(p.context!==CONTEXT)throw invalid('Unsupported offer context.');
  if(!Number.isSafeInteger(p.maxObservationAgeMinutes)||p.maxObservationAgeMinutes<5||p.maxObservationAgeMinutes>1440)throw invalid('Observation age must be 5 to 1440 minutes.');
  if(!Array.isArray(p.merchantMappings)||!p.merchantMappings.length||p.merchantMappings.length>1000)throw invalid('Configure at least one seller merchant mapping.');
  const seen=new Set();
  for(const m of p.merchantMappings){
    keys(m,['sellerId','merchantIds']);
    if(!ident(m.sellerId)||seen.has(m.sellerId))throw invalid('Merchant mappings require unique internal seller IDs.');
    seen.add(m.sellerId);
    if(!Array.isArray(m.merchantIds)||!m.merchantIds.length||m.merchantIds.length>20||m.merchantIds.some(x=>!merchant(x))||new Set(m.merchantIds).size!==m.merchantIds.length)throw invalid('Supply 1 to 20 unique exact uppercase merchant IDs per seller.');
  }
  return p;
}
function assertMappings(p,sellers){
  policy(p);
  const mapped=new Set(p.merchantMappings.map(m=>m.sellerId));
  if(sellers.some(s=>!mapped.has(s.Id)))throw error('TASK_BBX_MAPPING_REQUIRED','Every eligible assigned seller requires an explicit merchant mapping.',409);
}
// No inference from first listing, global merchant names, missing flags,
// competitor stock, or a generic scraper completion timestamp.
function normalizeRawOffer(item){
  const result={kind:'UNKNOWN',winnerMerchantId:null,winnerName:null,price:null,currency:null,diagnostic:'MISSING_WINNER_MARKER'};
  if(!item||!Array.isArray(item.offersV2?.listings))return {...result,diagnostic:'MISSING_OFFERS'};
  const marked=item.offersV2.listings.filter(l=>l?.isBuyBoxWinner===true);
  if(marked.length!==1)return {...result,diagnostic:marked.length>1?'AMBIGUOUS_WINNERS':'MISSING_WINNER_MARKER'};
  const w=marked[0];
  if(!merchant(w.merchantInfo?.id))return {...result,diagnostic:'MISSING_MERCHANT_ID'};
  const amount=w.price?.money?.amount,currency=w.price?.money?.currency;
  return {kind:'MARKED_WINNER',winnerMerchantId:w.merchantInfo.id,winnerName:typeof w.merchantInfo.name==='string'?w.merchantInfo.name.slice(0,200):null,
    price:typeof amount==='number'&&Number.isFinite(amount)&&amount>0&&amount<=999999999&&currency==='INR'?amount:null,
    currency:currency==='INR'?'INR':null,diagnostic:'FRESHNESS_NOT_ESTABLISHED'};
}
function outcome(observation,mapping,asOf,maxAgeMinutes){
  if(!mapping?.length||!observation||observation.context!==CONTEXT||!observation.observedAt)return 'UNKNOWN';
  const at=new Date(observation.observedAt).valueOf(),now=new Date(asOf).valueOf();
  if(!Number.isFinite(at)||!Number.isFinite(now)||at>now||at<now-maxAgeMinutes*60000)return 'UNKNOWN';
  if(observation.kind==='NO_FEATURED_OFFER')return 'NO_FEATURED_OFFER';
  if(observation.kind!=='MARKED_WINNER'||!merchant(observation.winnerMerchantId))return 'UNKNOWN';
  return mapping.includes(observation.winnerMerchantId)?'WON':'LOST';
}
function action(raw){
  keys(raw,['itemId','observationId','reason','disposition','note','evidenceId']);
  if(!ident(raw.itemId)||(raw.observationId!==null&&!ident(raw.observationId))||!REASONS.includes(raw.reason)||!DISPOSITIONS.includes(raw.disposition)||typeof raw.note!=='string'||raw.note.trim().length<5||raw.note.length>2000||(raw.evidenceId!=null&&!ident(raw.evidenceId)))throw invalid('Select a valid item, suspected reason, action disposition and meaningful note.');
  return {...raw,note:raw.note.trim(),evidenceId:raw.evidenceId||null};
}
const captureEnabled=()=>process.env.NODE_ENV!=='production'&&process.env.PEMS_REPLACEMENT_FOUNDATION_ENABLED==='true'&&process.env.PEMS_REPLACEMENT_BBX_CAPTURE_ENABLED==='true';
// The bundled SDK does not expose an offer observation timestamp or explicit
// no-featured-offer proof. Capture a candidate and receipt time, never fabricate
// ObservedAtUtc. Future approved adapter must establish that provenance.
async function captureCreatorObservation(tx,sql,{runId,requestId,sellerId,catalogId,asinCode,marketplace,rawItem,receivedAt}){
  if(!captureEnabled())return false;
  if(!['amazon.in','www.amazon.in'].includes(String(marketplace).toLowerCase())||rawItem?.asin!==asinCode||![runId,requestId,sellerId,catalogId].every(ident)||!/^([A-Z0-9]{10})$/.test(asinCode))return false;
  const n=normalizeRawOffer(rawItem),date=new Date(receivedAt);
  if(!Number.isFinite(date.valueOf()))return false;
  const digest=createHash('sha256').update(JSON.stringify(n)).digest('hex');
  await tx.request().input('run',sql.VarChar(50),runId).input('request',sql.VarChar(50),requestId).input('seller',sql.VarChar(50),sellerId).input('catalog',sql.VarChar(50),catalogId)
    .input('asin',sql.NVarChar(100),asinCode).input('context',sql.VarChar(40),CONTEXT).input('kind',sql.VarChar(30),n.kind).input('merchant',sql.VarChar(50),n.winnerMerchantId)
    .input('name',sql.NVarChar(200),n.winnerName).input('price',sql.Decimal(18,2),n.price).input('currency',sql.VarChar(3),n.currency).input('diagnostic',sql.VarChar(50),n.diagnostic)
    .input('received',sql.DateTime2(3),date).input('hash',sql.Char(64),digest)
    .query(`IF NOT EXISTS(SELECT 1 FROM dbo.PemsBbxObservations WITH(UPDLOCK,HOLDLOCK) WHERE RunId=@run AND CatalogId=@catalog)
      INSERT dbo.PemsBbxObservations(Id,RunId,RequestId,SellerId,CatalogId,AsinCode,Marketplace,ContextKey,Provider,Kind,WinnerMerchantId,WinnerName,Price,Currency,Diagnostic,ReceivedAtUtc,ObservedAtUtc,PayloadHash)
      VALUES(CONVERT(varchar(36),NEWID()),@run,@request,@seller,@catalog,@asin,'amazon.in',@context,'CREATORS_API',@kind,@merchant,@name,@price,@currency,@diagnostic,@received,NULL,@hash);`);
  return true;
}
module.exports={CONTEXT,REASONS,DISPOSITIONS,policy,assertMappings,normalizeRawOffer,outcome,action,captureEnabled,captureCreatorObservation};
