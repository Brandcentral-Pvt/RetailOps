'use strict';

const { createHash, createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { sql, getPool } = require('../../database/db');
const { resolveAccessProfile } = require('../accessProfileService');
const { resolveSellerScope } = require('../../utils/sellerScope');
const sellerSecurity = require('../sellerSecurity');
const config = require('../../config/env');
const { parseInventoryPair } = require('./dailyInventoryParser');
const { withDemandForecast } = require('./dailyInventoryForecast');
const { bindPortfolioScope, sellerScopeSql, latestSnapshotSql, portfolioMarketAllowed } = require('./dailyInventoryPortfolioScope');
const { queryPortfolioItems } = require('./dailyInventoryPortfolioItems');

const VIEW = 'inventoryreport_view';
const UPLOAD = 'inventoryreport_upload';
const SALES_VIEW = 'gms_tracker_view';
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const indiaDate = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'});

const problem = (status, message) => Object.assign(new Error(message), {status});
const permits = (profile, key) => profile.permissions.includes('*') || profile.permissions.includes(key);
const digest = buffer => createHash('sha256').update(buffer).digest('hex');

function dateString(raw, fallback) {
  const date = raw === undefined ? fallback : raw;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '0001-01-01')
    throw problem(400, 'Choose a valid report date in YYYY-MM-DD format.');
  const time = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(time.getTime()) || time.toISOString().slice(0,10) !== date)
    throw problem(400, 'Choose a valid calendar date.');
  return date;
}

function sellerKey(raw) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(raw) || /^all$/i.test(raw))
    throw problem(400, 'Select one seller.');
  return raw;
}

function revisionNumber(raw, minimum) {
  if ((typeof raw !== 'string' && typeof raw !== 'number') || !/^(0|[1-9]\d{0,9})$/.test(String(raw)))
    throw problem(400, 'Invalid inventory revision.');
  const revision = Number(raw);
  if (revision < minimum || revision >= 2147483647) throw problem(400, 'Invalid inventory revision.');
  return revision;
}

async function inTransaction(pool, work) {
  for (let attempt=0; ; attempt++) {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await work(tx);
      await tx.commit();
      return result;
    } catch (err) {
      await tx.rollback().catch(() => {});
      const deadlock = [err.number,err.originalError?.info?.number].includes(1205);
      if (!deadlock || attempt>=2) throw err;
    }
  }
}

// Re-read the effective permissions and current seller assignments on the same connection as the protected operation.
async function access(db, actorId, permission) {
  const user = (await db.request().input('actorId',sql.VarChar(50),actorId).query(`
    SELECT u.Id,u.RoleId,u.ExtraPermissions,u.ExcludedPermissions,u.ForcePasswordReset,
           u.IsFirstLogin,u.SetupCompletedAt,u.PasswordExpiresAt,r.Name RoleName,r.DisplayName RoleDisplayName
    FROM dbo.Users u JOIN dbo.Roles r ON r.Id=u.RoleId
    WHERE u.Id=@actorId AND u.IsActive=1 AND r.IsActive=1;`)).recordset[0];
  if (!user || user.ForcePasswordReset || (user.IsFirstLogin && !user.SetupCompletedAt) ||
      (user.PasswordExpiresAt && new Date(user.PasswordExpiresAt) <= new Date()))
    throw problem(403,'Your current account cannot access daily inventory.');
  const profile = await resolveAccessProfile(user,db);
  if (!permits(profile,VIEW) || !permits(profile,permission)) throw problem(403,'Inventory permission is required.');
  return profile;
}

async function authorizedSeller(db, profile, requested) {
  const id = sellerKey(requested);
  sellerSecurity.assertMarket(profile,'amazon.in');
  if (resolveSellerScope(profile,id).denied) throw problem(403,'This seller is outside your inventory scope.');
  const row = (await db.request().input('seller',sql.VarChar(50),id).query(
    `SELECT s.Id id,s.Name name FROM dbo.Sellers s WHERE s.Id=@seller AND s.IsActive=1 AND ${sellerSecurity.marketplaceSql('s')}='amazon.in';`)).recordset[0];
  if (!row) throw problem(404,'Active seller unavailable.');
  return row;
}

