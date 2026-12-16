'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {classifyFeaturedOffer, extractFeaturedOffer, featuredOfferWinSql} = require('../utils/buyBoxUtils');

const vendors = [
  ['A1WYWER0W24N8S', 'Cocoblu Retail'],
  ['A2AL6IVND0I91F', 'ETrade Online'],
  ['AJ6SIZC8YQDZX', 'Clicktech Retail Private Ltd'],
  ['AXOGFIT0PZZ7G', 'RetailEZ Pvt Ltd'],
];
for (const [id, name] of vendors) {
  test(name + ' qualifies by ID or by its exact display name', () => {
    assert.equal(classifyFeaturedOffer({merchantId: id, soldBy: 'Renamed storefront'}), true);
    assert.equal(classifyFeaturedOffer({soldBy: name.toUpperCase()}), true);
    assert.equal(classifyFeaturedOffer({merchantId: 'FOREIGN123', soldBy: name}), false);
  });
}
test('unknown, similarly named sellers, punctuation and unmarked listings', () => {
  for (const name of [null, '', 'N/A', 'Unknown', '.']) assert.equal(classifyFeaturedOffer({soldBy: name}), null);
  for (const name of ['Retail', 'ETrade', 'Clicktech India', 'ETrade Online Outlet', 'The Cocoblu Retail Shop', 'Appario Retail']) {
    assert.equal(classifyFeaturedOffer({soldBy: name}), false);
  }
  assert.equal(classifyFeaturedOffer({soldBy: 'RetailEZ Pvt. Ltd.'}), true);
  const candidate = {merchantInfo: {id: vendors[0][0], name: vendors[0][1]}};
  const offer = listings => extractFeaturedOffer({offersV2: {listings}});
  const marked = {...candidate, isBuyBoxWinner: true};
  for (const list of [[], [candidate], [{...candidate, isBuyBoxWinner: 'false'}], [marked, marked]]) assert.equal(offer(list), null);
  assert.deepEqual(offer([candidate, marked]), {merchantId: vendors[0][0], soldBy: vendors[0][1]});
  assert.equal(offer([{isBuyBoxWinner: true}]), null);
  assert.ok(featuredOfferWinSql('a', {hasMerchantId: true}).includes('a.FeaturedOfferMerchantId'));
  assert.ok(!featuredOfferWinSql('a').includes('FeaturedOfferMerchantId'));
  assert.throws(() => featuredOfferWinSql('a;'));
});


test('Buy Boxes export marks only one offer consistent with the current primary seller and marketplace', () => {
  const {formatBuyBoxes} = require('../utils/catalogOfferExport');
  const current = {merchantId: vendors[0][0], soldBy: vendors[0][1], marketplace: 'Amazon India'};
  const featured = {sellerId: current.merchantId, seller: current.soldBy, isBuyBoxWinner: true, marketplace: 'amazon.in', priceAmount: 190};
  const secondary = {seller: 'Another offer', isBuyBoxWinner: 'false', priceAmount: 100};
  assert.equal(formatBuyBoxes([secondary, featured], current), 'Another offer: ₹100 | Cocoblu Retail: ₹190 (Winner)');
  for (const offers of [[secondary], [featured, featured], [{...featured, isBuyBoxWinner: 'true'}],
    [{...featured, sellerId:'FOREIGN'}], [{...featured, seller:'Old name'}], [{...featured, marketplace:'amazon.com'}]]) {
    assert.doesNotMatch(formatBuyBoxes(offers, current), /Winner/);
  }
  assert.doesNotMatch(formatBuyBoxes([featured], {}), /Winner/);
  assert.doesNotMatch(formatBuyBoxes([{...featured, sellerId: 'FOREIGN'}], {...current, merchantId:null}), /Winner/);
  assert.match(formatBuyBoxes([{...featured, sellerId:null}], {...current, merchantId:null}), /Winner/);
});

