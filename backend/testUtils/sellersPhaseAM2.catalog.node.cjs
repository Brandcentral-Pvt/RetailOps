'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeCode,parentKey,canonical}=require('../services/catalogIdentity');
const {filter,pageSpec}=require('../services/catalogReadFilters');
const sql={NVarChar:'nvarchar',Decimal:()=> 'decimal',Int:'int',Bit:'bit',Date:'date'};
const build=filters=>{const args={};const where=filter({input(k,t,v){args[k]=v;return this;}},sql,filters);return {where,args};};
test('AM2: catalog normalization retains real E-digit ASINs and leading zeroes; rejects damaged or wrong format',()=>{
  assert.equal(normalizeCode(' b0he123456 ','Amazon India'),'B0HE123456');
  assert.equal(normalizeCode('0000123456','amazon.in'),'0000123456');
  assert.equal(normalizeCode('abc-001','ajio'),'ABC-001');
  for(const invalid of ['1.04E+11','702793000000','ABC 001',12345,'',null])assert.throws(()=>normalizeCode(invalid,'amazon.in'),{status:400});
});
test('AM2: seller-qualified canonical identity and standalone parent fallback',()=>{
  assert.match(canonical(),/catalogCanonical.SellerId=a.SellerId/);
  assert.match(canonical(),/MIN\(catalogCanonical.Id\)/);
  assert.match(parentKey(),/COALESCE\(NULLIF\(UPPER\(LTRIM\(RTRIM\(a.ParentAsin\)\)\),''\),UPPER\(LTRIM\(RTRIM\(a.AsinCode\)\)\)\)/);
});
test('AM2: zero values, literal search, exact JSON tags, dates, and disjoint availability states',()=>{
 const {where,args}=build({maxPrice:0,maxReviewCount:'0',search:'A%_B[',selectedTags:['Sale','New'],buyBoxWin:false,availabilityStatus:'In Stock',minReleaseDate:'2026-01-01',maxReleaseDate:'2026-02-01'});
 assert.equal(args.maxPrice,0);assert.equal(args.maxReviewCount,0);
 assert.equal(args.search,'%A[%][_]B[[]%');
 assert.equal(args.catalogTag0,'Sale');assert.match(where,/OPENJSON\(CASE WHEN ISJSON\(a.Tags\)=1/);
 assert.match(where,/AND NOT \(/);assert.match(where,/DATEADD\(day,1,@maxReleaseDate\)/);
 assert.match(where,/Archived/);
 assert.deepEqual(build({selectedTags:['Sale','New'] }),build({tags:['Sale','New']}));
});
test('AM2: malformed filters and excessive pagination fail closed',()=>{
 for(const filters of [{minPrice:'NaN'},{minPrice:'10',maxPrice:'5'},{maxBSR:'1.2'},{buyBoxWin:'maybe'},{minReleaseDate:'2026-02-30'},{ageFilter:'toString'}])assert.throws(()=>build(filters),{status:400});
 assert.deepEqual(pageSpec('2','5000',200),{page:2,limit:200});
 assert.throws(()=>pageSpec('0',25),{status:400});
});
