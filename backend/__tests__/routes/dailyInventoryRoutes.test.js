'use strict';

const express = require('express');
const request = require('supertest');
const {parseInventoryPair} = require('../../services/inventory/dailyInventoryParser');

let mockActor;
jest.mock('../../middleware/auth',()=>({
  authenticate(req,res,next) {
    if (!mockActor) return res.status(401).json({success:false});
    req.user=mockActor; next();
  },
  requirePermission:permission=>(req,res,next)=>req.user.permissions.includes(permission)
    ? next() : res.status(403).json({success:false})
}));
jest.mock('../../services/inventory/dailyInventoryService',()=>({
  MAX_FILE_BYTES:10*1024*1024,listSellers:jest.fn(),overview:jest.fn(),searchItems:jest.fn(),latest:jest.fn(),history:jest.fn(),preview:jest.fn(),publish:jest.fn()
}));
const inventory=require('../../services/inventory/dailyInventoryService');
const router=require('../../routes/dailyInventoryRoutes');
const app=express();
const root='/api/inventory/daily';
app.use(root,router);

const brand=Buffer.from('SKU,model no,old_quantity\nSKU-1,B000000001,12\n');
const vendor=Buffer.from('SKU,ASIN,Warehouse,Available Units\nSKU-1,B000000001,DEL1,0\n');
const fields={sellerId:'seller-one',reportDate:'2025-10-29'};
const hash='a'.repeat(64);
const both=call=>call.attach('brandCentral',brand,'brand.csv').attach('vendorCentral',vendor,'vc.csv');
const form=path=>request(app).post(root+path).field('sellerId',fields.sellerId).field('reportDate',fields.reportDate);

beforeEach(()=>{
  jest.resetAllMocks();
  mockActor={Id:'worker',role:{Name:'brand_manager'},permissions:['inventoryreport_view','inventoryreport_upload'],assignedSellers:['seller-one']};
  inventory.preview.mockImplementation(async(actor,body,files)=>({...parseInventoryPair(files),expectedRevision:0,previewHash:hash}));
  inventory.publish.mockImplementation(async(actor,body,files)=>({snapshot:{revision:1},summary:parseInventoryPair(files).summary}));
});

test('preview and publish accept both source files, text fields and the authenticated actor',async()=>{
  const preview=await both(form('/preview'));
  expect(preview.status).toBe(200);
  expect(preview.body.data).toMatchObject({expectedRevision:0,previewHash:hash,summary:{brandUnits:12,vcUnits:0}});
  expect(preview.body.data.rows[0]).toMatchObject({asin:'B000000001',sku:'SKU-1',brandQuantity:12,vcQuantity:0});
  expect(inventory.preview).toHaveBeenCalledWith('worker',fields,{brandCentral:brand,vendorCentral:vendor});
  const published=await both(form('/publish').field('previewHash',hash).field('expectedRevision','0'));
  expect(published.status).toBe(200);
  expect(published.headers['cache-control']).toBe('private, no-store');
  expect(published.body).toMatchObject({success:true,data:{snapshot:{revision:1}}});
  expect(inventory.publish).toHaveBeenCalledWith('worker',{...fields,previewHash:hash,expectedRevision:'0'},{brandCentral:brand,vendorCentral:vendor});
});

test('missing, swapped or repeated reports, unknown fields and non-multipart bodies are rejected',async()=>{
  const cases=[
    form('/preview').attach('brandCentral',brand,'brand.csv'),
    form('/preview').attach('brandCentral',vendor,'vc.csv').attach('vendorCentral',brand,'brand.csv'),
    form('/preview').attach('unknown',brand,'brand.csv'),
    form('/preview').attach('vendorCentral',vendor,'one.csv').attach('vendorCentral',vendor,'two.csv'),
    both(form('/preview').field('actorId','other')),
    both(form('/preview').field('sellerId','other'))
  ];
  for (const call of cases){
    const reply=await call;
    expect(reply.status).toBe(400);
    expect(reply.body.success).toBe(false);
  }
  const wrongType=await request(app).post(root+'/publish').send(fields);
  expect(wrongType.status).toBe(415);
  expect(inventory.publish).not.toHaveBeenCalled();
});

test('the upload limit rejects a file before service parsing',async()=>{
  const excessive=Buffer.alloc(inventory.MAX_FILE_BYTES+1,65);
  const result=await form('/preview').attach('brandCentral',excessive,'large.csv').attach('vendorCentral',vendor,'vc.csv');
  expect(result.status).toBe(413);
  expect(inventory.preview).not.toHaveBeenCalled();
});

