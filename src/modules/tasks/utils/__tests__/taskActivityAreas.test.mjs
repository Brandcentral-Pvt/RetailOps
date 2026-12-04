import test from 'node:test';
import assert from 'node:assert/strict';
import {activityArea,activitySummary} from '../taskActivityAreas.mjs';
test('91 master sheet activities navigate to specialist work areas',()=>{
 const spans={TOP_ASIN_MONITORING:[2,20],BUY_BOX_RECOVERY:[21,26],ASP_RECONCILIATION:[27,32],OOS_REPLENISHMENT:[33,37],DF_ORDER_OPERATIONS:[38,44],PO_LIFECYCLE:[45,48],SUPPORT_CASES:[49,54],SELLER_COMMUNICATION:[55,58],MANAGEMENT_REQUEST:[59,66],LISTING_MANUAL:[67,71],GMS_ANALYSIS:[72,74],ADS_WALLET_REPORT:[75,80],GMS_DAILY_REPORT:[81,87],LISTING_BULK:[88,93]};
 let count=0;for(const [profile,[start,end]] of Object.entries(spans))for(let row=start;row<=end;row++){if(row===43)continue;assert.notEqual(activityArea(profile,'ROW_'+row).section,'work');count++;}
 assert.equal(count,91);assert.equal(activityArea('BUY_BOX_RECOVERY','custom-step').section,'work');
});
test('progress counts only employee reports, never marketplace verification',()=>assert.deepEqual(activitySummary([{update:null},{update:{status:'DONE'}},{update:{status:'BLOCKED'}},{update:{status:'SKIPPED'}}]),{total:4,done:1,blocked:1,skipped:1,working:0}));
