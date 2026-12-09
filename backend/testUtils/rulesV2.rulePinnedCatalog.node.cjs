'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {groupPinnedCatalog,pinnedCatalogJoin}=require('../services/tasks/rulePinnedCatalog');
test('rule task rechecks group only identical seller merchant mappings',()=>{
  const pins=[{catalogId:'a1',sellerId:'s1',asin:'B000000001'},{catalogId:'a2',sellerId:'s2',asin:'B000000001'},
    {catalogId:'a3',sellerId:'s3',asin:'B000000002'}];
  const mapping=new Map([['s1',['B','A']],['s2',['A','B']],['s3',['A']]]);
  assert.deepEqual(groupPinnedCatalog(['s1','s2','s3'],pins,mapping),[
    {sellerIds:['s1','s2'],merchantIds:['A','B'],pins:pins.slice(0,2)},
    {sellerIds:['s3'],merchantIds:['A'],pins:pins.slice(2)}
  ]);
  assert.equal(groupPinnedCatalog(['s1','s2','s3'],pins,new Map()).length,1);
  assert.throws(()=>groupPinnedCatalog(['s1'],pins,mapping),/outside/);
  assert.match(pinnedCatalogJoin,/a\.Id=pin\.catalogId COLLATE Latin1_General_100_BIN2/);
  assert.match(pinnedCatalogJoin,/a\.AsinCode=pin\.asin COLLATE Latin1_General_100_BIN2/);
});
