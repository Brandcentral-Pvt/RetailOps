'use strict';
const {invalid}=require('./corePersistence');
const policy=require('./r5BuyBoxPolicy');
const XLSX=require('xlsx');
const HEADERS=['Task ID','Item ID','Seller ID','Seller','ASIN','SKU','Brand','Current seller','Current price','Stock','Suspected cause','Action','Resolution remarks','Support case','Evidence confidence'];
const text=v=>v==null?'':String(v).trim();
function addSheets(book,items,taskId){
 const rows=items.filter(i=>['OPEN','ESCALATED'].includes(i.outcome)).map(i=>[taskId,i.id,i.sellerId,i.sellerName,i.asin,i.sku,i.brand,i.recordedSoldBy,i.currentPrice,i.stockLevel,i.actionId?i.suspectedCause||'':'',i.actionId?i.disposition||'':'',i.actionId?i.remarks||'':'',i.actionId?i.caseReference||'':'',i.evidenceLevel||'SUSPECTED'].map(v=>v??''));
 const sheet=XLSX.utils.aoa_to_sheet([HEADERS,...rows]);
 sheet['!autofilter']={ref:sheet['!ref']};
 sheet['!cols']=HEADERS.map((h,i)=>({wch:i===12?65:i<3?28:22}));
 XLSX.utils.book_append_sheet(book,sheet,'Resolution Template');
 const guide=[['Bulk resolution instructions'],['Edit only Suspected cause, Action, Resolution remarks, Support case and Evidence confidence.'],['Leave unworked rows blank; they will be skipped. Do not change task, item, seller or ASIN IDs.'],['Remarks require 5 to 2000 characters. Upload this workbook to the same task.'],['Allowed causes',...policy.CAUSES],['Allowed actions',...policy.DISPOSITIONS],['Evidence confidence','SUSPECTED','OBSERVED_CONDITION'],['Uploading records actions only; recovery is independently verified after submission.']];
 const instructions=XLSX.utils.aoa_to_sheet(guide);instructions['!cols']=[{wch:100},...Array.from({length:7},()=>({wch:24}))];
 XLSX.utils.book_append_sheet(book,instructions,'Instructions');
}
function parse(buffer,fileName){
 let book;
 try{book=XLSX.read(buffer,{type:'buffer',sheetRows:2502,raw:true});}catch{throw invalid('Cannot read workbook. Download a fresh resolution template.');}
 const name=book.SheetNames.includes('Resolution Template')?'Resolution Template':/\.csv$/i.test(fileName||'')?book.SheetNames[0]:null;
 if(!name)throw invalid('Workbook must contain the Resolution Template sheet.');
 const sheet=book.Sheets[name];
 if(!sheet||!sheet['!ref'])throw invalid('Resolution template is empty.');
 const range=XLSX.utils.decode_range(sheet['!fullref']||sheet['!ref']);
 if(range.e.r>2500||range.e.c>60)throw invalid('Maximum 2500 resolution rows per upload.');
 const matrix=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true,blankrows:true});
 const headers=(matrix.shift()||[]).map(text);
 if(HEADERS.some(h=>headers.filter(x=>x===h).length!==1))throw invalid('Resolution template headers are missing or duplicated. Download a fresh workbook.');
 const seen=new Set(),rows=[],errors=[];let skipped=0;
 for(let index=0;index<matrix.length;index++){
  const line=matrix[index],row=index+2;
  const r=Object.fromEntries(headers.map((h,i)=>[h,text(line[i])]));
  if(!line.some(v=>text(v)))continue;
  const asin=r.ASIN,seller=r['Seller ID'],itemId=r['Item ID'],taskId=r['Task ID'];
  const fail=error=>errors.push({row,asin,seller,error});
  if(!itemId||!seller||!asin||!taskId){fail('Task, item, seller and ASIN IDs are required.');continue;}
  if(seen.has(itemId))throw invalid('Duplicate item ID at row '+row+'. Remove duplicate rows before upload.');
  seen.add(itemId);
  if(!r['Resolution remarks']&&!r['Suspected cause']&&!r.Action&&!r['Support case']){skipped++;continue;}
  if(headers.some((h,i)=>sheet[XLSX.utils.encode_cell({r:index+1,c:i})]?.f)){fail('Formulas are not allowed in resolution rows.');continue;}
  try{
   const action=policy.action({itemId,reason:r['Suspected cause'],disposition:r.Action,evidenceLevel:r['Evidence confidence']||'SUSPECTED',note:r['Resolution remarks'],caseReference:r['Support case']||null});
   rows.push({row,asin,seller,taskId,action});
  }catch(e){fail(e.message);}
 }
 return {rows,errors,skipped};
}
module.exports={HEADERS,addSheets,parse};