async function readSellerDirectory(actorId, readSellers) {
  const pool = await getPool();
  return inTransaction(pool,async tx => {
    const profile = await access(tx,actorId,VIEW);
    if (!portfolioMarketAllowed(profile)) return {sellers:[],canUpload:false};
    const sellers = await readSellers(bindPortfolioScope(tx,sql,profile));
    return {sellers,canUpload:permits(profile,UPLOAD)};
  });
}

async function listSellers(actorId) {
  return readSellerDirectory(actorId, async request => (await request.query(`
    SELECT s.Id id,s.Name name FROM dbo.Sellers s
    WHERE ${sellerScopeSql} ORDER BY s.Name,s.Id;`)).recordset);
}

const portfolioMetrics = ['brandUnits','vcUnits','brandZeroItems','vcZeroItems','differentPairs','conflictingSkus'];
const overviewColumns = portfolioMetrics.map(field =>
  `JSON_VALUE(published.SummaryJson,'$.${field}') AS [${field}]`).join(', ');

async function overview(actorId, rawDate=indiaDate.format(new Date())) {
  const asOfDate = sourceDay(rawDate);
  const directory = await readSellerDirectory(actorId, async request => {
    const { recordset } = await request.input('day',sql.VarChar(10),asOfDate).query(`
      SELECT s.Id id,s.Name name,CONVERT(char(10),published.ReportDate,23) reportDate,
        published.Revision revision,${overviewColumns}
      FROM dbo.Sellers s ${latestSnapshotSql}
      WHERE ${sellerScopeSql} ORDER BY s.Name,s.Id;`);
    for (const seller of recordset) {
      for (const field of portfolioMetrics) {
        const raw = seller[field];
        const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
        seller[field] = Number.isSafeInteger(value) ? value : null;
      }
    }
    return recordset;
  });
  return {asOfDate,...directory};
}

async function searchItems(actorId, search, rawDate=indiaDate.format(new Date()), page) {
  const asOfDate = sourceDay(rawDate);
  const pool = await getPool();
  return inTransaction(pool, async tx => {
    const profile = await access(tx,actorId,VIEW);
    return queryPortfolioItems(tx,sql,{asOfDate,search,page,profile});
  });
}

const headerColumns = `Id AS id,SellerId AS sellerId,CONVERT(char(10),ReportDate,23) AS reportDate,
  Revision AS revision,PublishedAtUtc AS publishedAt,PublishedBy AS publishedBy,SummaryJson AS summaryJson`;

function unpackHeader(record) {
  if (!record) return null;
  const {summaryJson,...snapshot} = record;
  return {...snapshot,summary:JSON.parse(summaryJson)};
}

// Trusted internal reader: callers must authorize the exact seller first. Rows come from one immutable published revision.
async function loadPublishedInventory(db,sql,sellerId,asOfDate,revision) {
  const day = dateString(asOfDate,indiaDate.format(new Date()));
  const request = db.request().input('seller',sql.VarChar(50),sellerKey(sellerId)).input('day',sql.VarChar(10),day);
  let datePredicate = 'ReportDate<=CONVERT(date,@day,23)';
  if (revision !== undefined) {
    request.input('revision',sql.Int,revisionNumber(revision,1));
    datePredicate = 'ReportDate=CONVERT(date,@day,23) AND Revision=@revision';
  }
  const record = (await request.query(`SELECT TOP(1) ${headerColumns} FROM dbo.DailyInventorySnapshots
    WHERE SellerId=@seller AND ${datePredicate} ORDER BY ReportDate DESC,Revision DESC;`)).recordset[0];
  const snapshot = unpackHeader(record);
  if (!snapshot) return {snapshot:null,rows:[],summary:null};
  const values = (await db.request().input('id',sql.VarChar(36),snapshot.id).query(
    'SELECT RowJson FROM dbo.DailyInventoryRows WHERE SnapshotId=@id ORDER BY RowNumber;')).recordset;
  return {snapshot,rows:values.map(row => JSON.parse(row.RowJson)),summary:snapshot.summary};
}