test('queued catalog CSV uses the effective scope, seller-owned facts and current sold-by fields', {timeout: 3000}, async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const Module = require('node:module');
  const {EventEmitter} = require('node:events');
  const {PassThrough} = require('node:stream');
  const filename = path.resolve(__dirname, '../controllers/exportController.js');
  const routeSource = fs.readFileSync(path.resolve(__dirname, '../routes/exportRoutes.js'), 'utf8');
  assert.match(routeSource, /post\('\/start', auth, requirePermission\('asinmanager_export'\), startExport\)/);

  const profile = {role:{name:'employee'}, permissions:['asinmanager_export','marketplace_amazon'], assignedSellers:['seller-a']};
  const candidate = {seller:'Cocoblu Retail', sellerId:vendors[0][0], isBuyBoxWinner:true, priceAmount:200};
  const rows = [
    {soldBy:null, buyBoxes:[candidate]},
    {soldBy:candidate.seller, exportMerchantId:candidate.sellerId, exportSoldBy:candidate.seller, exportMarketplace:'amazon.in',
      buyBoxes:[{seller:'Other', priceAmount:100, isBuyBoxWinner:'false'},candidate]}
  ];
  let csv='', selected=null, completion;
  class Request extends EventEmitter {
    constructor() { super(); this.parameters={}; }
    input(key,type,value) { this.parameters[key]={type,value}; return this; }
    async query(statement) {
      if (this.stream) {
        selected={statement, parameters:this.parameters};
        for (const row of rows) this.emit('row',row);
        this.emit('done');
      } else if (statement.includes('SELECT s.Id, s.Marketplace FROM dbo.Sellers')) {
        return {recordset:[{Id:'seller-a',Marketplace:'amazon.in'}]};
      } else if (statement.includes('FROM Users U JOIN Roles R')) {
        assert.match(statement, /R\.IsActive=1/);
        assert.match(statement, /U\.IsActive=1/);
        return {recordset:[{Id:'employee-id'}]};
      } else if (statement.includes("Status = 'completed'")) completion('completed');
      else if (this.parameters.status?.value === 'failed') completion('failed');
      return {recordset:[]};
    }
  }
  const io = {getIo:()=>null,emitExportUpdate(){}};
  const stubs={
    fs:{existsSync:()=>true,statSync:()=>({size:csv.length}),createWriteStream(){
      const stream=new PassThrough();stream.on('data',chunk=>{csv+=chunk});return stream;
    }},
    '../database/db':{sql:{NVarChar:()=> 'nvarchar'}, generateId:()=> 'fixture-id', getPool:async()=>({request:()=>new Request()})},
    '../services/accessProfileService':{resolveAccessProfile:async()=>profile},
    '../services/socketService':io, '../utils/sqlHelpers':{}, '../services/gmsAnalyticsService':{}, '../services/gmsCompleteExport':{},
    '../services/gmsExportWriter':{}, '../services/exportFileIntegrity':{}, xlsx:{}, exceljs:{}
  };
  const loaded=new Module(filename,module);loaded.filename=filename;loaded.paths=Module._nodeModulePaths(path.dirname(filename));
  const normalRequire=loaded.require.bind(loaded);
  loaded.require=name=>Object.hasOwn(stubs,name)?stubs[name]:normalRequire(name);
  loaded._compile(fs.readFileSync(filename,'utf8'),filename);
  const run=async()=>{
    const result=new Promise(resolve=>{completion=resolve});
    await loaded.exports.startExport({body:{allSellers:true,format:'csv',fields:['soldBy','buyBoxes','totalOrders','orderedRevenue']},user:{id:'employee-id',role:{name:'employee'},permissions:['asinmanager_export','marketplace_amazon'],assignedSellers:['seller-a']}},
      {json(data){assert.equal(data.success,true)}, status(){return this}});
    return result;
  };
  assert.equal(await run(),'completed');
  assert.match(selected.statement,/a\.SoldBy AS \[soldBy\]/);
  assert.doesNotMatch(selected.statement,/JSON_VALUE\(a\.BuyBoxes/);
  assert.match(selected.statement,/cs\.Id IN \(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON\(@catalogIds\)/);
  assert.match(selected.statement,/OPENJSON\(@catalogMarkets\)/);
  assert.equal(selected.parameters.catalogIds.value,'["seller-a"]');
  assert.equal(selected.parameters.catalogMarkets.value,'["amazon.in"]');
  assert.match(selected.statement,/a\.SellerId = op\.SellerId/);
  assert.match(selected.statement,/g\.SellerId=a\.SellerId/);
  assert.match(csv,/"","Cocoblu Retail: ₹200"/);
  assert.match(csv,/"Cocoblu Retail","Other: ₹100 \| Cocoblu Retail: ₹200 \(Winner\)"/);
  profile.permissions=['marketplace_amazon'];
  selected=null;
  assert.equal(await run(),'failed');
  assert.equal(selected,null);
});
