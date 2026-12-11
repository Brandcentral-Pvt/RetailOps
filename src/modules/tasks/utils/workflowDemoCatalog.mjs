// Public, synthetic examples only. These keys mirror the canonical workflow
// directory, not a second task registry or a grant to any live task.
const profile=(key,sourceTaskId,title,path,priority,permissions=[])=>Object.freeze({
 key,sourceTaskId,title,path:'/tasks/'+path,priority,permissions:Object.freeze(permissions)
});
export const demoProfiles=Object.freeze([
 profile('TOP_ASIN_MONITORING','DLY-001','Top ASIN performance monitoring','performance-monitoring','P1',['gms_tracker_view','asinmanager_view']),
 profile('BUY_BOX_RECOVERY','DLY-002','Buy Box monitoring and recovery','buy-box','P1'),
 profile('ASP_RECONCILIATION','DLY-003','ASP monitoring and mismatch check','asp','P2'),
 profile('OOS_REPLENISHMENT','DLY-004','Out-of-stock monitoring','oos-replenishment','P1'),
 profile('DF_ORDER_OPERATIONS','DLY-005','Direct Fulfilment order management','df-orders','P1'),
 profile('PO_LIFECYCLE','DLY-006','Purchase order lifecycle','purchase-orders','P3'),
 profile('SUPPORT_CASES','DLY-007','Support tickets and follow-ups','support-cases','P1'),
 profile('SELLER_COMMUNICATION','DLY-008','Seller communication and query resolution','seller-communications','P2'),
 profile('MANAGEMENT_REQUEST','DLY-009','Priority management tasks','management','P1'),
 profile('LISTING_MANUAL','DLY-0010A','Manual listing optimization','listing-optimization','P4'),
 profile('LISTING_BULK','DLY-0010B','Bulk listing optimization','listing-optimization','P2'),
 profile('GMS_ANALYSIS','DLY-0011','GMS analysis','performance-monitoring','P3',['gms_tracker_view','asinmanager_view','targets_view']),
 profile('ADS_WALLET_REPORT','DLY-0012','Daily business report: Ads wallet','daily-business-reports','P2',['gms_tracker_view','asinmanager_view','adsreport_view']),
 profile('GMS_DAILY_REPORT','DLY-0012','Daily business report: GMS','daily-business-reports','P2',['gms_tracker_view','asinmanager_view','targets_view'])
]);
const byKey=new Map(demoProfiles.map(p=>[p.key,p]));
export const demoProfile=key=>byKey.get(key)||null;
export const demoDirectoryUrl='/tasks/operations?view=workflows';
export function allowedDemo(profile,hasPermission){
 return Boolean(profile&&hasPermission('tasks_view')&&profile.permissions.every(permission=>hasPermission(permission)));
}
export function demoMode(profile,mode,hasPermission){
 const normal=mode==='manager'?'management':mode;
 if(normal==='management'&&hasPermission('tasks_manage'))return ['DLY-009','DLY-002'].includes(profile.sourceTaskId)?'manager':'management';
 if(normal==='review'&&hasPermission('tasks_approve'))return 'review';
 return 'employee';
}
export function workflowDemoUrl(key,mode='employee'){
 const p=demoProfile(key);if(!p)return null;
 const routeMode=mode==='management'&&['DLY-009','DLY-002'].includes(p.sourceTaskId)?'manager':mode;
 return p.path+'?'+new URLSearchParams({mode:routeMode,preview:p.key}).toString();
}
export function workspaceDemoSelection(path,params,hasPermission){
 const available=demoProfiles.filter(p=>p.path===path&&allowedDemo(p,hasPermission));
 const keys=params.getAll('preview');
 if(!keys.length)return {available,selected:null,invalid:false};
 const selected=keys.length===1?available.find(p=>p.key===keys[0]):null;
 return {available,selected:selected||null,invalid:!selected||params.has('task')||params.has('taskId')};
}
