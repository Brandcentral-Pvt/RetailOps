'use strict';
// Shared admission query. Call only after checking current authority and the complete approved seller scope in the same transaction.
async function openIncidentCatalog(tx,sql,sellerIds,marketplace,limit=null,pins=null){
  if(limit!==null&&limit!==201)throw Error('Unsupported OOS incident query limit');
  const request=tx.request().input('ids',sql.NVarChar(sql.MAX),JSON.stringify(sellerIds)).input('market',sql.VarChar(50),marketplace);
  if(pins)request.input('ruleItems',sql.NVarChar(sql.MAX),JSON.stringify(pins));
  return (await request.query(
        "SELECT "+(limit===201?"TOP(201) ":"")+"old.Id incidentId,a.Id catalogId,a.SellerId sellerId,"+
        "a.AsinCode asin,a.Brand brand,s.Marketplace marketplace "+
        "FROM dbo.OosIncidents old WITH(HOLDLOCK) "+
        "JOIN dbo.Sellers s ON s.Id=old.SellerId AND s.Marketplace=old.Channel "+
        "JOIN dbo.Asins a ON a.SellerId=old.SellerId AND a.AsinCode=old.AsinCode "+
        "JOIN OPENJSON(@ids) j ON j.value=a.SellerId "+
        "WHERE old.Status='OPEN' AND old.EpisodeKey='ongoing' AND old.Channel=@market "+
        "AND a.Status='Active' AND ISNULL(a.SellerPauseOwned,0)=0 "+
        "AND NOT EXISTS(SELECT 1 FROM dbo.PemsR6OosItems existing "+
        "JOIN dbo.PemsTaskInstances active ON active.Id=existing.TaskInstanceId "+
        "WHERE existing.LegacyIncidentId=old.Id "+
        "AND active.Status IN('ASSIGNED','ACCEPTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','REWORK')) "+
        "AND LEN(a.AsinCode)=10 AND a.AsinCode NOT LIKE '%[^A-Z0-9]%' "+
        (pins?'AND '+require('./ruleTaskScope').scopedMatch+' ':'')+
        "ORDER BY a.SellerId,a.Id,old.Id"
      )).recordset;
}
function affectedSellerIds(approved,catalog){
 const allowed=new Set(approved),ids=new Set();
 for(const row of catalog){if(!allowed.has(row.sellerId))throw Error('OOS catalog returned an unapproved seller.');ids.add(row.sellerId);}
 return [...ids].sort();
}
module.exports={openIncidentCatalog,affectedSellerIds};
