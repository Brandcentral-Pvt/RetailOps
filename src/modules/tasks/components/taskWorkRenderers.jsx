import {lazy} from 'react';
// Both live task details and demo previews use these exact specialist renderers.
const adapter=loader=>lazy(()=>loader().then(m=>({default:m.TaskDetailWork})));
const management=adapter(()=>import('../pages/ManagementR4Page'));
const coordination=adapter(()=>import('../pages/CoordinationR8Page'));
const listing=adapter(()=>import('../pages/ListingR11Page'));
const performance=adapter(()=>import('../pages/PerformanceR12Page'));
const reports=adapter(()=>import('../pages/ReportsR13Page'));
export const TASK_WORK_RENDERERS=Object.freeze({
 MANAGEMENT_REQUEST:management,BUY_BOX_RECOVERY:adapter(()=>import('../pages/BuyBoxR5Page')),
 OOS_REPLENISHMENT:adapter(()=>import('../pages/OosR6Page')),ASP_RECONCILIATION:adapter(()=>import('../pages/AspR7Page')),
 SUPPORT_CASES:coordination,SELLER_COMMUNICATION:coordination,DF_ORDER_OPERATIONS:adapter(()=>import('../pages/DfR9Page')),
 PO_LIFECYCLE:adapter(()=>import('../pages/PoR10Page')),LISTING_MANUAL:listing,LISTING_BULK:listing,
 TOP_ASIN_MONITORING:performance,GMS_ANALYSIS:performance,ADS_WALLET_REPORT:reports,GMS_DAILY_REPORT:reports
});
