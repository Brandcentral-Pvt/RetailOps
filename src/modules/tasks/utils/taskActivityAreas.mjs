// Navigation hints only, not execution or completion rules.
const areas={
 TOP_ASIN_MONITORING:[[2,5,'items'],[6,6,'capture'],[7,17,'items'],[18,18,'snapshot'],[19,20,'items']],
 BUY_BOX_RECOVERY:[[21,24,'items'],[25,25,'actions'],[26,26,'items']],
 ASP_RECONCILIATION:[[27,29,'items'],[30,30,'actions'],[31,31,'handoffs'],[32,32,'rechecks']],
 OOS_REPLENISHMENT:[[33,36,'items'],[37,37,'actions']],
 DF_ORDER_OPERATIONS:[[38,39,'actions'],[40,40,'labels'],[41,41,'manifests'],[42,42,'actions'],[44,44,'review']],
 PO_LIFECYCLE:[[45,45,'actions'],[46,48,'items']],
 SUPPORT_CASES:[[49,50,'actions'],[51,54,'items']],
 SELLER_COMMUNICATION:[[55,58,'items']],
 MANAGEMENT_REQUEST:[[59,66,'items']],
 LISTING_MANUAL:[[67,70,'actions'],[71,71,'items']],
 LISTING_BULK:[[88,91,'actions'],[92,93,'items']],
 GMS_ANALYSIS:[[72,72,'capture'],[73,73,'snapshot'],[74,74,'items']],
 ADS_WALLET_REPORT:[[75,76,'capture'],[77,77,'wallet'],[78,78,'items'],[79,79,'delivery'],[80,80,'review']],
 GMS_DAILY_REPORT:[[81,81,'capture'],[82,85,'items'],[86,86,'delivery'],[87,87,'review']]
};
const labels={
 TOP_ASIN_MONITORING:{capture:'Get sales and product data',snapshot:'Sales and targets',items:'Products, issues and next actions'},
 BUY_BOX_RECOVERY:{items:'ASINs and corrective actions',actions:'Submit work for checking'},
 ASP_RECONCILIATION:{items:'Price comparisons and corrections',actions:'Submit price checks',handoffs:'Vendor follow-ups',rechecks:'Check corrected prices'},
 OOS_REPLENISHMENT:{items:'Stock issues and seller follow-ups',actions:'Submit stock checks'},
 DF_ORDER_OPERATIONS:{actions:'Register orders and processing actions',labels:'Label batches',manifests:'Manifests and pickup records',review:'Review shipment work'},
 PO_LIFECYCLE:{actions:'Register purchase orders',items:'PO lines, invoices and follow-ups'},
 SUPPORT_CASES:{actions:'Open a case record',items:'Tickets and follow-ups'},
 SELLER_COMMUNICATION:{items:'Seller conversations and replies'},
 MANAGEMENT_REQUEST:{items:'Assignment instructions, output and files'},
 LISTING_MANUAL:{actions:'Prepare a listing change',items:'Listing changes and checks'},
 LISTING_BULK:{actions:'Register a bulk update',items:'Upload results and listing checks'},
 GMS_ANALYSIS:{capture:'Get sales data',snapshot:'Sales and targets',items:'Performance gaps and actions'},
 ADS_WALLET_REPORT:{capture:'Get report data',wallet:'Wallet balance and evidence',items:'Report by brand',delivery:'Approved report delivery',review:'Review report'},
 GMS_DAILY_REPORT:{capture:'Get sales data',items:'Report by brand',delivery:'Approved report delivery',review:'Review report'}
};
export function activityArea(profileKey,key){
 const n=/^ROW_(\d+)$/.exec(key||'');
 const range=Object.hasOwn(areas,profileKey)?areas[profileKey]:[];
 const section=n?range.find(([a,b])=>Number(n[1])>=a&&Number(n[1])<=b)?.[2]:null;
 return {section:section||'work',label:section?labels[profileKey][section]:'Task work area'};
}
export const activityStatus=Object.freeze({
 NOT_STARTED:{label:'Not started',color:'default'},WORKING:{label:'In progress',color:'blue'},DONE:{label:'Reported done',color:'green'},BLOCKED:{label:'Blocked',color:'red'},SKIPPED:{label:'Not needed',color:'default'}
});
export function activitySummary(activities){
 const counts={total:activities.length,done:0,blocked:0,skipped:0,working:0};
 for(const a of activities){const s=a.update?.status;if(s==='DONE')counts.done++;if(s==='BLOCKED')counts.blocked++;if(s==='SKIPPED')counts.skipped++;if(s==='WORKING')counts.working++;}
 return counts;
}
