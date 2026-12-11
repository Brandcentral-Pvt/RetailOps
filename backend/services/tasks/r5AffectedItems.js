'use strict';
const {invalid,conflict,error}=require('./corePersistence');
const {id}=require('./canonicalContracts');
const {CAUSES,DISPOSITIONS}=require('./r5BuyBoxPolicy');
const {featuredOfferWinSql}=require('../../utils/buyBoxUtils');
const {marketplaceSql}=require('../sellerSecurity');
const FILTERS=['sellerId','outcome','search','cause','disposition','proofStatus','stock','actionRequired'];
const OUTCOMES=['OPEN','VERIFIED','ESCALATED','EXCLUDED'];
const PROOFS=['PENDING','VERIFIED','UNAVAILABLE','NOT_VERIFIED','NOT_REQUIRED'];
const MAX_ITEMS=2500;
function filters(raw={}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!FILTERS.includes(k)))throw invalid('Unsupported affected ASIN filters.');
 const f=Object.fromEntries(FILTERS.map(k=>[k,raw[k]??'']));
 for(const [key,values] of [['outcome',OUTCOMES],['cause',[...CAUSES,'NOT_RECORDED']],['disposition',[...DISPOSITIONS,'NOT_RECORDED']],['proofStatus',PROOFS],['stock',['IN_STOCK','OUT_OF_STOCK','UNKNOWN']],['actionRequired',['YES','NO']]]){
  if(typeof f[key]!=='string'||(f[key]&&!values.includes(f[key])))throw invalid('Invalid '+key+' filter.');
 }
 if(typeof f.sellerId!=='string')throw invalid('Invalid seller filter.');
 if(f.sellerId)id(f.sellerId);
 if(typeof f.search!=='string'||f.search.length>120||/[\u0000-\u001f\u007f]/.test(f.search))throw invalid('Invalid ASIN search.');
 f.search=f.search.trim();
 return f;
}
function selection(raw){
 if(raw===undefined)return null;
 if(!Array.isArray(raw)||!raw.length||raw.length>MAX_ITEMS||new Set(raw).size!==raw.length)throw invalid('Select 1 to 2500 distinct affected item IDs.');
 return raw.map(id).sort();
}
function scopedFilter(raw,sellers){
 const f=filters(raw);
 if(f.sellerId&&!sellers.some(s=>s.Id===f.sellerId))throw invalid('Selected seller is outside this task portfolio.');
 return f;
}
const requiredItemColumns=['AvailabilityStatus','CurrentPrice','ChannelPrice','StockLevel','Availability','Remarks','RecoveryProofStatus'];
const requiredCatalogColumns=['AvailabilityStatus','CurrentPrice','StockLevel','Availability','Sku','Title','SoldBy','LastScrapedAt','BuyBoxWin'];
const optionalCatalogColumns=['UploadedPrice','ImageUrl','MainImageUrl','Images','Category','SubBSRCategory','SubCategory','PriceType','FeaturedOfferMerchantId','Marketplace','BuyBoxes'];

