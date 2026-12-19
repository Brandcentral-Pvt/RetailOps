export const SALE_COST_SHEET_COLUMNS = {
  // Core identifiers
  MASTER_SKU: 'Master SKU',
  ASIN_NUMBER: 'ASIN Number',
  MRP_PRICE: 'MRP Price',
  CHANNEL_PRICE: 'Channel Price',

  // Purchase side
  PURCHASE_MARGIN_PERCENT: 'Purchase Margin %',
  PURCHASE_COST: 'Purchase Cost',
  PURCHASE_TAX_PERCENT: 'Purchase Tax %',
  PURCHASE_TAX_AMOUNT: 'Purchase Tax Amount',
  PURCHASE_LANDED_COST: 'Purchase Landed Cost',

  // Sale side
  SALE_MARGIN_PERCENT: 'Sale Margin %',
  SALE_COST: 'Sale Cost',
  SALE_TAX_PERCENT: 'Sale Tax %',
  SALE_TAX_AMOUNT: 'Sale Tax Amount',
  SALE_LANDED_COST: 'Sale Landed Cost',
};

export const SALE_COST_SHEET_REQUIRED_COLUMNS = [
  'Master SKU',
  'ASIN Number',
];

export const PO_DF_COST_SHEET_COLUMNS = {
  VENDOR: 'Vendor',
  ASIN: 'ASIN',
  EAN_UPC: 'EAN/UPC',
  MODEL_NUMBER: 'Model #',
  COST: 'Cost',
  PROPOSED_EFFECTIVE_DATE: 'Proposed Effective Date',
};

export const PO_DF_COST_SHEET_REQUIRED_COLUMNS = [
  'Vendor',
  'ASIN',
  'Cost',
];

export const CODE_TYPES = {
  PO: 'PO',
  DF: 'DF',
};

export const VENDOR_CODE_TYPES = ['PO', 'DF'];

export const UPLOAD_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

export const SALE_COST_UPLOAD_TYPES = {
  SALE_COST: 'sale_cost',
  PO_DF_COST: 'po_df_cost',
};

export const PAGE_SIZES = [25, 50, 100, 200];
export const DEFAULT_PAGE_SIZE = 50;

export const SORT_ORDERS = {
  ASC: 'asc',
  DESC: 'desc',
};

export const MARGIN_THRESHOLDS = {
  LOW: 10,
  MEDIUM: 25,
  HIGH: 40,
};

export const TABS = {
  MASTER_SKU: 'master-sku',
  VENDOR_CODES: 'vendor-codes',
  SALE_COST: 'sale-cost',
  PO_DF_COST: 'po-df-cost',
  ANALYTICS: 'analytics',
};

export const TABS_CONFIG = [
  { key: TABS.MASTER_SKU, label: 'Master SKU', icon: 'Package2' },
  { key: TABS.VENDOR_CODES, label: 'Vendor Codes', icon: 'Key' },
  { key: TABS.SALE_COST, label: 'Sale Cost', icon: 'DollarSign' },
  { key: TABS.PO_DF_COST, label: 'PO/DF Cost', icon: 'Truck' },
  { key: TABS.ANALYTICS, label: 'Analytics', icon: 'BarChart3' },
];

export const EXPORT_FORMATS = [
  { value: 'xlsx', label: 'Excel (.xlsx)' },
  { value: 'csv', label: 'CSV (.csv)' },
];

export const DATE_FORMAT = 'YYYY-MM-DD';
export const DATETIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';

export const PREVIEW_ROW_LIMIT = 100;