async function latest(actorId, sellerId, asOfDate, revision) {
  if (revision !== undefined && asOfDate === undefined) throw problem(400,'Select the report date for this revision.');
  const pool = await getPool();
  return inTransaction(pool,async tx => {
    const profile = await access(tx,actorId,VIEW);
    const seller = await authorizedSeller(tx,profile,sellerId);
    const result = await loadPublishedInventory(tx,sql,seller.id,asOfDate,revision);
    if (result.snapshot) {
      result.rows = permits(profile,SALES_VIEW)
        ? await withDemandForecast(tx,sql,seller.id,result.snapshot.reportDate,result.rows)
        : result.rows.map(row => ({...row,forecast:{status:'SALES_ACCESS_REQUIRED'}}));
    }
    return result;
  });
}

async function history(actorId,sellerId) {
  const pool = await getPool();
  return inTransaction(pool,async tx => {
    const profile = await access(tx,actorId,VIEW);
    const seller = await authorizedSeller(tx,profile,sellerId);
    const records = (await tx.request().input('seller',sql.VarChar(50),seller.id).query(
      `SELECT ${headerColumns} FROM dbo.DailyInventorySnapshots WHERE SellerId=@seller ORDER BY ReportDate DESC,Revision DESC;`)).recordset;
    return {history:records.map(unpackHeader)};
  });
}

function hashPreview(actorId,sellerId,reportDate,expectedRevision,hashes) {
  // Bind the server-issued preview to this actor, seller, day, exact bytes, parser contract and base revision across all workers.
  return createHmac('sha256',config.jwt.secret).update(JSON.stringify([
    'RetailOps:daily-inventory:preview:v1',actorId,sellerId,reportDate,expectedRevision,hashes.brand,hashes.vc
  ])).digest('hex');
}

function readPair(files) {
  for (const source of ['brandCentral','vendorCentral']) {
    const buffer=files?.[source];
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw problem(400,'Both inventory reports are required.');
    if (buffer.length>MAX_FILE_BYTES) throw problem(413,'Each inventory report must be 10 MB or smaller.');
  }
  const data=parseInventoryPair(files);
  const hashes={brand:digest(files.brandCentral),vc:digest(files.vendorCentral)};
  return {data,hashes};
}

function sourceDay(raw) {
  const day=dateString(raw);
  if (day>indiaDate.format(new Date())) throw problem(400,'A report date cannot be in the future.');
  return day;
}

async function currentForDay(db,sellerId,day) {
  return (await db.request().input('seller',sql.VarChar(50),sellerId).input('day',sql.VarChar(10),day)
    .query(`SELECT TOP(1) ${headerColumns}
        FROM dbo.DailyInventorySnapshots WHERE SellerId=@seller AND ReportDate=CONVERT(date,@day,23)
        ORDER BY Revision DESC;`)).recordset[0];
}

async function preview(actorId,input,files) {
  const day=sourceDay(input.reportDate), pool=await getPool();
  const context=await inTransaction(pool,async tx=>{
    const profile=await access(tx,actorId,UPLOAD), seller=await authorizedSeller(tx,profile,input.sellerId);
    const current=await currentForDay(tx,seller.id,day);
    return {sellerId:seller.id,expectedRevision:current?.revision||0};
  });
  const {data,hashes}=readPair(files);
  const previewHash=hashPreview(actorId,context.sellerId,day,context.expectedRevision,hashes);
  return {...data,previewHash,expectedRevision:context.expectedRevision};
}

async function insertRows(tx,id,rows) {
  // Short parameterized batches avoid SQL parameter-count limits and large single request bodies.
  for(let start=0;start<rows.length;start+=500) {
    await tx.request().input('id',sql.VarChar(36),id).input('start',sql.Int,start)
      .input('rows',sql.NVarChar(sql.MAX),JSON.stringify(rows.slice(start,start+500))).query(`
        INSERT dbo.DailyInventoryRows(SnapshotId,RowNumber,Asin,Sku,BrandQuantity,VcQuantity,MatchStatus,RowJson)
        SELECT @id,@start+1+CONVERT(int,j.[key]),r.asin,r.sku,r.brandQuantity,r.vcQuantity,r.matchStatus,j.value
        FROM OPENJSON(@rows) j CROSS APPLY OPENJSON(j.value) WITH (
          asin nvarchar(100) '$.asin',sku nvarchar(255) '$.sku',brandQuantity decimal(18,0) '$.brandQuantity',
          vcQuantity decimal(18,0) '$.vcQuantity',matchStatus varchar(24) '$.matchStatus') r;`);
  }
}

