## Summary

This PR introduces a completely independent new module for **Sale Cost Margin & DF PO Cost** in RetailOps.

## Features

### Backend
- **5 new database tables** via migration `164_sale_cost_margin_module.js`:
  - `MasterSkus` - Cross-marketplace product identifier registry
  - `VendorCodes` - PO/DF vendor code validation registry (VendorCode + CodeType unique)
  - `SaleCostData` - Accounting panel sheet data (MRP, ASP, margins, costs, taxes)
  - `PoDfCostData` - Amazon cost sheet data (supports same ASIN for PO and DF via CodeType)
  - `SaleCostUploadBatches` - Audit trail for all imports

- **6 new services**:
  - `masterSkuService.js` - CRUD + bulk upsert
  - `vendorCodeService.js` - CRUD + bulk import + filter by type
  - `saleCostImportService.js` - 2-step import (preview -> confirm)
  - `saleCostMarginService.js` - Analytics queries
  - `poDfCostService.js` - Analytics + critical `getPoDfForAsin()` returning both PO and DF
  - `saleCostMarginController.js` - 30+ REST endpoints with RBAC

- **12 new permissions** added to `roleController.js`:
  - `sale_cost_margin_view`, `sale_cost_margin_import`, `sale_cost_margin_export`, `sale_cost_margin_delete`, `sale_cost_margin_manage_master_sku`
  - `po_df_cost_view`, `po_df_cost_import`, `po_df_cost_export`, `po_df_cost_delete`, `po_df_cost_manage_vendor_codes`
  - `sale_cost_analytics_view`
  - Assigned to roles: admin, brand_manager, catalog_manager, listing_team

### Frontend
- **Complete React module** at `src/modules/saleCostMargin/`:
  - `MasterSkuPage` - Master SKU registry management
  - `VendorCodesPage` - Vendor PO/DF code management
  - `SaleCostPage` - **2-step upload wizard** (file -> preview/validate -> confirm import)
  - `PoDfCostPage` - **2-step upload wizard** + **ASIN detail modal** (PO vs DF side-by-side)
  - `AnalyticsPage` - Dashboard with Recharts (pie, bar, line charts) + performer tables

- **Navigation**: Added under "Intelligence" section with DollarSign icon

## Critical Design Decisions

1. **Same ASIN appears twice in Amazon sheet** - Handled via `CodeType` column (PO/DF) with composite index `IX_PoDfCostData_Asin_Type`
2. **Master SKU as primary identifier** - Cross-marketplace product mapping, separate from ASIN
3. **Two-step upload pattern** - Preview with validation errors -> Confirm import (like GMS/Ads)
4. **Store every cell** - All columns from both sheets persisted in database
5. **RBAC secured** - All endpoints protected with permission-based middleware

## Testing
- All backend files pass syntax check (`node --check`)
- All frontend module files pass syntax check
- Migration follows existing patterns with `tableExists` checks

