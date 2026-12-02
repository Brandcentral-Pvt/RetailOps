'use strict';
// Shared catalog capture boundary. Records only raw provider candidates; receipt
// time does not establish observation freshness or Buy Box recovery.
const { createHash } = require('node:crypto');
const CONTEXT = 'CREATORS_DEFAULT_IN';
const ident = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,50}$/.test(v);
const merchant = v => typeof v === 'string' && /^[A-Z0-9]{1,50}$/.test(v);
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

module.exports = { CONTEXT, ident, merchant, normalizeRawOffer, captureEnabled, captureCreatorObservation };
