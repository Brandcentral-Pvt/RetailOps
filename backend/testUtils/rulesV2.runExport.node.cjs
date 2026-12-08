'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {cell,exportRows}=require('../services/rulesV2/runExport');
test('rule export quotes cells and neutralizes spreadsheet formula prefixes',()=>{
  assert.equal(cell('=1+1'),'"\'=1+1"');
  assert.equal(cell('  @formula'),'"\'  @formula"');
  assert.equal(cell('normal,"text"'),'"normal,""text"""');
  assert.equal(cell(null),'""');
  const run={id:'run1',version:2};
  const rows=[{sellerId:'s1',sellerName:'Seller',asin:'B000000001',sku:'+SUM(1)',verdict:'MATCHED',evidence:'{"stock":0}',taskId:'task1'}];
  const report=exportRows(run,rows,'MATCHED',false);
  assert.equal(report.count,1);
  assert.doesNotMatch(report.csv,/task1|Task ID/);
  assert.match(exportRows(run,rows,'ALL',true).csv,/Task ID/);
});
