
const routes=Object.freeze({
 MANAGEMENT_REQUEST:['management','manager'],BUY_BOX_RECOVERY:['buy-box','manager'],
 OOS_REPLENISHMENT:['oos-replenishment','management'],ASP_RECONCILIATION:['asp','management'],
 SUPPORT_CASES:['support-cases','management'],SELLER_COMMUNICATION:['seller-communications','management'],
 DF_ORDER_OPERATIONS:['df-orders','management'],PO_LIFECYCLE:['purchase-orders','management'],
 LISTING_MANUAL:['listing-optimization','management'],LISTING_BULK:['listing-optimization','management'],
 TOP_ASIN_MONITORING:['performance-monitoring','management'],GMS_ANALYSIS:['performance-monitoring','management'],
 ADS_WALLET_REPORT:['daily-business-reports','management'],GMS_DAILY_REPORT:['daily-business-reports','management']
});
export function specialistManagerLocation(profileKey){
 const route=Object.hasOwn(routes,profileKey)?routes[profileKey]:null;
 return route?'/tasks/'+route[0]+'?mode='+route[1]:null;
}
