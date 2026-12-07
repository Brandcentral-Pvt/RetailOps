'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const XLSX=require('xlsx');
const {parseInventoryPair}=require('../services/inventory/dailyInventoryParser');
const {workbookFormat}=require('../services/inventory/dailyInventoryWorkbook');

function workbook(rows,format='xlsx',modify=()=>{}) {
  const sheet=XLSX.utils.aoa_to_sheet(rows);
  modify(sheet);
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,'Source report');
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['An unrelated tab']]),'Instructions');
  return Buffer.from(XLSX.write(book,{bookType:format,type:'buffer',compression:true}));
}
const brandRows=[['SKU','Model No','old_quantity','new_quantity','name'],[17,'B000000001',1000,0,'Shirt, blue']];
const vcRows=[['SKU','ASIN','warehouse','available units'],['000017','B000000001','DEL',0],['000017','B000000001','BOM',1250]];
const vendorCsv=Buffer.from('SKU,ASIN,warehouse,available units\n000017,B000000001,BOM,1250\n');

for(const format of ['xlsx','biff8'])test(format+' sources preserve the formatted SKU, literal ASIN, numeric quantities and warehouses',()=>{
  const brandCentral=workbook(brandRows,format,sheet=>{sheet.A2.z='000000';sheet.C2.z='#,##0';});
  const vendorCentral=workbook(vcRows,format,sheet=>{sheet.D3.z='#,##0';});
  assert.equal(workbookFormat(brandCentral),format==='xlsx'?'xlsx':'xls');
  const {rows,summary}=parseInventoryPair({brandCentral,vendorCentral});
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].asin,rows[0].sku,rows[0].brandQuantity,rows[0].proposedBrandQuantity,rows[0].vcQuantity,rows[0].title],
    ['B000000001','000017',1000,0,1250,'Shirt, blue']);
  assert.deepEqual(rows[0].warehouses.map(w=>[w.code,w.quantity]),[['DEL',0],['BOM',1250]]);
  assert.equal(summary.differentPairs,1);
});

test('reports may mix CSV and Excel while retaining the same row validation',()=>{
  const source=workbook(brandRows,'xlsx',sheet=>{sheet.A2.z='000000';});
  assert.equal(parseInventoryPair({brandCentral:source,vendorCentral:vendorCsv}).rows[0].matchStatus,'QUANTITY_DIFF');
  const fractional=workbook([brandRows[0],['000017','B000000001',1.25,'','T']]);
  assert.throws(()=>parseInventoryPair({brandCentral:fractional,vendorCentral:vendorCsv}),/whole, nonnegative quantity/);
  assert.throws(()=>parseInventoryPair({brandCentral:workbook(vcRows),vendorCentral:vendorCsv}),/missing column/);
});

test('damaged workbooks and data beyond the supported first-sheet rectangle are rejected, never clipped',()=>{
  const valid=workbook(brandRows);
  assert.throws(()=>parseInventoryPair({brandCentral:valid.subarray(0,valid.length-22),vendorCentral:vendorCsv}),{code:'INVALID_INVENTORY_WORKBOOK'});
  const wide=workbook(brandRows,'xlsx',sheet=>{
    const pos=XLSX.utils.encode_cell({r:1,c:128});
    sheet[pos]={t:'s',v:'outside supported columns'};
    sheet['!ref']='A1:'+pos;
  });
  assert.throws(()=>parseInventoryPair({brandCentral:wide,vendorCentral:vendorCsv}),/128 columns/);
  const tall=workbook(brandRows,'xlsx',sheet=>{sheet.A50002={t:'s',v:'a trailing populated row'};sheet['!ref']='A1:E50002';});
  assert.throws(()=>parseInventoryPair({brandCentral:tall,vendorCentral:vendorCsv}),/50000 data rows/);
});
