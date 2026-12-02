'use strict';

// Reviewed R0 source identities. This registry is metadata, never a template
// seed or authority to schedule/execute work. Names and owner hints grant no
// permissions. New profile renderers and source contracts remain phase-gated.
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}
const SOURCE = deepFreeze({
  "fileName": "BC_Daily_Ops_14_Master(Trainer).xlsx",
  "sha256": "fbf1dd7f5e74fc07c158912da1dfde91325eaf0ce7e4031d675bcd2ff441a444",
  "sheet": "Daily Operations Master"
});
const PROFILE_LIST = deepFreeze([
  {
    "profileKey": "TOP_ASIN_MONITORING",
    "sourceTaskId": "DLY-001",
    "variantKey": "",
    "name": "Top ASIN Performance Monitoring",
    "sourcePriority": "P1",
    "sourceRows": [
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17,
      18,
      19,
      20
    ],
    "sourceOwnerHints": [],
    "deliveryPhase": "R12",
    "requiredRendererKey": "TOP_ASIN_MONITORING_V1",
    "itemKinds": [
      "CATALOG_ITEM",
      "REPORT_SECTION",
      "CASE",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "BUY_BOX_RECOVERY",
    "sourceTaskId": "DLY-002",
    "variantKey": "",
    "name": "Buy Box Monitoring & Suppression Check",
    "sourcePriority": "P1",
    "sourceRows": [
      21,
      22,
      23,
      24,
      25,
      26
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R5",
    "requiredRendererKey": "BUY_BOX_V1",
    "itemKinds": [
      "CATALOG_ITEM",
      "CASE",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "ASP_RECONCILIATION",
    "sourceTaskId": "DLY-003",
    "variantKey": "",
    "name": "ASP Monitoring & Mismatch Check",
    "sourcePriority": "P2",
    "sourceRows": [
      27,
      28,
      29,
      30,
      31,
      32
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R7",
    "requiredRendererKey": "ASP_RECONCILIATION_V1",
    "itemKinds": [
      "PRICE_ROW",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "OOS_REPLENISHMENT",
    "sourceTaskId": "DLY-004",
    "variantKey": "",
    "name": "OOS Data Monitoring",
    "sourcePriority": "P1",
    "sourceRows": [
      33,
      34,
      35,
      36,
      37
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R6",
    "requiredRendererKey": "OOS_REPLENISHMENT_V1",
    "itemKinds": [
      "CATALOG_ITEM",
      "CASE",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "DF_ORDER_OPERATIONS",
    "sourceTaskId": "DLY-005",
    "variantKey": "",
    "name": "Order Management (DF)",
    "sourcePriority": "P1",
    "sourceRows": [
      38,
      39,
      40,
      41,
      42,
      43,
      44
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R9",
    "requiredRendererKey": "DF_ORDER_OPERATIONS_V1",
    "itemKinds": [
      "ORDER_SHIPMENT",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "PO_LIFECYCLE",
    "sourceTaskId": "DLY-006",
    "variantKey": "",
    "name": "PO Related Activities",
    "sourcePriority": "P3",
    "sourceRows": [
      45,
      46,
      47,
      48
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R10",
    "requiredRendererKey": "PO_LIFECYCLE_V1",
    "itemKinds": [
      "PO_LINE",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "SUPPORT_CASES",
    "sourceTaskId": "DLY-007",
    "variantKey": "",
    "name": "Ticket Raise & Follow-up",
    "sourcePriority": "P1",
    "sourceRows": [
      49,
      50,
      51,
      52,
      53,
      54
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R8",
    "requiredRendererKey": "SUPPORT_CASES_V1",
    "itemKinds": [
      "CASE",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "SELLER_COMMUNICATION",
    "sourceTaskId": "DLY-008",
    "variantKey": "",
    "name": "Seller Communication & Query Resolution",
    "sourcePriority": "P2",
    "sourceRows": [
      55,
      56,
      57,
      58
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R8",
    "requiredRendererKey": "SELLER_COMMUNICATION_V1",
    "itemKinds": [
      "COMMUNICATION",
      "CASE",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "MANAGEMENT_REQUEST",
    "sourceTaskId": "DLY-009",
    "variantKey": "",
    "name": "Priority Based Tasks",
    "sourcePriority": "P1",
    "sourceRows": [
      59,
      60,
      61,
      62,
      63,
      64,
      65,
      66
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R4",
    "requiredRendererKey": "MANAGEMENT_REQUEST_V1",
    "itemKinds": [
      "CATALOG_ITEM",
      "PRICE_ROW",
      "ORDER_SHIPMENT",
      "PO_LINE",
      "CASE",
      "COMMUNICATION",
      "CONTENT_CHANGE",
      "REPORT_SECTION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "LISTING_MANUAL",
    "sourceTaskId": "DLY-0010A",
    "variantKey": "",
    "name": "Catalogue & Listing Optimization (Manual Process)",
    "sourcePriority": "P4",
    "sourceRows": [
      67,
      68,
      69,
      70,
      71
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R11",
    "requiredRendererKey": "LISTING_CHANGE_V1",
    "itemKinds": [
      "CONTENT_CHANGE",
      "CATALOG_ITEM",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "GMS_ANALYSIS",
    "sourceTaskId": "DLY-0011",
    "variantKey": "",
    "name": "GMS Analyis",
    "sourcePriority": "P3",
    "sourceRows": [
      72,
      73,
      74
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R12",
    "requiredRendererKey": "PERFORMANCE_ANALYSIS_V1",
    "itemKinds": [
      "REPORT_SECTION",
      "CATALOG_ITEM",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "ADS_WALLET_REPORT",
    "sourceTaskId": "DLY-0012",
    "variantKey": "ADS_WALLET_REPORT",
    "name": "Daily Business Report (1)\nTL-SWAGAT",
    "sourcePriority": "P2",
    "sourceRows": [
      75,
      76,
      77,
      78,
      79,
      80
    ],
    "sourceOwnerHints": [
      "BM"
    ],
    "deliveryPhase": "R13",
    "requiredRendererKey": "BUSINESS_REPORT_V1",
    "itemKinds": [
      "REPORT_SECTION",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "GMS_DAILY_REPORT",
    "sourceTaskId": "DLY-0012",
    "variantKey": "GMS_DAILY_REPORT",
    "name": "Daily Business Report (2)\nTL-Chintan, Jay, Anjali",
    "sourcePriority": "P2",
    "sourceRows": [
      81,
      82,
      83,
      84,
      85,
      86,
      87
    ],
    "sourceOwnerHints": [],
    "deliveryPhase": "R13",
    "requiredRendererKey": "BUSINESS_REPORT_V1",
    "itemKinds": [
      "REPORT_SECTION",
      "COMMUNICATION",
      "ATTACHMENT"
    ],
    "executionReady": false
  },
  {
    "profileKey": "LISTING_BULK",
    "sourceTaskId": "DLY-0010B",
    "variantKey": "",
    "name": "Catalogue & Listing Optimization (Bulk Process)",
    "sourcePriority": "P2",
    "sourceRows": [
      88,
      89,
      90,
      91,
      92,
      93
    ],
    "sourceOwnerHints": [],
    "deliveryPhase": "R11",
    "requiredRendererKey": "LISTING_BATCH_V1",
    "itemKinds": [
      "CONTENT_CHANGE",
      "CATALOG_ITEM",
      "ATTACHMENT"
    ],
    "executionReady": false
  }
]);
const BY_KEY = new Map(PROFILE_LIST.map(item => [item.profileKey, item]));
const failure = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
function profiles() { return PROFILE_LIST; }
function profile(key) {
  if (typeof key !== 'string' || !BY_KEY.has(key)) {
    throw failure('TASKS_CONTRACT_INVALID', 'Select a registered task profile.');
  }
  return BY_KEY.get(key);
}
function resolveProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw failure('TASKS_CONTRACT_INVALID', 'Invalid profile identity properties.');
  }
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(descriptors).some(name => typeof name !== 'string' || !['profileKey', 'sourceTaskId', 'variantKey'].includes(name) ||
      !descriptors[name].enumerable || !Object.hasOwn(descriptors[name], 'value') || typeof descriptors[name].value !== 'string')) {
    throw failure('TASKS_CONTRACT_INVALID', 'Invalid profile identity properties.');
  }
  const { profileKey, sourceTaskId, variantKey } = input;
  if (!profileKey && !sourceTaskId) throw failure('TASKS_CONTRACT_INVALID', 'A profile key or canonical source identity is required.');
  if (sourceTaskId === 'DLY-0012' && !profileKey && !variantKey) throw failure('TASKS_PROFILE_AMBIGUOUS', 'The source task ID requires an explicit report variant.', 409);
  let candidates = profileKey !== undefined ? [profile(profileKey)] : PROFILE_LIST;
  if (sourceTaskId !== undefined) {
    if (typeof sourceTaskId !== 'string') throw failure('TASKS_CONTRACT_INVALID', 'Invalid source task ID.');
    candidates = candidates.filter(item => item.sourceTaskId === sourceTaskId);
  }
  if (variantKey !== undefined) {
    if (typeof variantKey !== 'string') throw failure('TASKS_CONTRACT_INVALID', 'Invalid source variant.');
    candidates = candidates.filter(item => item.variantKey === variantKey);
  }
  if (candidates.length > 1) throw failure('TASKS_PROFILE_AMBIGUOUS', 'The source task ID requires an explicit report variant.', 409);
  if (candidates.length !== 1) throw failure('TASKS_CONTRACT_INVALID', 'The supplied profile and source identity do not match. Resolve legacy aliases through the audited crosswalk.');
  return candidates[0];
}
module.exports = { SOURCE, PROFILE_LIST, profiles, profile, resolveProfile };
