'use strict';

const {invalid,conflict}=require('./corePersistence');
const MAX_PINS=200,MAX_SAMPLE=100;
function validatePins(catalog,existing=0){
 if(catalog.length+existing>MAX_PINS)throw invalid('More than 200 eligible open OOS incidents. Split the monitoring assignment.');
 if(new Set(catalog.map(c=>c.incidentId)).size!==catalog.length||
    new Set(catalog.map(c=>c.catalogId)).size!==catalog.length)
   throw conflict('Ambiguous catalog mapping for an open OOS incident. Reconcile catalog first.');
}
function summarize(rows,sample,at,fieldsComplete){
 // mssql recordsets have non-enumerable columns metadata. Never pass raw
 // recordsets into the strict canonical JSON audit or immutable snapshot.
 const sellers=Array.from(rows,r=>({
   sellerId:r.sellerId,sellerName:r.sellerName||r.sellerId,eligible:Number(r.eligible||0),reportedOos:Number(r.reportedOos||0),
   unresolved:Number(r.unresolved||0),unlinkedOos:Number(r.unlinkedOos||0),
   openIncidents:Number(r.openIncidents||0),assignedHere:Number(r.assignedHere||0),
   assignedElsewhere:Number(r.assignedElsewhere||0),unassignedIncidents:Number(r.unassignedIncidents||0)
 }));
 const observations=Array.from(sample,r=>({catalogId:r.catalogId,sellerId:r.sellerId,asin:r.asin,
   quantity:r.quantity==null?null:Number(r.quantity),availability:r.availability??null,
   availabilityStatus:r.availabilityStatus??null,observedAtUtc:r.observedAtUtc??null,
   stockState:r.stockState,hasOpenIncident:Boolean(r.hasOpenIncident)}));
 const counts=['eligible','reportedOos','unresolved','unlinkedOos','openIncidents','assignedHere','assignedElsewhere','unassignedIncidents'];
 const totals=Object.fromEntries(counts.map(k=>[k,sellers.reduce((n,r)=>n+r[k],0)]));
 const requiresNote=!fieldsComplete||!sellers.length||sellers.some(r=>!r.eligible||r.unresolved>0||r.unlinkedOos>0||r.unassignedIncidents>0);
 const state=requiresNote?'FOLLOW_UP_REQUIRED':totals.openIncidents||totals.reportedOos?'INCIDENTS_REPORTED':'NO_REPORTED_ISSUES';
 return {schemaVersion:1,capturedAtUtc:at,source:'RETAILOPS_STORED_CATALOG',sourceFieldsComplete:fieldsComplete,
   state,requiresNote,totals,sellers,sample:observations,sampleLimit:MAX_SAMPLE,
   liveProviderCertified:false};
}

