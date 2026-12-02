'use strict';

// Employee actions document work only. Neither an ETA nor a case receipt
// may be converted to verified physical or marketplace stock recovery.
const {invalid}=require('./corePersistence');
const DISPOSITIONS=Object.freeze([
 'INVESTIGATING','SELLER_CONTACTED','WAITING_FOR_STOCK',
 'REPLENISHMENT_CONFIRMED','ESCALATION_REQUESTED'
]);
const SOURCES=Object.freeze(['RETAILOPS','BRAND_CENTRAL','VENDOR_CENTRAL','MANUAL']);
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,50}$/.test(v);
const isoDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&
 !Number.isNaN(Date.parse(v+'T00:00:00.000Z'))&&
 new Date(v+'T00:00:00.000Z').toISOString().startsWith(v);
function action(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||
   Object.keys(input).some(k=>!['itemId','disposition','note','sourceKey','externalReceipt',
     'etaDate','followUpDate'].includes(k)))throw invalid('Unsupported OOS action fields.');
 const {itemId,disposition,sourceKey,note}=input;
 if(!validId(itemId)||!DISPOSITIONS.includes(disposition)||!SOURCES.includes(sourceKey)||
    typeof note!=='string'||note.trim().length<5||note.length>2000||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(note))
   throw invalid('Document exact ASIN, approved disposition and meaningful next action.');
 for(const key of ['etaDate','followUpDate']){
   if(input[key]!=null&&!isoDate(input[key]))throw invalid('Invalid ISO calendar date in '+key+'.');
 }
 if(input.externalReceipt!=null&&(typeof input.externalReceipt!=='string'||
    input.externalReceipt.length<2||input.externalReceipt.length>200||
    /[\u0000-\u001f]/.test(input.externalReceipt)))
   throw invalid('Invalid external source/case receipt.');
 if(disposition==='REPLENISHMENT_CONFIRMED'&&!input.etaDate)
   throw invalid('A replenishment commitment requires an explicit seller ETA.');
 if(disposition==='SELLER_CONTACTED'&&!input.externalReceipt)
   throw invalid('Seller contact requires an explicit attributable receipt.');
 return {
  itemId,disposition,sourceKey,note:note.trim(),etaDate:input.etaDate||null,
  followUpDate:input.followUpDate||null,externalReceipt:input.externalReceipt||null
 };
}
module.exports={action,DISPOSITIONS,SOURCES,isoDate};
