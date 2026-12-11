'use strict';
const {randomUUID}=require('node:crypto');
const {CONTEXT,merchant}=require('../catalog/buyBoxObservation');
const KEY='R5_HTTPS_OFFER_PROVIDER';
const NATIVE='R5_AMAZON_IN_PAGE';
function configuration(env=process.env){
  if(env.TASKS_R5_TRUSTED_PROVIDER_ENABLED!=='true')return {installed:false,adapterKey:null,reason:'PROVIDER_DISABLED'};
  if(!env.TASKS_R5_PROOF_PROVIDER_URL&&!env.TASKS_R5_PROOF_PROVIDER_TOKEN)return {installed:true,adapterKey:NATIVE,reason:null};
  try{
    const url=new URL(env.TASKS_R5_PROOF_PROVIDER_URL);
    const token=env.TASKS_R5_PROOF_PROVIDER_TOKEN;
    if(url.protocol!=='https:'||url.username||url.password||url.hash||!token||/[\r\n]/.test(token))throw Error('invalid');
    return {installed:true,adapterKey:KEY,reason:null};
  }catch{return {installed:false,adapterKey:null,reason:'PROVIDER_CONFIGURATION_MISSING'};}
}
function makeProvider({env=process.env,fetchImpl=globalThis.fetch,clock=()=>new Date(),observe=asin=>require('../playwrightScraperService').observeFeaturedOffer(asin)}={}){
  return {async verifyOffer(scope){
    const unavailable=diagnostic=>({status:'UNAVAILABLE',diagnostic});
    if(!configuration(env).installed)return unavailable('PROVIDER_CONFIGURATION_MISSING');
    if(scope.context!==CONTEXT||scope.marketplace!=='amazon.in'||!Array.isArray(scope.merchantIds)||!scope.merchantIds.length||!scope.merchantIds.every(merchant))return unavailable('PINNED_MERCHANT_MAPPING_MISSING');
    if(configuration(env).adapterKey===NATIVE){
      if(!scope.catalogMonitoring)return unavailable('PAGE_SOURCE_NOT_ALLOWED_FOR_EXPLICIT_POLICY');
      try{
        const result=await observe(scope.asinCode),received=clock().toISOString();
        if(result?.source!=='AMAZON_IN_PRODUCT_PAGE'||result.asin!==scope.asinCode||!merchant(result.merchantId))return unavailable('INVALID_PAGE_OBSERVATION');
        return {status:'AVAILABLE',proof:{trust:'DIRECT_PAGE_OBSERVATION',adapterKey:NATIVE,providerRequestId:randomUUID(),context:scope.context,marketplace:scope.marketplace,sellerId:scope.sellerId,catalogId:scope.catalogId,asinCode:scope.asinCode,requestStartedAtUtc:result.startedAtUtc,observedAtUtc:result.observedAtUtc,receivedAtUtc:received,kind:'MARKED_WINNER',winnerMerchantId:result.merchantId}};
      }catch{return unavailable('PAGE_OBSERVATION_UNAVAILABLE');}
    }
    if(typeof fetchImpl!=='function')return unavailable('PROVIDER_CONFIGURATION_MISSING');
    const started=clock().toISOString(),nonce=randomUUID();
    const request={nonce,context:scope.context,marketplace:scope.marketplace,asinCode:scope.asinCode,sellerId:scope.sellerId,catalogId:scope.catalogId,requestStartedAtUtc:started};
    try{
      const response=await fetchImpl(env.TASKS_R5_PROOF_PROVIDER_URL,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.TASKS_R5_PROOF_PROVIDER_TOKEN},body:JSON.stringify(request),signal:AbortSignal.timeout(20000)});
      if(!response.ok)return unavailable('PROVIDER_HTTP_ERROR');
      const raw=await response.json(),received=clock().toISOString();
      if(!raw||!Object.entries(request).every(([k,v])=>raw[k]===v)||typeof raw.providerRequestId!=='string'||!/^[A-Za-z0-9_-]{1,50}$/.test(raw.providerRequestId)||typeof raw.observedAtUtc!=='string'||!['MARKED_WINNER','NO_FEATURED_OFFER'].includes(raw.kind)|| (raw.kind==='MARKED_WINNER'?!merchant(raw.winnerMerchantId):raw.winnerMerchantId!==null))return unavailable('INVALID_PROVIDER_RESPONSE');
      const observed=Date.parse(raw.observedAtUtc);
      if(!Number.isFinite(observed)||new Date(observed).toISOString()!==raw.observedAtUtc||observed<Date.parse(started)||observed>Date.parse(received)||Date.parse(started)<Date.parse(scope.submittedAtUtc))return unavailable('STALE_PROVIDER_OBSERVATION');
      return {status:'AVAILABLE',proof:{trust:'PROVIDER_ATTESTED',adapterKey:KEY,providerRequestId:raw.providerRequestId,context:scope.context,marketplace:scope.marketplace,sellerId:scope.sellerId,catalogId:scope.catalogId,asinCode:scope.asinCode,requestStartedAtUtc:started,observedAtUtc:raw.observedAtUtc,receivedAtUtc:received,kind:raw.kind,winnerMerchantId:raw.winnerMerchantId}};
    }catch{return unavailable('PROVIDER_REQUEST_FAILED');}
  }};
}
module.exports={configuration,makeProvider};
