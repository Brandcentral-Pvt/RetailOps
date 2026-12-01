'use strict';
const {buildOwnerBatch}=require('./dashboardFinancialRead');
const {queryWithDeadline}=require('./dashboardReadBudget');
const {resolveContext,AdsScopeError}=require('./adsCanonicalScope');
const {POLICY,shapeSeller,summarize}=require('./dashboardOperationalRules');

function permissionsFor(user){
 const grants=Array.isArray(user?.permissions)?user.permissions:[];
 const has=p=>grants.includes('*')||grants.includes(p);
 return {tasks:has('tasks_view'),sync:has('scraping_view')};
}
function buildOperationalBatch(scope,permissions){
 const ids=scope.sellerIds.map((_,i)=>'@dashSeller_'+i).join(',');
 const scopeSql=scope.empty?' AND 1=0':scope.unrestricted?'':' AND s.Id IN ('+ids+')';
 const adScope=scope.empty?' AND 1=0':scope.unrestricted?'':' AND AP.SellerId IN ('+ids+')';
 const base=`
 SET NOCOUNT ON;
 DECLARE @now datetime2=dbo.GetEnvDate(),@today date;
 SET @today=CONVERT(date,@now);
 DECLARE @prevStart date=DATEADD(day,-${POLICY.historyDays},@today),@endDate date=@today;
 DECLARE @reportStart date=DATEADD(day,-${POLICY.reportDays},@today);
 SELECT CONVERT(char(10),@today,23) AS Today,CONVERT(varchar(23),@now,126) AS AsOf;
 SELECT TOP(1001) s.Id AS SellerId,s.Name AS SellerName,s.Marketplace INTO #OpSellers
 FROM dbo.Sellers s WHERE s.IsActive=1 ${scopeSql} ORDER BY s.Id;
 IF (SELECT COUNT(*) FROM #OpSellers)>1000 THROW 51160,'Narrow the seller selection for operational intelligence',1;
 CREATE UNIQUE CLUSTERED INDEX IX_OpSellers ON #OpSellers(SellerId);
 ;WITH Catalog AS (
 SELECT a.SellerId,a.Status,a.LastScrapedAt,
 CASE WHEN v.Availability LIKE '%unavailable%' OR v.Availability LIKE '%out of stock%' OR v.Availability LIKE '%outofstock%' OR v.Availability LIKE '%out_of_stock%' OR v.Availability LIKE '%sold out%' OR v.Availability LIKE '%notify me%' OR v.Availability IN ('available_date','not available','not in stock') THEN 'OOS'
 WHEN v.Availability IN ('in stock','instock','in_stock','available','add to bag','add to cart') OR (v.Availability LIKE 'only %' AND v.Availability LIKE '%left in stock%') THEN 'AVAILABLE' ELSE 'UNKNOWN' END AS Stock
 FROM dbo.Asins a JOIN #OpSellers s ON s.SellerId=a.SellerId
 CROSS APPLY(VALUES(LOWER(LTRIM(RTRIM(COALESCE(a.AvailabilityStatus,'')))))) v(Availability)
 ), Counts AS (
 SELECT SellerId,COUNT_BIG(*) AS CatalogRows,
 COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') THEN 1 END) AS ActiveRows,
 COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND Stock<>'UNKNOWN' THEN 1 END) AS KnownStock,
 COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND Stock='OOS' THEN 1 END) AS OosRows,
 COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt<=@now THEN 1 END) AS ScrapeObserved,
 COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt BETWEEN DATEADD(hour,-${POLICY.staleHours},@now) AND @now THEN 1 END) AS FreshRows,
 COUNT_BIG(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt<DATEADD(hour,-${POLICY.staleHours},@now) THEN 1 END) AS StaleRows,
 MAX(CASE WHEN Status IN ('Active','Scraping') AND LastScrapedAt<=@now THEN LastScrapedAt END) AS LastScrapedAt
 FROM Catalog GROUP BY SellerId
 )
 SELECT s.*,c.CatalogRows,c.ActiveRows,c.KnownStock,c.OosRows,c.ScrapeObserved,c.FreshRows,c.StaleRows,
 CONVERT(varchar(23),c.LastScrapedAt,126) AS LastScrapedAt
 FROM #OpSellers s LEFT JOIN Counts c ON c.SellerId=s.SellerId ORDER BY s.SellerId;
 `;
 const gms=buildOwnerBatch(scope)+`
 SELECT g.SellerId,CONVERT(char(10),MAX(g.Date),23) AS LatestDate,
 COUNT(DISTINCT CASE WHEN g.Date>=@reportStart AND g.Date<@today THEN g.Date END) AS ObservedDays
 FROM #DashGms g JOIN #OpSellers s ON s.SellerId=g.SellerId
 WHERE g.OrderedRevenue IS NOT NULL GROUP BY g.SellerId;
 DROP TABLE #DashGms;
 `;
 const ads=`
 SELECT AP.SellerId,AP.Marketplace,AP.Currency,CONVERT(char(10),MAX(AP.Date),23) AS LatestDate,
 COUNT(DISTINCT CASE WHEN AP.Date>=@reportStart AND AP.Date<@today THEN AP.Date END) AS ObservedDays
 FROM dbo.AdsProductDailyFacts AP JOIN #OpSellers s ON s.SellerId=AP.SellerId
 WHERE AP.Date>=@prevStart AND AP.Date<DATEADD(day,1,@today) AND AP.ReportType='daily' AND (AP.AdSpend IS NOT NULL OR AP.AdSales IS NOT NULL) ${adScope}
 GROUP BY AP.SellerId,AP.Marketplace,AP.Currency;
 `;
 const tasks=permissions.tasks?`
 SELECT t.SellerId,COUNT_BIG(*) AS Total,
 COUNT_BIG(CASE WHEN t.Status NOT IN ('APPROVED','COMPLETED','CANCELLED') THEN 1 END) AS OpenTasks,
 COUNT_BIG(CASE WHEN t.Status NOT IN ('APPROVED','COMPLETED','CANCELLED') AND t.DueDate<@now THEN 1 END) AS Overdue,
 COUNT_BIG(CASE WHEN t.Status NOT IN ('APPROVED','COMPLETED','CANCELLED') AND t.SLAStatus='BREACHED' THEN 1 END) AS SlaBreached,
 COUNT_BIG(CASE WHEN t.Status IN ('APPROVED','COMPLETED') AND t.CompletedAt>=@prevStart AND t.CompletedAt<=@now THEN 1 END) AS Completed30d,
 COUNT_BIG(CASE WHEN t.Status IN ('APPROVED','COMPLETED') AND t.CompletedAt>=@prevStart AND t.CompletedAt<=@now AND t.DueDate IS NOT NULL THEN 1 END) AS CompletedWithDue30d,
 COUNT_BIG(CASE WHEN t.Status IN ('APPROVED','COMPLETED') AND t.CompletedAt>=@prevStart AND t.CompletedAt<=@now AND t.CompletedAt<=t.DueDate THEN 1 END) AS OnTime30d,
 COUNT_BIG(CASE WHEN t.Status IN ('APPROVED','COMPLETED') AND t.CompletedAt>=@prevStart AND t.CompletedAt<=@now AND t.ReworkCount>0 THEN 1 END) AS Reworked30d
 FROM dbo.PemsTaskInstances t JOIN #OpSellers s ON s.SellerId=t.SellerId
 WHERE ISNULL(t.Source,'')<>'REPLACEMENT'
 GROUP BY t.SellerId;
 `:'SELECT CAST(NULL AS varchar(50)) AS SellerId WHERE 1=0;';
 const run=(table,processed)=>`
 SELECT s.SellerId,r.Id,r.Status,CONVERT(varchar(23),r.StartTime,126) AS StartedAt,
 CONVERT(varchar(23),r.EndTime,126) AS EndedAt,DATEDIFF(minute,r.StartTime,@now)/60.0 AS AgeHours,
 r.TotalAsins,r.FailedAsins,r.${processed} AS ProcessedAsins
 FROM #OpSellers s CROSS APPLY(SELECT TOP(1) d.* FROM dbo.${table} d
 WHERE d.SellerId=s.SellerId AND d.StartTime>=@prevStart AND d.StartTime<=@now ORDER BY d.StartTime DESC,d.Id DESC) r;
 `;
 const sync=permissions.sync?run('LiveSyncSellerDetails','UpdatedAsins')+run('ScraperSellerDetails','ScrapedAsins'):
 'SELECT CAST(NULL AS varchar(50)) AS SellerId WHERE 1=0; SELECT CAST(NULL AS varchar(50)) AS SellerId WHERE 1=0;';
 const alerts=`
 SELECT a.SellerId,COUNT_BIG(*) AS OpenAlerts,COUNT_BIG(CASE WHEN LOWER(a.Severity) IN ('critical','error') THEN 1 END) AS CriticalAlerts
 FROM dbo.Alerts a JOIN #OpSellers s ON s.SellerId=a.SellerId
 WHERE ISNULL(a.Acknowledged,0)=0 GROUP BY a.SellerId;
 DROP TABLE #OpSellers;
 `;
 return base+gms+ads+tasks+sync+alerts;
}
async function readOperationalIntelligence({pool,sql,scope,user,signal}){
 const permissions=permissionsFor(user);
 if(scope.empty)return {asOf:null,policy:POLICY,permissions,sellers:[],...summarize([])};
 const req=pool.request();
 if(!scope.unrestricted)scope.sellerIds.forEach((id,i)=>req.input('dashSeller_'+i,sql.VarChar,id));
 let result;
 try{result=await queryWithDeadline(req,buildOperationalBatch(scope,permissions),signal);}
 catch(e){if(e.number===51160)throw new AdsScopeError('dashboard_operations_scope_too_large','Select fewer sellers for operational intelligence.',422);throw e;}
 if(result.recordsets?.length!==8)throw Error('Unexpected operational intelligence result sets');
 const [clock,catalog,gms,ads,tasks,live,scraper,alerts]=result.recordsets;
 const asOf=clock[0]?.AsOf,today=clock[0]?.Today;
 if(!today||!asOf)throw Error('Operational clock unavailable');
 const index=rows=>new Map(rows.map(r=>[r.SellerId,r]));
 const g=index(gms),t=index(tasks),l=index(live),s=index(scraper),a=index(alerts);
 const adIndex=new Map();
 for(const r of ads){if(!adIndex.has(r.SellerId))adIndex.set(r.SellerId,[]);adIndex.get(r.SellerId).push(r);}
 const sellers=catalog.map(row=>{
  const ctx=resolveContext({Id:row.SellerId,Marketplace:row.Marketplace});
  const ar=ctx?(adIndex.get(row.SellerId)||[]).find(r=>r.Marketplace===ctx.marketplace&&r.Currency===ctx.currency):null;
  return shapeSeller(row,{today,gms:g.get(row.SellerId),ads:ar,adsApplicable:!!ctx,tasks:t.get(row.SellerId),live:l.get(row.SellerId),scraper:s.get(row.SellerId),alerts:a.get(row.SellerId),canTasks:permissions.tasks,canSync:permissions.sync});
 });
 const summary=summarize(sellers);
 // Risks appear once in the response, not duplicated inside every seller.
 return {asOf,today,clock:'database_business_clock',policy:POLICY,permissions,sellers:sellers.map(({risks,...row})=>row),...summary};
}
module.exports={permissionsFor,buildOperationalBatch,readOperationalIntelligence};
