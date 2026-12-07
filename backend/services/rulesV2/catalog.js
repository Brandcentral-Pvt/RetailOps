'use strict';
const {featuredOfferWinSql}=require('../../utils/buyBoxUtils');
const security=require('../sellerSecurity');
const {evaluate,invalid}=require('./contract');
const MAX=10000;
async function preview(tx,sql,config){
 const q=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(config.sellerIds));
 const result=await q.query(`
 SELECT TOP (${MAX+1}) a.Id catalogId,a.SellerId sellerId,a.AsinCode asin,s.Name sellerName,
 a.Brand brand,a.Category category,a.Title title,TRY_CONVERT(float,a.CurrentPrice) currentPrice,
 TRY_CONVERT(float,a.UploadedPrice) channelPrice,TRY_CONVERT(float,a.StockLevel) stock,
 TRY_CONVERT(float,a.Rating) rating,TRY_CONVERT(float,a.ReviewCount) reviews,
 TRY_CONVERT(float,a.LQS) lqs,TRY_CONVERT(float,a.BSR) bsr,a.AvailabilityStatus availability,a.Status status,
 CASE ${featuredOfferWinSql('a',{hasMerchantId:true})} WHEN 1 THEN 'WON' WHEN 0 THEN 'LOST' ELSE 'UNKNOWN' END buyBox
 FROM dbo.Asins a JOIN dbo.Sellers s ON s.Id=a.SellerId
 JOIN OPENJSON(@ids) j ON j.value COLLATE DATABASE_DEFAULT=s.Id
 WHERE s.IsActive=1 AND ${security.marketplaceSql('s')}='amazon.in'
 AND (NULLIF(LTRIM(RTRIM(a.Marketplace)),'') IS NULL OR ${security.marketplaceSql('a')}='amazon.in')
 AND a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0
 ORDER BY a.SellerId,a.Id;`);
 const rows=result.recordset;
 if(rows.length>MAX)throw invalid('Portfolio exceeds the 10000-row preview limit. Split the seller selection.');
 let matched=0,unknown=0;const sample=[];
 for(const row of rows){const verdict=evaluate(config.condition,row);if(verdict===true){matched++;if(sample.length<100)sample.push(row);}else if(verdict===null)unknown++;}
 return {evaluated:rows.length,matched,unknown,unmatched:rows.length-matched-unknown,sample,sampleLimit:100,source:'STORED_CATALOG',liveProof:false};
}
module.exports={preview,MAX};