async function assertSchema(tx){
 // All identifiers are fixed above. Read schema metadata once for this operation, including optional fields that vary between installations.
 const required=[
  ...requiredItemColumns.map(name=>"COL_LENGTH('dbo.PemsR5BuyBoxItems','"+name+"') IS NOT NULL"),
  ...requiredCatalogColumns.map(name=>"COL_LENGTH('dbo.Asins','"+name+"') IS NOT NULL")
 ];
 const optional=optionalCatalogColumns.map(name=>"COL_LENGTH('dbo.Asins','"+name+"') AS ["+name+"]");
 optional.push("CASE WHEN OBJECT_ID('dbo.DailyInventorySnapshots','U') IS NOT NULL AND OBJECT_ID('dbo.DailyInventoryRows','U') IS NOT NULL THEN 1 ELSE 0 END AS dailyInventory");
 optional.push("OBJECT_ID('dbo.PemsR5BuyBoxInventory','U') AS taskInventory");
 const result=await tx.request().query('SELECT CASE WHEN '+required.join(' AND ')+' THEN 1 ELSE 0 END AS ready, '+optional.join(', ')+';');
 const schema=result.recordset[0];
 if(schema?.ready!==1)throw error('TASKS_R5_AFFECTED_SCHEMA_UNAVAILABLE','Buy Box catalog or item enhancement migration is unavailable.',503);
 return schema;
}
function uploadedPriceSql(schema,tableAlias){
 return schema?.UploadedPrice!=null?'TRY_CONVERT(decimal(18,2),'+tableAlias+'.UploadedPrice)':'CAST(NULL AS decimal(18,2))';
}
function catalogOfferWinSql(schema,alias,additionalMerchantIds,r5PinnedMerchants=false){
 return featuredOfferWinSql(alias,{hasMerchantId:schema.FeaturedOfferMerchantId!=null,hasBuyBoxes:schema.BuyBoxes!=null,additionalMerchantIds,r5PinnedMerchants});
}
function indiaCatalogSql(schema,catalog,seller){
 const india=marketplaceSql(seller)+"='amazon.in'";
 return schema.Marketplace==null?india:india+" AND (NULLIF(LTRIM(RTRIM("+catalog+".Marketplace)),'') IS NULL OR "+marketplaceSql(catalog)+"='amazon.in')";
}
function catalogJoin(schema){
 // The first join locates the original catalog identity only. The second exposes
 // metadata only while that same identity remains in the assigned Indian market.
 return "LEFT JOIN dbo.Sellers catalogOwner ON catalogOwner.Id=i.SellerId "+
   "LEFT JOIN dbo.Asins catalogKey ON catalogKey.Id=i.CatalogId AND catalogKey.SellerId=i.SellerId AND catalogKey.AsinCode=i.AsinCode "+
   "LEFT JOIN dbo.Asins catalog ON catalog.Id=catalogKey.Id AND "+indiaCatalogSql(schema,'catalog','catalogOwner');
}
// Ownership changes the current worklist without changing the durable pin or its proof.
function visibleWorkSql(schema,groupedRule=false){
 return "CASE WHEN (catalogOwner.Id IS NOT NULL AND COALESCE("+marketplaceSql('catalogOwner')+",'')<>'amazon.in') "+
   "OR (catalogKey.Id IS NOT NULL AND catalog.Id IS NULL) OR ("+catalogOfferWinSql(schema,'catalog',undefined,groupedRule)+")=1 THEN 0 ELSE 1 END";
}
function catalogText(schema,column){
 return schema?.[column]!=null?"NULLIF(CONVERT(nvarchar(max),catalog.["+column+"]),N'')":"CAST(NULL AS nvarchar(max))";
}
// Only call inside the same transaction after authorized(task, 'view').
// Catalog values are current stored metadata, NOT trusted recovery proof.
// Opening values are preserved separately; no historical backfill.
function dailyInventoryJoin(schema){
 if(!schema?.dailyInventory)return '';
 return `OUTER APPLY (
    SELECT TOP (1) d.Id,d.ReportDate,d.Revision FROM dbo.DailyInventorySnapshots d
    WHERE d.SellerId=i.SellerId AND i.Marketplace='amazon.in'
      AND d.ReportDate<=CONVERT(date,DATEADD(minute,330,SYSUTCDATETIME()))
    ORDER BY d.ReportDate DESC,d.Revision DESC
  ) daily
  LEFT JOIN dbo.DailyInventoryRows reported ON reported.SnapshotId=daily.Id
    AND reported.Asin=UPPER(LTRIM(RTRIM(i.AsinCode))) AND
      reported.Sku COLLATE Latin1_General_100_BIN2=LTRIM(RTRIM(catalog.Sku)) COLLATE Latin1_General_100_BIN2`;
}
const projection=(schema,includeHistory=false,groupedRule=false)=>[
 "SELECT i.Id id,i.SellerId sellerId,i.CatalogId catalogId,i.AsinCode asin,COALESCE(NULLIF(LTRIM(RTRIM(c.Brand)),''),catalog.Brand) brand,i.Marketplace marketplace,i.Outcome outcome,",
 "COALESCE(NULLIF(LTRIM(RTRIM(catalogOwner.Name)),''),NULLIF(LTRIM(RTRIM(b.SellerName)),'')) sellerName,",
 "i.BaselineObservationId baselineObservationId,i.VerifiedProofId verifiedProofId,i.IncidentId incidentId,",
 "catalog.Sku sku,catalog.Title productTitle,catalog.SoldBy recordedSoldBy,catalog.LastScrapedAt catalogUpdatedAt,",
 'COALESCE('+catalogText(schema,'ImageUrl')+','+catalogText(schema,'MainImageUrl')+') imageUrl,',
 catalogText(schema,'Images')+' images,'+catalogText(schema,'Category')+' category,',
 'COALESCE('+catalogText(schema,'SubBSRCategory')+','+catalogText(schema,'SubCategory')+') subCategory,',
 catalogText(schema,'PriceType')+' priceType,',
 "CAST(CASE WHEN catalog.Id IS NULL THEN 0 ELSE 1 END AS bit) catalogAvailable,",
 "COALESCE(catalog.AvailabilityStatus,i.AvailabilityStatus) availabilityStatus,COALESCE(TRY_CONVERT(decimal(18,2),catalog.CurrentPrice),i.CurrentPrice) currentPrice,",
 uploadedPriceSql(schema,'catalog')+" channelPrice,COALESCE(TRY_CONVERT(int,catalog.StockLevel),i.StockLevel) stockLevel,COALESCE(catalog.Availability,i.Availability) availability,",
 schema?.dailyInventory
  ? "reported.BrandQuantity dailyBrandQuantity,reported.VcQuantity dailyVcQuantity,CONVERT(char(10),daily.ReportDate,23) inventoryReportDate,daily.Revision inventoryRevision,reported.MatchStatus inventoryMatchStatus,"
  : "NULL dailyBrandQuantity,NULL dailyVcQuantity,NULL inventoryReportDate,NULL inventoryRevision,NULL inventoryMatchStatus,",
 schema?.taskInventory
  ? "legacyBc.Quantity brandCentralStock,legacyVc.Quantity vendorCentralStock,"
  : "NULL brandCentralStock,NULL vendorCentralStock,",
 "i.AvailabilityStatus openingAvailabilityStatus,i.CurrentPrice openingCurrentPrice,i.ChannelPrice openingChannelPrice,i.StockLevel openingStockLevel,i.Availability openingAvailability,",
 "i.CreatedAtUtc openingRecordedAt,COALESCE(a.Note,i.Remarks) remarks,",
 "CASE WHEN i.Outcome='VERIFIED' AND i.VerifiedProofId IS NOT NULL THEN 'VERIFIED' WHEN i.Outcome='EXCLUDED' THEN 'NOT_REQUIRED'",
 "WHEN i.Outcome='ESCALATED' AND e.Reason='VERIFICATION_UNAVAILABLE' THEN 'UNAVAILABLE'",
 "WHEN i.Outcome='ESCALATED' THEN 'NOT_VERIFIED' ELSE 'PENDING' END proofStatus,",
 "CASE WHEN NOT EXISTS(SELECT 1 FROM OPENJSON(i.MerchantIdsJson)) THEN 1 ELSE 0 END missingMerchantMapping,",
 "CASE WHEN i.Outcome IN('OPEN','ESCALATED') AND ISNULL(a.TaskRevision,0)<=ISNULL(rework.lastRevision,0) THEN 1 ELSE 0 END needsAction,",
 "a.Id actionId,a.SuspectedCause suspectedCause,a.EvidenceLevel evidenceLevel,a.Disposition disposition,a.Note note,a.CaseReference caseReference,a.CreatedAtUtc actionAt,",
 "j.State verificationState,j.AttemptCount attemptCount,j.LastDiagnostic diagnostic,j.DeadlineAtUtc verificationDeadline,",
 (schema.BuyBoxes!=null?'catalog.BuyBoxes':'CAST(NULL AS nvarchar(max))')+' buyBoxes',
 "FROM dbo.PemsR5BuyBoxItems i",
 "JOIN dbo.PemsTaskCatalogItems c ON c.Id=i.Id AND c.TaskInstanceId=i.TaskInstanceId AND c.SellerId=i.SellerId AND c.CatalogId=i.CatalogId AND c.AsinCode=i.AsinCode AND c.Marketplace=i.Marketplace",
 "JOIN dbo.PemsTaskBrands b ON b.TaskInstanceId=i.TaskInstanceId AND b.SellerId=i.SellerId AND b.MarketplaceSnapshot=i.Marketplace",
 catalogJoin(schema),
 dailyInventoryJoin(schema),
 schema?.taskInventory ? `OUTER APPLY (
   SELECT TOP (1) Quantity FROM dbo.PemsR5BuyBoxInventory WHERE TaskInstanceId=i.TaskInstanceId AND SellerId=i.SellerId
     AND AsinCode=i.AsinCode AND Source='BRAND_CENTRAL' ORDER BY UploadedAtUtc DESC,Id DESC
 ) legacyBc OUTER APPLY (
   SELECT TOP (1) Quantity FROM dbo.PemsR5BuyBoxInventory WHERE TaskInstanceId=i.TaskInstanceId AND SellerId=i.SellerId
     AND AsinCode=i.AsinCode AND Source='VENDOR_CENTRAL' ORDER BY UploadedAtUtc DESC,Id DESC
 ) legacyVc` : '', 
 "OUTER APPLY(SELECT MAX(TaskRevision) lastRevision FROM dbo.PemsR5WorkReviews WHERE TaskInstanceId=i.TaskInstanceId AND Decision='RETURN_REWORK') rework",
 "OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR5BuyBoxActions WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id ORDER BY TaskRevision DESC,Id DESC) a",
 "OUTER APPLY(SELECT TOP(1) * FROM dbo.PemsR5VerificationJobs WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id ORDER BY TaskRevision DESC,UpdatedAtUtc DESC,Id DESC) j",
 "OUTER APPLY(SELECT TOP(1) Reason FROM dbo.PemsR5Escalations WHERE TaskInstanceId=i.TaskInstanceId AND ItemId=i.Id AND SubmissionId=j.SubmissionId ORDER BY CreatedAtUtc DESC,Id DESC) e",
 "WHERE i.TaskInstanceId=@task"+(includeHistory?'':" AND "+visibleWorkSql(schema,groupedRule)+"=1")
].join(' ');
const where=[
 "(@sellerId='' OR sellerId=@sellerId)",
 "(@outcome='' OR outcome=@outcome)",
 "(@cause='' OR COALESCE(suspectedCause,'NOT_RECORDED')=@cause)",
 "(@disposition='' OR COALESCE(disposition,'NOT_RECORDED')=@disposition)",
 "(@proofStatus='' OR proofStatus=@proofStatus)",
 "(@stock='' OR (@stock='IN_STOCK' AND stockLevel>0) OR (@stock='OUT_OF_STOCK' AND stockLevel=0) OR (@stock='UNKNOWN' AND (stockLevel IS NULL OR stockLevel<0)))",
 "(@search='' OR CHARINDEX(@search,asin)>0 OR CHARINDEX(@search,COALESCE(sku,''))>0 OR CHARINDEX(@search,COALESCE(brand,''))>0 OR CHARINDEX(@search,COALESCE(sellerName,''))>0 OR CHARINDEX(@search,COALESCE(productTitle,''))>0)",
 "(@actionRequired='' OR (@actionRequired='YES' AND needsAction=1) OR (@actionRequired='NO' AND needsAction=0))",
 "(@selected=0 OR id IN(SELECT value COLLATE DATABASE_DEFAULT FROM OPENJSON(@ids)))"
].join(' AND ');
const order=" ORDER BY sellerName,sellerId,asin,id";
function request(tx,sql,taskId,f,ids=null){
 let q=tx.request().input('task',sql.VarChar(50),taskId);
 for(const key of FILTERS)q=q.input(key,sql.NVarChar(key==='search'?120:50),f[key]);
 return q.input('selected',sql.Bit,ids!==null).input('ids',sql.NVarChar(sql.MAX),JSON.stringify(ids||[]));
}
function shape(row){
 return {...row,
 // Compatibility aliases for clients of the initial enhancement endpoint.
 title:row.productTitle,uploadedPrice:row.channelPrice,asinCurrentPrice:row.currentPrice,
 AvailabilityStatus:row.availabilityStatus,CurrentPrice:row.currentPrice,ChannelPrice:row.channelPrice,
 StockLevel:row.stockLevel,Availability:row.availability,Remarks:row.remarks,
 recoveryProofStatus:row.proofStatus,RecoveryProofStatus:row.proofStatus};
}
async function read(tx,sql,taskId,f,{page=null,ids=null,schema,groupedRule=false}={}){
 const history=['VERIFIED','EXCLUDED'].includes(f.outcome)||['VERIFIED','NOT_REQUIRED'].includes(f.proofStatus);
 const base=';WITH items AS ('+projection(schema,history,groupedRule)+') ';
 const q=()=>request(tx,sql,taskId,f,ids);
 if(page){
  const total=Number((await q().query(base+'SELECT COUNT_BIG(*) n FROM items WHERE '+where+';')).recordset[0].n);
  const items=(await q().input('skip',sql.Int,page.skip).input('take',sql.Int,page.limit).query(base+'SELECT * FROM items WHERE '+where+order+' OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;')).recordset.map(shape);
  return {items,total};
 }
 const rows=(await q().query(base+'SELECT TOP(2501) * FROM items WHERE '+where+order+';')).recordset;
 if(rows.length>MAX_ITEMS)throw conflict('Affected ASIN export exceeds the task limit. Narrow the filters.');
 if(ids&&(rows.length!==ids.length||rows.some(row=>!ids.includes(row.id))))throw invalid('Some selected ASINs no longer match this task and filters. Refresh and select again.');
 return {items:rows.map(shape),total:rows.length};
}
async function summary(tx,sql,taskId,schema,groupedRule=false){
 const r=(await tx.request().input('task',sql.VarChar(50),taskId).query(`
   ;WITH items AS (${projection(schema,false,groupedRule)}), currentCounts AS (
     SELECT COUNT_BIG(*) total,
       COUNT_BIG(CASE WHEN outcome='OPEN' THEN 1 END) openItems,
       COUNT_BIG(CASE WHEN needsAction=1 THEN 1 END) needsAction,
       COUNT_BIG(CASE WHEN missingMerchantMapping=1 AND outcome IN('OPEN','ESCALATED') THEN 1 END) missingMerchantMappings,
       COUNT_BIG(CASE WHEN outcome='VERIFIED' THEN 1 END) verified,
       COUNT_BIG(CASE WHEN outcome='ESCALATED' THEN 1 END) escalated,
       COUNT_BIG(CASE WHEN outcome='EXCLUDED' THEN 1 END) excluded,
       COUNT_BIG(CASE WHEN proofStatus='PENDING' THEN 1 END) pendingRecovery,
       COUNT_BIG(CASE WHEN proofStatus='VERIFIED' THEN 1 END) verifiedRecovery,
       COUNT_BIG(CASE WHEN proofStatus='UNAVAILABLE' THEN 1 END) unavailableRecovery
     FROM items
   ), history AS (
     SELECT COUNT_BIG(*) pinnedTotal,
       COUNT_BIG(CASE WHEN Outcome='VERIFIED' AND VerifiedProofId IS NOT NULL THEN 1 END) historicalVerifiedRecovery
     FROM dbo.PemsR5BuyBoxItems WHERE TaskInstanceId=@task
   ) SELECT currentCounts.*,history.* FROM currentCounts CROSS JOIN history;`)).recordset[0];
 return Object.fromEntries(Object.entries(r).map(([k,v])=>[k,Number(v)]));
}
async function sellerNames(tx,sql,taskId){
 return (await tx.request().input('task',sql.VarChar(50),taskId).query("SELECT b.SellerId id,b.MarketplaceSnapshot marketplace,COALESCE(NULLIF(LTRIM(RTRIM(s.Name)),''),NULLIF(LTRIM(RTRIM(b.SellerName)),'')) name FROM dbo.PemsTaskBrands b LEFT JOIN dbo.Sellers s ON s.Id=b.SellerId WHERE b.TaskInstanceId=@task ORDER BY name,b.SellerId;")).recordset;
}
const columns=[
 ['ASIN','asin'],['SKU','sku'],['Seller','sellerName'],['Brand','brand'],['Product title','productTitle'],['Marketplace','marketplace'],
 ['Recorded sold by','recordedSoldBy'],['Current catalog price (INR)','currentPrice'],['Channel price (INR, if available)','channelPrice'],
 ['Brand Central reported units','dailyBrandQuantity'],['VC available units','dailyVcQuantity'],['Inventory report date','inventoryReportDate'],
 ['Inventory revision','inventoryRevision'],['Inventory comparison','inventoryMatchStatus'],
 ['Recorded stock quantity','stockLevel'],['Availability status','availabilityStatus'],['Availability','availability'],
 ['Catalog last refreshed (stored timestamp, not proof)','catalogUpdatedAt'],['Catalog row available','catalogAvailable'],
 ['Opening price (INR)','openingCurrentPrice'],['Opening channel price (INR)','openingChannelPrice'],['Opening stock quantity','openingStockLevel'],['Opening availability status','openingAvailabilityStatus'],['Opening availability','openingAvailability'],['Opening recorded at','openingRecordedAt'],
 ['Business outcome','outcome'],['Recovery proof status','proofStatus'],['Suspected cause','suspectedCause'],['Action','disposition'],['Evidence confidence','evidenceLevel'],['Remarks','remarks'],['Support case','caseReference'],['Action recorded at','actionAt'],['Verification state','verificationState'],['Attempts','attemptCount'],['Verification diagnostic','diagnostic'],['Verification deadline','verificationDeadline'],['Assigned to','assigneeName'],['Reviewer','reviewerName'],
 ['Category','category'],['Subcategory','subCategory'],['Price type','priceType'],['Image URL','imageUrl']
];
const value=v=>v instanceof Date?v.toISOString():v??'';
function csvCell(v){
 let s=String(value(v));
 if(/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
function exportFile(items,format,taskId){
 if(!['csv','xlsx','json'].includes(format))throw invalid('Choose CSV, XLSX or JSON.');
 const fileName='buy-box-affected-'+taskId+'.'+format;
 if(format==='json')return {success:true,data:items,format,fileName,count:items.length};
 const matrix=[columns.map(c=>c[0]),...items.map(item=>columns.map(c=>value(item[c[1]])))];
 if(format==='csv')return {success:true,data:matrix.map(row=>row.map(csvCell).join(',')).join('\r\n'),format,fileName,count:items.length};
 // SheetJS writes strings as string cells, not formulas.
 const XLSX=require('xlsx'),book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet(matrix);
 sheet['!autofilter']={ref:sheet['!ref']};
 sheet['!cols']=columns.map(([label])=>({wch:Math.max(14,Math.min(48,label.length+4))}));
 XLSX.utils.book_append_sheet(book,sheet,'Affected ASINs');
 require('./r5BulkWorkbook').addSheets(book,items,taskId);
 return {success:true,data:XLSX.write(book,{type:'base64',bookType:'xlsx'}),format,encoding:'base64',fileName,count:items.length};
}
module.exports={FILTERS,OUTCOMES,PROOFS,MAX_ITEMS,filters,selection,scopedFilter,assertSchema,uploadedPriceSql,catalogOfferWinSql,indiaCatalogSql,catalogJoin,visibleWorkSql,read,summary,sellerNames,exportFile};
