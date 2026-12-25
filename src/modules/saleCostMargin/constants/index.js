export const CODE_TYPES = { PO: 'PO', DF: 'DF' };

export const CODE_TYPE_OPTIONS = [
  { label: 'PO (Purchase Order)', value: CODE_TYPES.PO },
  { label: 'DF (Direct Fulfilment)', value: CODE_TYPES.DF },
];

/** How a PO/DF upload decides the type of each row. */
export const UPLOAD_CODE_TYPE_OPTIONS = [
  { label: 'Detect from vendor code', value: 'AUTO' },
  { label: 'This file is PO cost', value: CODE_TYPES.PO },
  { label: 'This file is DF cost', value: CODE_TYPES.DF },
];

export const CODE_TYPE_COLORS = { PO: 'blue', DF: 'purple' };

export const PERMISSIONS = {
  SALE_COST_VIEW: 'sale_cost_margin_view',
  SALE_COST_EDIT: 'sale_cost_margin_edit',
  SALE_COST_IMPORT: 'sale_cost_margin_import',
  SALE_COST_EXPORT: 'sale_cost_margin_export',
  SALE_COST_DELETE: 'sale_cost_margin_delete',

  MASTER_SKU_VIEW: 'master_sku_view',
  MANAGE_MASTER_SKU: 'sale_cost_margin_manage_master_sku',
  MASTER_SKU_IMPORT: 'master_sku_import',
  MASTER_SKU_EXPORT: 'master_sku_export',
  MASTER_SKU_DELETE: 'master_sku_delete',

  MARGINS_VIEW: 'margins_view',
  MARGINS_MANAGE: 'margins_manage',
  MARGINS_IMPORT: 'margins_import',
  MARGINS_DELETE: 'margins_delete',

  TAX_CONFIG_VIEW: 'tax_config_view',
  TAX_CONFIG_MANAGE: 'tax_config_manage',
  TAX_CONFIG_DELETE: 'tax_config_delete',

  PO_DF_VIEW: 'po_df_cost_view',
  PO_DF_EDIT: 'po_df_cost_edit',
  PO_DF_IMPORT: 'po_df_cost_import',
  PO_DF_EXPORT: 'po_df_cost_export',
  PO_DF_DELETE: 'po_df_cost_delete',

  VENDOR_CODES_VIEW: 'vendor_codes_view',
  MANAGE_VENDOR_CODES: 'po_df_cost_manage_vendor_codes',
  VENDOR_CODES_IMPORT: 'vendor_codes_import',
  VENDOR_CODES_EXPORT: 'vendor_codes_export',
  VENDOR_CODES_DELETE: 'vendor_codes_delete',

  ANALYTICS_VIEW: 'sale_cost_analytics_view',
  MAPPED_VIEW_VIEW: 'mapped_view_view',
  MAPPED_VIEW_EXPORT: 'mapped_view_export',
};

export const MODULE_PATH = '/sale-cost-margin';

export const TABS = {
  MASTER_SKU: 'master-sku',
  VENDOR_CODES: 'vendor-codes',
  MARGINS: 'margins',
  TAX_CONFIG: 'tax-config',
  SALE_COST: 'sale-cost',
  PO_DF_COST: 'po-df-cost',
  ANALYTICS: 'analytics',
};

export const TABS_CONFIG = [
  { key: TABS.MASTER_SKU, label: 'Master SKU' },
  { key: TABS.VENDOR_CODES, label: 'Vendor Codes' },
  { key: TABS.MARGINS, label: 'Margins' },
  { key: TABS.TAX_CONFIG, label: 'Tax Config' },
  { key: TABS.SALE_COST, label: 'Marketplace Cost' },
  { key: TABS.PO_DF_COST, label: 'PO/DF Cost' },
  { key: TABS.ANALYTICS, label: 'Analytics' },
];

export const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
export const DEFAULT_PAGE_SIZE = 50;

/** Column headers the importers recognise, shown in the upload dialogs. */
export const SALE_COST_SHEET_COLUMNS = {
  required: ['Master SKU', 'Item Name'],
  optional: [
    'ASIN Number', 'Seller Name', 'SKU Number', 'Category', 'Brand', 'Type', 'HSN Number', 'MRP Price', 'Channel Price',
    'Purchase Margin(%)', 'Purchase Cost', 'Purchase Tax(%)', 'Purchase Tax Amt', 'Final Purchase Cost',
    'Sale Margin(%)', 'Sale Cost', 'Sale Tax(%)', 'Sale Tax Amt', 'Final Sale Cost',
  ],
};

export const PO_DF_COST_SHEET_COLUMNS = {
  required: ['Vendor', 'ASIN', 'Cost'],
  optional: [
    'EAN/UPC', 'Model #', 'Product Description', 'Replenishment Status', 'Proposed Effective Date (dd/MM/yyyy)',
    'Current Cost', 'Current Cost Currency', 'Cost Currency',
  ],
};

export const VENDOR_CODE_SHEET_COLUMNS = {
  required: ['Vendor Code', 'Code Type'],
  optional: ['Vendor Name'],
};

export const BATCH_STATUS_COLORS = {
  PREVIEW: 'default', PROCESSING: 'processing', COMPLETED: 'success', PARTIAL: 'warning', FAILED: 'error',
};

export const MARGIN_STAGES = { PURCHASE: 'PURCHASE', SALE: 'SALE' };

export const MARGIN_METRICS = { RUPEE: 'RUPEE', PERCENT: 'PERCENT' };

export const MARGIN_METRIC_OPTIONS = [
  { label: '₹ Rupee', value: MARGIN_METRICS.RUPEE },
  { label: '% Percent', value: MARGIN_METRICS.PERCENT },
];

export const MARGIN_STATUS_COLORS = {
  DRAFT: 'gold',
  SUBMITTED: 'success',
};

export const MARGIN_STATUS_OPTIONS = [
  { label: 'Draft', value: 'DRAFT' },
  { label: 'Submitted', value: 'SUBMITTED' },
];

export const MARGIN_RULE_TYPES = { MANUAL: 'MANUAL', TP: 'TP' };

export const MARGIN_RULE_TYPE_OPTIONS = [
  { label: 'Manual (Price Slabs)', value: MARGIN_RULE_TYPES.MANUAL },
  { label: 'TP (From Cost Sheet)', value: MARGIN_RULE_TYPES.TP },
];

export const MARGIN_RULE_TYPE_COLORS = {
  MANUAL: 'default',
  TP: 'cyan',
};

export const MARGIN_TEMPLATE_COLUMNS = {
  required: ['Seller Name', 'Margin Stage (PURCHASE/SALE)', 'From Price', 'To Price', 'Metric (RUPEE/PERCENT)', 'Value'],
  optional: [],
};