test('read and publish permissions and marketplace access are checked before dispatch or multipart parsing',async()=>{
  mockActor.permissions=[];
  expect((await request(app).get(root+'/latest').query({sellerId:'seller-one'})).status).toBe(403);
  mockActor.permissions=['inventoryreport_view'];
  expect((await request(app).post(root+'/publish').send(fields)).status).toBe(403);
  mockActor.permissions.push('inventoryreport_upload','marketplace_ajio');
  expect((await request(app).post(root+'/preview').send(fields)).status).toBe(403);
  expect(inventory.latest).not.toHaveBeenCalled();
  expect(inventory.publish).not.toHaveBeenCalled();
  expect(inventory.preview).not.toHaveBeenCalled();
});

test('history and latest use the authenticated identity and retain seller-scope failures',async()=>{
  inventory.latest.mockResolvedValue({snapshot:{revision:1},summary:{},rows:[{forecast:{status:'SALES_ACCESS_REQUIRED'}}]});
  const latest=await request(app).get(root+'/latest').query({sellerId:'seller-one',date:'2025-10-29',revision:'1'});
  expect(latest.status).toBe(200);
  expect(latest.body.data.rows[0].forecast.status).toBe('SALES_ACCESS_REQUIRED');
  expect(inventory.latest).toHaveBeenCalledWith('worker','seller-one','2025-10-29','1');
  inventory.history.mockRejectedValue(Object.assign(Error('Outside your seller scope'),{status:403}));
  expect((await request(app).get(root+'/history').query({sellerId:'other'})).status).toBe(403);
  expect(inventory.history).toHaveBeenCalledWith('worker','other');
  mockActor=null;
  expect((await request(app).get(root+'/sellers')).status).toBe(401);
  expect(inventory.listSellers).not.toHaveBeenCalled();
});

test('portfolio HTTP reads bind the actor, allow only supported query fields and require inventory access', async () => {
  const cutoff='2025-11-12';
  mockActor.permissions=['inventoryreport_view'];
  inventory.overview.mockResolvedValue({asOfDate:cutoff,canUpload:false,sellers:[{id:'one',brandUnits:0}]});
  inventory.searchItems.mockResolvedValue({asOfDate:cutoff,page:2,pageSize:25,total:26,items:[{sku:'SKU%_A'}]});
  const directory=await request(app).get(root+'/overview').query({date:cutoff});
  expect(directory.status).toBe(200);
  expect(directory.body.data.sellers).toEqual([{id:'one',brandUnits:0}]);
  expect(directory.headers['cache-control']).toBe('private, no-store');
  expect(inventory.overview).toHaveBeenCalledWith('worker',cutoff);
  const lookup=await request(app).get(root+'/items').query({date:cutoff,search:'SKU%_A',page:'2'});
  expect(lookup.status).toBe(200);
  expect(lookup.body.data).toMatchObject({page:2,total:26,items:[{sku:'SKU%_A'}]});
  expect(inventory.searchItems).toHaveBeenCalledWith('worker','SKU%_A',cutoff,'2');
  for (const path of ['/overview?actorId=other','/overview?date=2025-01-01&date=2025-01-02',
    '/items?search=SKU&sellerId=other','/items?search=A1&search=B2']) {
    expect((await request(app).get(root+path)).status).toBe(400);
  }
  expect(inventory.overview).toHaveBeenCalledTimes(1);
  expect(inventory.searchItems).toHaveBeenCalledTimes(1);
  mockActor.permissions=[];
  for (const path of ['/overview','/items?search=SKU']) {
    expect((await request(app).get(root+path)).status).toBe(403);
  }
  mockActor=null;
  expect((await request(app).get(root+'/overview')).status).toBe(401);
  expect((await request(app).get(root+'/items?search=SKU')).status).toBe(401);
});

test('an out-of-range report date or invalid lookup produces an HTTP 400 envelope', async () => {
  inventory.overview.mockRejectedValue(Object.assign(Error('Invalid report date'),{status:400}));
  inventory.searchItems.mockRejectedValue(Object.assign(Error('Enter at least two characters'),{status:400}));
  expect((await request(app).get(root+'/overview?date=2999-01-01')).status).toBe(400);
  for (const query of ['', '?search=a']) {
    const result=await request(app).get(root+'/items'+query);
    expect(result.status).toBe(400);
    expect(result.body.success).toBe(false);
  }
});
