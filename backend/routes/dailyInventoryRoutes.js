'use strict';

const express = require('express');
const multer = require('multer');
const { authenticate, requirePermission } = require('../middleware/auth');
const inventory = require('../services/inventory/dailyInventoryService');
const { assertMarket } = require('../services/sellerSecurity');
const { resolveSellerScope } = require('../utils/sellerScope');

const router = express.Router();
const requireView = requirePermission('inventoryreport_view');
const requireUpload = requirePermission('inventoryreport_upload');
const receiveFiles = multer({
  storage:multer.memoryStorage(),
  limits:{fileSize:inventory.MAX_FILE_BYTES,files:2,fields:4,parts:7,fieldSize:1024,fieldNameSize:50}
}).fields([{name:'brandCentral',maxCount:1},{name:'vendorCentral',maxCount:1}]);

function fail(res, err) {
  const status = [400,401,403,404,409,413,415,428,503].includes(err.status) ? err.status : 500;
  if (status === 500) console.error('[daily-inventory] request failed',err.code || err.name);
  return res.status(status).json({success:false,error:status === 500 ? 'Daily inventory is currently unavailable.' : err.message});
}

function acceptMultipart(req,res,next) {
  try {
    assertMarket(req.user,'amazon.in');
    if (resolveSellerScope(req.user).empty) return res.status(403).json({success:false,error:'No assigned seller is available.'});
  } catch (err) { return fail(res,err); }
  if (!req.is('multipart/form-data')) return res.status(415).json({success:false,error:'Upload both inventory reports as multipart form data.'});
  receiveFiles(req,res,err => {
    if (!err) return next();
    const tooLarge = err.code === 'LIMIT_FILE_SIZE';
    return res.status(tooLarge ? 413 : 400).json({success:false,error:tooLarge ?
      'Each inventory report must be 10 MiB or smaller.' : 'Invalid multipart upload. Select one report from each source.'});
  });
}

function allowedFields(input, fields) {
  for (const [key,value] of Object.entries(input || {})) {
    if (!fields.includes(key) || typeof value !== 'string')
      throw Object.assign(new Error('Unexpected or repeated request field.'),{status:400});
  }
}

function run(action) {
  return async (req,res) => {
    try {
      const actorId = req.user.Id || req.user.id;
      const data = await action(actorId,req);
      return res.json({success:true,data});
    } catch (err) { return fail(res,err); }
  };
}

router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},authenticate,requireView);

router.get('/sellers',run((actor,req)=>{
  allowedFields(req.query,[]);
  return inventory.listSellers(actor);
}));

router.get('/overview',run((actor,req)=>{
  allowedFields(req.query,['date']);
  return inventory.overview(actor,req.query.date);
}));

router.get('/items',run((actor,req)=>{
  allowedFields(req.query,['search','date','page']);
  return inventory.searchItems(actor,req.query.search,req.query.date,req.query.page);
}));

router.get('/latest',run((actor,req)=>{
  allowedFields(req.query,['sellerId','date','revision']);
  return inventory.latest(actor,req.query.sellerId,req.query.date,req.query.revision);
}));

router.get('/history',run((actor,req)=>{
  allowedFields(req.query,['sellerId']);
  return inventory.history(actor,req.query.sellerId);
}));

function upload(action, fields) {
  return run((actor,req)=>{
    allowedFields(req.query,[]);
    allowedFields(req.body,fields);
    const files={brandCentral:req.files?.brandCentral?.[0]?.buffer,vendorCentral:req.files?.vendorCentral?.[0]?.buffer};
    return action(actor,req.body,files);
  });
}

router.post('/preview',requireUpload,acceptMultipart,upload(inventory.preview,['sellerId','reportDate']));
router.post('/publish',requireUpload,acceptMultipart,upload(inventory.publish,['sellerId','reportDate','expectedRevision','previewHash']));

module.exports=router;
