'use strict';
const XLSX=require('xlsx');
const {normalizeAsin,isUsableAsinCode}=require('../../utils/asinUtils');
const {toQuantity}=require('../oos/oosPolicy');

function parseBuffer(buffer){
  const wb=XLSX.read(buffer,{type:'buffer'});
  const sheet=wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet,{defval:null,raw:false});
}
function pick(row,candidates){
  const lookup={};
  for(const k of Object.keys(row||{})) lookup[String(k).replace(/[\s_-]/g,'').toLowerCase()]=row[k];
  for(const c of candidates){ const key=String(c).replace(/[\s_-]/g,'').toLowerCase(); if(lookup[key]!==undefined) return lookup[key]; }
  return undefined;
}
function parseVendor(rows){
  const out=new Map();
  for(const row of rows||[]){
    const asin=normalizeAsin(pick(row,['ASIN','asin','asin code','childasin','Asin']));
    if(!isUsableAsinCode(asin)) continue;
    const qty=toQuantity(pick(row,['Available units','available units','Available Units','quantity','qty','stock','availablequantity','old_quantity','new_quantity']));
    const status=pick(row,['Status','status','availability','availabilitystatus']);
    const prev=out.get(asin);
    if(!prev || (prev.quantity===null && qty!==null)) out.set(asin,{asin,quantity:qty,rawStatus:status==null?null:String(status)});
  }
  return [...out.values()];
}
function parseBrandCentral(rows){
  const ASIN_REGEX=/^B0[A-Z0-9]{8}$/i;
  const out=new Map();
  for(const row of rows||[]){
    const modelNo=pick(row,['Model No','ModelNo','model no','model_no','sku','SKU','Model no']);
    let asin=null;
    if(modelNo){
      const cleaned=String(modelNo).replace(/[`'"\s]/g,'').trim().toUpperCase();
      if(ASIN_REGEX.test(cleaned)) asin=cleaned;
      else {
        const m=cleaned.match(/B0[A-Z0-9]{8}/i);
        if(m) asin=m[0].toUpperCase();
      }
    }
    if(!asin){
      const direct=normalizeAsin(pick(row,['ASIN','asin','Asin']));
      if(isUsableAsinCode(direct)) asin=direct;
    }
    if(!asin || !isUsableAsinCode(asin)) continue;
    // BrandCentral: prefer old_quantity (current stock) then new_quantity
    const qty=toQuantity(pick(row,['old_quantity','old quantity','Old Quantity','new_quantity','new quantity','New Quantity','quantity','qty','stock','Available units']));
    const status=pick(row,['Status','status','availability','restocking_setting_name']);
    const prev=out.get(asin);
    if(!prev || (prev.quantity===null && qty!==null)) out.set(asin,{asin,quantity:qty,rawStatus:status==null?null:String(status)});
  }
  return [...out.values()];
}
module.exports={parseBuffer,parseVendor,parseBrandCentral};
