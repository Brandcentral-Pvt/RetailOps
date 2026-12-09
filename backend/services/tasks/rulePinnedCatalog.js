'use strict';

// Group only the explicitly admitted sellers with identical merchant policies.
// This reduces repeated catalog reads without sharing one seller's ownership
// policy with another or introducing a new source of task authorization.
function groupPinnedCatalog(sellerIds,pins,mapping) {
  const groups=new Map(),bySeller=new Map();
  for(const sellerId of sellerIds){
    const merchantIds=[...new Set(mapping.get(sellerId)||[])].sort();
    const key=JSON.stringify(merchantIds);
    if(!groups.has(key))groups.set(key,{sellerIds:[],merchantIds,pins:[]});
    const group=groups.get(key);group.sellerIds.push(sellerId);bySeller.set(sellerId,group);
  }
  for(const pin of pins){
    const group=bySeller.get(pin.sellerId);
    if(!group)throw new Error('Rule pin is outside its admitted seller scope.');
    group.pins.push(pin);
  }
  return [...groups.values()];
}

// Start from the exact catalog IDs in the small immutable rule pin set.
// Retain the binary checks on identity and ASIN (case-insensitive equality
// alone is insufficient). The additional default-collation key equality
// gives the optimizer an opportunity to seek the catalog primary key.
const pinnedCatalogJoin=`JOIN OPENJSON(@ruleItems) WITH
  (catalogId varchar(50),sellerId varchar(50),asin nvarchar(100)) pin
  ON a.Id=pin.catalogId COLLATE DATABASE_DEFAULT
  AND a.Id=pin.catalogId COLLATE Latin1_General_100_BIN2
  AND a.SellerId=pin.sellerId COLLATE Latin1_General_100_BIN2
  AND a.AsinCode=pin.asin COLLATE Latin1_General_100_BIN2`;

module.exports={groupPinnedCatalog,pinnedCatalogJoin};
