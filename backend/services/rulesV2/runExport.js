'use strict';

// CSV data can include seller-controlled names and SKUs. Quote every cell and
// neutralize spreadsheet formula prefixes, including leading whitespace.
function cell(value) {
  if(value===null||value===undefined)return '""';
  let text=String(value);
  if(typeof value==='string'&&(/^[\s\uFEFF]*[=+\-@]/.test(text)||/^[\t\r\n]/.test(text)))text="'"+text;
  return '"'+text.replace(/"/g,'""')+'"';
}
function exportRows(run,rows,selection,showTaskLinks) {
  const headings=['Run ID','Rule version','Catalog ID','Seller ID','Seller name','ASIN','SKU','Verdict','Evidence JSON','Action'];
  if(showTaskLinks)headings.push('Task ID','Task disposition');
  const csv=[headings.map(cell).join(',')];
  for(const row of rows){
    const values=[run.id,run.version,row.catalogId,row.sellerId,row.sellerName,row.asin,row.sku,row.verdict,row.evidence,row.action];
    if(showTaskLinks)values.push(row.taskId,row.taskDisposition);
    csv.push(values.map(cell).join(','));
  }
  return {fileName:'ruleset-'+run.id+'-'+selection.toLowerCase()+'.csv',count:rows.length,csv:csv.join('\r\n')+'\r\n'};
}
module.exports={cell,exportRows};
