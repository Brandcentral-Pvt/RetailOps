'use strict';

// RS20: a catalog rule's unit of work is a seller/catalog identity.
// Do not convert product matches into fake orders, cases, targets or reports.
const supported=Object.freeze(['MANAGEMENT_REQUEST','BUY_BOX_RECOVERY','OOS_REPLENISHMENT','ASP_RECONCILIATION','LISTING_MANUAL','LISTING_BULK']);
const blocked=Object.freeze({
  SUPPORT_CASES:'Requires an actual support case or approved case-specific work definition.',
  SELLER_COMMUNICATION:'Requires a seller communication thread or explicit seller-level follow-up definition.',
  DF_ORDER_OPERATIONS:'Requires actual order and fulfilment line identities.',
  PO_LIFECYCLE:'Requires actual purchase order and line identities.',
  TOP_ASIN_MONITORING:'Requires the reviewed seller-wide ranking population and capture period.',
  GMS_ANALYSIS:'Requires seller-period metrics and reviewed target scope.',
  ADS_WALLET_REPORT:'Requires report date, brand configuration and wallet evidence.',
  GMS_DAILY_REPORT:'Requires report date, brand configuration and recipient scope.',
});
const listingSources=new Set(['AMAZON_CATALOG','LISTING_QUALITY','CATALOG_QUALITY','CATALOG_INVENTORY_QUALITY']);
const oosSources=new Set(['AMAZON_CATALOG','PUBLISHED_INVENTORY','CATALOG_INVENTORY','CATALOG_INVENTORY_QUALITY']);
const combinations=new Set(['CATALOG_INVENTORY','CATALOG_GMS','CATALOG_ADS','CATALOG_GMS_ADS','CATALOG_QUALITY','CATALOG_INVENTORY_QUALITY']);
function profilesForSource(source){
  if(!['AMAZON_CATALOG','PUBLISHED_INVENTORY','GMS_SALES','ACCOUNTING_PRICING','AMAZON_ADS','LISTING_QUALITY'].includes(source)&&!combinations.has(source))return [];
  // Preserve historical single-source Buy Box eligibility; its separate
  // merchant filter and native recovery admission remain authoritative.
  return ['MANAGEMENT_REQUEST',...(!combinations.has(source)?['BUY_BOX_RECOVERY']:[]),
    ...(oosSources.has(source)?['OOS_REPLENISHMENT']:[]),
    ...(source==='ACCOUNTING_PRICING'?['ASP_RECONCILIATION']:[]),
    ...(listingSources.has(source)?['LISTING_MANUAL','LISTING_BULK']:[])];
}
function workflowMatrix(source){
  const eligible=profilesForSource(source);
  return require('./profileRegistry').PROFILE_LIST.map(p=>({
    profileKey:p.profileKey,label:p.name.split('\n')[0],eligible:eligible.includes(p.profileKey),
    reason:eligible.includes(p.profileKey)?null:blocked[p.profileKey]?blocked[p.profileKey]+' Use Recurring workflows.':'Choose a compatible rule data source for this specialist workflow.',
  }));
}
function assertProfile(config,prepared){
  if(!profilesForSource(config.source).includes(prepared.profileKey))throw Object.assign(
    new Error('The published workflow is not compatible with this rule data source.'),{status:409,code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
  if(prepared.profileKey==='ASP_RECONCILIATION'&&config.baselineVersionId!==prepared.versionId)throw Object.assign(
    new Error('Select the same published ASP template version as the approved pricing baseline.'),{status:409,code:'RULES_TASK_TEMPLATE_UNAVAILABLE'});
}
function batchLimits(profile){
  // Listing attempts are bounded to 20; leave capacity for corrections and
  // keep each listing assignment within one seller and source-account context.
  return ['LISTING_MANUAL','LISTING_BULK'].includes(profile)?{items:10,sellers:1}:{items:200,sellers:20};
}
module.exports={supported,blocked,profilesForSource,workflowMatrix,assertProfile,batchLimits};