// A routine task does not manufacture a legacy incident from a stored stock
// signal. Existing open incident identities remain authoritative; all
// unmapped signals, stale/conflicting/missing observations stay unresolved.
async function capture(tx,sql,taskId,sellerIds,config){
 const schema=(await tx.request().query(`SELECT
  COL_LENGTH('dbo.Asins','StockLevel') stock,
  COL_LENGTH('dbo.Asins','Availability') availability,
  COL_LENGTH('dbo.Asins','AvailabilityStatus') availabilityStatus,
  COL_LENGTH('dbo.Asins','LastScrapedAt') observed,
  COL_LENGTH('dbo.Asins','Marketplace') marketplace;`)).recordset[0];
 const complete=schema.stock!=null&&schema.availability!=null&&schema.availabilityStatus!=null&&schema.observed!=null;
 const quantity=schema.stock!=null?'TRY_CONVERT(int,a.StockLevel)':'CAST(NULL AS int)';
 const availability=schema.availability!=null?"LOWER(LTRIM(RTRIM(CONVERT(nvarchar(200),a.Availability))))":"CAST(NULL AS nvarchar(200))";
 const status=schema.availabilityStatus!=null?"LOWER(LTRIM(RTRIM(CONVERT(nvarchar(200),a.AvailabilityStatus))))":"CAST(NULL AS nvarchar(200))";
 const observed=schema.observed!=null?'TRY_CONVERT(datetime2(3),a.LastScrapedAt)':'CAST(NULL AS datetime2(3))';
 const market=schema.marketplace!=null?"AND (NULLIF(LTRIM(RTRIM(a.Marketplace)),'') IS NULL OR LOWER(LTRIM(RTRIM(a.Marketplace)))=@market)":"";
 const at=new Date().toISOString();
 const result=await tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds))
   .input('task',sql.VarChar(50),taskId).input('market',sql.VarChar(50),config.marketplace)
   .input('at',sql.DateTime2(3),new Date(at)).input('age',sql.Int,config.maxAgeMinutesBySource.RETAILOPS).query(`
   SELECT CONVERT(varchar(50),j.value) COLLATE DATABASE_DEFAULT sellerId INTO #R6Scope FROM OPENJSON(@ids) j;
   SELECT old.Id incidentId,old.SellerId sellerId,old.AsinCode asin,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.PemsR6OosItems i WHERE i.LegacyIncidentId=old.Id AND i.TaskInstanceId=@task) THEN 'HERE'
       WHEN EXISTS(SELECT 1 FROM dbo.PemsR6OosItems i JOIN dbo.PemsTaskInstances t ON t.Id=i.TaskInstanceId
         WHERE i.LegacyIncidentId=old.Id AND t.Id<>@task AND t.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK')) THEN 'ELSEWHERE'
       ELSE 'UNASSIGNED' END binding
   INTO #R6Open
   FROM dbo.OosIncidents old JOIN #R6Scope s ON s.sellerId=old.SellerId
   WHERE old.Status='OPEN' AND old.EpisodeKey='ongoing' AND old.Channel=@market;

   SELECT a.Id catalogId,a.SellerId sellerId,a.AsinCode asin,raw.quantity,raw.availability,raw.availabilityStatus,
     CONVERT(varchar(23),raw.observed,126)+'Z' observedAtUtc,
     CASE WHEN raw.observed IS NULL OR raw.observed>@at OR raw.observed<DATEADD(minute,-@age,@at) THEN 'STALE_OR_MISSING'
       WHEN raw.quantity<0 OR (raw.quantity=0 AND signs.available=1) OR (raw.quantity>0 AND signs.unavailable=1)
         OR (signs.available=1 AND signs.unavailable=1) THEN 'CONFLICT'
       WHEN signs.unavailable=1 OR raw.quantity=0 THEN 'REPORTED_OOS'
       WHEN signs.available=1 AND raw.quantity>0 THEN 'REPORTED_AVAILABLE'
       ELSE 'UNKNOWN' END stockState,
     CAST(CASE WHEN EXISTS(SELECT 1 FROM #R6Open o WHERE o.sellerId=a.SellerId AND o.asin COLLATE DATABASE_DEFAULT=a.AsinCode) THEN 1 ELSE 0 END AS bit) hasOpenIncident
   INTO #R6Stock
   FROM dbo.Asins a JOIN #R6Scope sc ON sc.sellerId=a.SellerId
   JOIN dbo.Sellers s ON s.Id=a.SellerId AND s.IsActive=1 AND LOWER(LTRIM(RTRIM(s.Marketplace)))=@market
   CROSS APPLY(VALUES(${quantity},${availability},${status},${observed})) raw(quantity,availability,availabilityStatus,observed)
   CROSS APPLY(VALUES(
     CASE WHEN raw.availability='instock' OR raw.availabilityStatus IN('in stock','add to bag') THEN 1 ELSE 0 END,
     CASE WHEN raw.availability='outofstock' OR raw.availabilityStatus LIKE '%unavailable%' OR raw.availabilityStatus LIKE '%out of stock%' OR raw.availabilityStatus='available_date' THEN 1 ELSE 0 END
   )) signs(available,unavailable)
   WHERE a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 AND LEN(a.AsinCode)=10
     AND a.AsinCode COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^A-Z0-9]%' ${market};

   SELECT s.sellerId,COALESCE(owner.Name,s.sellerId) sellerName,COALESCE(c.eligible,0) eligible,COALESCE(c.reportedOos,0) reportedOos,
     COALESCE(c.unresolved,0) unresolved,COALESCE(c.unlinkedOos,0) unlinkedOos,
     COALESCE(o.openIncidents,0) openIncidents,COALESCE(o.assignedHere,0) assignedHere,
     COALESCE(o.assignedElsewhere,0) assignedElsewhere,COALESCE(o.unassignedIncidents,0) unassignedIncidents
   FROM #R6Scope s LEFT JOIN dbo.Sellers owner ON owner.Id=s.sellerId
   LEFT JOIN (SELECT sellerId,COUNT_BIG(*) eligible,
     SUM(CONVERT(bigint,CASE WHEN stockState='REPORTED_OOS' THEN 1 ELSE 0 END)) reportedOos,
     SUM(CONVERT(bigint,CASE WHEN stockState NOT IN('REPORTED_OOS','REPORTED_AVAILABLE') THEN 1 ELSE 0 END)) unresolved,
     SUM(CONVERT(bigint,CASE WHEN stockState='REPORTED_OOS' AND hasOpenIncident=0 THEN 1 ELSE 0 END)) unlinkedOos
     FROM #R6Stock GROUP BY sellerId) c ON c.sellerId=s.sellerId
   LEFT JOIN (SELECT sellerId,COUNT_BIG(*) openIncidents,
     SUM(CONVERT(bigint,CASE WHEN binding='HERE' THEN 1 ELSE 0 END)) assignedHere,
     SUM(CONVERT(bigint,CASE WHEN binding='ELSEWHERE' THEN 1 ELSE 0 END)) assignedElsewhere,
     SUM(CONVERT(bigint,CASE WHEN binding='UNASSIGNED' THEN 1 ELSE 0 END)) unassignedIncidents
     FROM #R6Open GROUP BY sellerId) o ON o.sellerId=s.sellerId
   ORDER BY s.sellerId;
   SELECT TOP(${MAX_SAMPLE}) catalogId,sellerId,asin,quantity,availability,availabilityStatus,observedAtUtc,stockState,hasOpenIncident
   FROM #R6Stock WHERE stockState<>'REPORTED_AVAILABLE'
   ORDER BY CASE WHEN stockState='REPORTED_OOS' AND hasOpenIncident=0 THEN 0 ELSE 1 END,sellerId,asin,catalogId;
   DROP TABLE #R6Stock;DROP TABLE #R6Open;DROP TABLE #R6Scope;`);
 if(result.recordsets?.length!==2||result.recordsets[0].length!==sellerIds.length)
   throw conflict('Stored inventory monitoring scope could not be confirmed.');
 return summarize(result.recordsets[0],result.recordsets[1],at,complete);
}
async function latest(tx,sql,taskId){
 const row=(await tx.request().input('task',sql.VarChar(50),taskId).query(`
   SELECT TOP(1) DetailsJson details FROM dbo.PemsTaskCoreAudit
   WHERE ResourceKind='TASK' AND ResourceId=@task AND TaskInstanceId=@task
   AND Action IN('R6_START','R6_RESTART_REWORK') AND JSON_QUERY(DetailsJson,'$.monitoring') IS NOT NULL
   ORDER BY TRY_CONVERT(int,JSON_VALUE(DetailsJson,'$.revision')) DESC,CreatedAtUtc DESC,Id DESC;`)).recordset[0];
 return row?JSON.parse(row.details).monitoring:null;
}
function seal(items,report,note){
 if(!report||report.schemaVersion!==1||report.source!=='RETAILOPS_STORED_CATALOG')
   throw invalid('Start inventory monitoring and capture the assigned seller scope before submitting.');
 const monitoringNote=typeof note==='string'?note.trim():null;
 if(report.requiresNote&&(!monitoringNote||monitoringNote.length<8))
   throw invalid('Record the follow-up plan for unresolved, missing or unlinked inventory observations (at least 8 characters).');
 return {schemaVersion:2,items,monitoring:report,monitoringNote:monitoringNote||null};
}
function readSealed(encoded,expectedHash,hash){
 const sealed=JSON.parse(encoded);
 if(sealed.schemaVersion!==2||!Array.isArray(sealed.items)||!sealed.monitoring||hash(sealed)!==expectedHash)
   throw conflict('The sealed OOS monitoring report failed its integrity check.');
 return sealed;
}
module.exports={validatePins,summarize,capture,latest,seal,readSealed};