async function publish(actorId,input,files) {
  const day=sourceDay(input.reportDate), expected=revisionNumber(input.expectedRevision,0);
  if(typeof input.previewHash!=='string'||!/^[a-f0-9]{64}$/.test(input.previewHash)) throw problem(400,'Preview the reports before publishing.');
  const pool=await getPool();
  // Validate seller access before parsing. Recheck after parsing under the same transaction that commits the new revision.
  const preliminary=await access(pool,actorId,UPLOAD);
  const seller=await authorizedSeller(pool,preliminary,input.sellerId);
  const {data,hashes}=readPair(files);
  const previewHash=hashPreview(actorId,seller.id,day,expected,hashes);
  if (!timingSafeEqual(Buffer.from(previewHash,'hex'),Buffer.from(input.previewHash,'hex')))
    throw problem(409,'The report files or preview details changed. Preview the reports again.');
  return inTransaction(pool,async tx=>{
    const profile=await access(tx,actorId,UPLOAD);
    await authorizedSeller(tx,profile,seller.id);
    const lock=await tx.request().input('resource',sql.NVarChar(255),'DailyInventory:'+seller.id+':'+day).query(`
      DECLARE @result int;
      EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
      SELECT @result AS result;`);
    if (!Number.isInteger(lock.recordset[0]?.result) || lock.recordset[0].result<0) throw problem(409,'Another publication is in progress. Retry with the same preview.');
    // Replays from this actor or another concurrent uploader of identical files can still return
    // the original revision even if a subsequent correction is already current.
    const prior=(await tx.request().input('seller',sql.VarChar(50),seller.id).input('day',sql.VarChar(10),day)
      .input('base',sql.Int,expected).input('brand',sql.Char(64),hashes.brand).input('vc',sql.Char(64),hashes.vc)
      .query(`SELECT TOP(1) ${headerColumns} FROM dbo.DailyInventorySnapshots
        WHERE SellerId=@seller AND ReportDate=CONVERT(date,@day,23) AND Revision IN(@base,@base+1)
          AND BrandHash=@brand AND VcHash=@vc ORDER BY Revision;`)).recordset[0];
    if(prior) return {snapshot:unpackHeader(prior),summary:data.summary,replayed:true};
    const current=await currentForDay(tx,seller.id,day);
    if ((current?.revision||0)!==expected) throw problem(409,'Another revision was published. Preview the current reports again.');
    const id=randomUUID();
    await tx.request().input('id',sql.VarChar(36),id).input('seller',sql.VarChar(50),seller.id)
      .input('day',sql.VarChar(10),day).input('revision',sql.Int,expected+1).input('actor',sql.VarChar(50),actorId)
      .input('brand',sql.Char(64),hashes.brand).input('vc',sql.Char(64),hashes.vc).input('token',sql.Char(64),previewHash)
      .input('summary',sql.NVarChar(sql.MAX),JSON.stringify(data.summary)).query(`
        INSERT dbo.DailyInventorySnapshots(Id,SellerId,ReportDate,Revision,PublishedBy,BrandHash,VcHash,PreviewHash,SummaryJson)
        VALUES(@id,@seller,CONVERT(date,@day,23),@revision,@actor,@brand,@vc,@token,@summary);`);
    await insertRows(tx,id,data.rows);
    const record=(await tx.request().input('id',sql.VarChar(36),id).query(
      `SELECT ${headerColumns} FROM dbo.DailyInventorySnapshots WHERE Id=@id;`)).recordset[0];
    return {snapshot:unpackHeader(record),summary:data.summary,replayed:false};
  });
}

module.exports={MAX_FILE_BYTES,listSellers,overview,searchItems,latest,history,preview,publish,loadPublishedInventory};
