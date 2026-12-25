'use strict';

/**
 * 172 — Granular per-tab and per-operation RBAC permissions for the
 * Sale Cost Margin & PO/DF Cost module (strictly additive).
 *
 * Registers 19 new permissions under `Sale Cost Margin` / `PO/DF Cost`,
 * grants all of them to admin / super_admin roles, and backfills existing
 * roles from their legacy module permissions so no existing user loses access.
 * Admins can then toggle every tab and operation independently in Roles & Permissions.
 */

const NEW_PERMISSIONS = [
  ['master_sku_view', 'Master SKU: View', 'View Master SKU registry and ASIN mappings', 'Sale Cost Margin', 'view'],
  ['master_sku_import', 'Master SKU: Import', 'Bulk import Master SKUs from Excel/CSV', 'Sale Cost Margin', 'import'],
  ['master_sku_export', 'Master SKU: Export', 'Export Master SKU registry to Excel', 'Sale Cost Margin', 'export'],
  ['master_sku_delete', 'Master SKU: Delete', 'Delete Master SKU records', 'Sale Cost Margin', 'delete'],

  ['vendor_codes_view', 'Vendor Codes: View', 'View PO/DF vendor code registry', 'PO/DF Cost', 'view'],
  ['vendor_codes_import', 'Vendor Codes: Import', 'Bulk import vendor codes from Excel/CSV', 'PO/DF Cost', 'import'],
  ['vendor_codes_export', 'Vendor Codes: Export', 'Export vendor codes to Excel', 'PO/DF Cost', 'export'],
  ['vendor_codes_delete', 'Vendor Codes: Delete', 'Delete vendor code records', 'PO/DF Cost', 'delete'],

  ['margins_view', 'Margins: View', 'View seller-wise margin rules and slabs', 'Sale Cost Margin', 'view'],
  ['margins_manage', 'Margins: Manage', 'Create, edit, submit manual/TP margin rules', 'Sale Cost Margin', 'manage'],
  ['margins_import', 'Margins: Import', 'Download template and bulk import margin rules', 'Sale Cost Margin', 'import'],
  ['margins_delete', 'Margins: Delete', 'Delete seller margin rules', 'Sale Cost Margin', 'delete'],

  ['tax_config_view', 'Tax Config: View', 'View GST tax slab configuration', 'Sale Cost Margin', 'view'],
  ['tax_config_manage', 'Tax Config: Manage', 'Create and edit GST tax slabs', 'Sale Cost Margin', 'manage'],
  ['tax_config_delete', 'Tax Config: Delete', 'Delete GST tax slabs', 'Sale Cost Margin', 'delete'],

  ['sale_cost_margin_edit', 'Sale Cost Margin: Edit', 'Edit individual marketplace sale cost records', 'Sale Cost Margin', 'edit'],
  ['po_df_cost_edit', 'PO/DF Cost: Edit', 'Edit individual PO/DF cost records', 'PO/DF Cost', 'edit'],

  ['mapped_view_view', 'Complete Mapped View: View', 'View Complete Mapped View with live margin and GST calculations', 'Sale Cost Margin', 'view'],
  ['mapped_view_export', 'Complete Mapped View: Export', 'Export Complete Mapped View to Excel', 'Sale Cost Margin', 'export'],
];

// [legacyPermissionName, newPermissionName]
const BACKFILL_MAP = [
  ['sale_cost_margin_view', 'master_sku_view'],
  ['sale_cost_margin_view', 'margins_view'],
  ['sale_cost_margin_view', 'tax_config_view'],
  ['sale_cost_margin_import', 'sale_cost_margin_edit'],
  ['sale_cost_margin_import', 'margins_manage'],
  ['sale_cost_margin_import', 'margins_import'],
  ['sale_cost_margin_import', 'tax_config_manage'],
  ['sale_cost_margin_delete', 'margins_delete'],
  ['sale_cost_margin_delete', 'tax_config_delete'],
  ['sale_cost_margin_manage_master_sku', 'master_sku_view'],
  ['sale_cost_margin_manage_master_sku', 'master_sku_import'],
  ['sale_cost_margin_manage_master_sku', 'master_sku_delete'],
  ['sale_cost_margin_export', 'master_sku_export'],
  ['po_df_cost_view', 'vendor_codes_view'],
  ['po_df_cost_import', 'po_df_cost_edit'],
  ['po_df_cost_manage_vendor_codes', 'vendor_codes_view'],
  ['po_df_cost_manage_vendor_codes', 'vendor_codes_import'],
  ['po_df_cost_manage_vendor_codes', 'vendor_codes_delete'],
  ['po_df_cost_export', 'vendor_codes_export'],
  ['sale_cost_analytics_view', 'mapped_view_view'],
  ['sale_cost_analytics_view', 'mapped_view_export'],
];

const literal = value => `N'${String(value).replace(/'/g, "''")}'`;

module.exports = {
  NEW_PERMISSIONS,
  BACKFILL_MAP,
  up: async (pool) => {
    const defValues = NEW_PERMISSIONS.map(row => `(${row.map(literal).join(', ')})`).join(',\n        ');
    const mapValues = BACKFILL_MAP.map(row => `(${row.map(literal).join(', ')})`).join(',\n        ');

    const result = await pool.request().query(`
      SET XACT_ABORT ON;
      BEGIN TRANSACTION;

      DECLARE @definitions TABLE (
        Name NVARCHAR(200) COLLATE DATABASE_DEFAULT PRIMARY KEY,
        DisplayName NVARCHAR(400),
        Description NVARCHAR(MAX),
        Category NVARCHAR(100),
        Action NVARCHAR(100)
      );
      INSERT @definitions (Name, DisplayName, Description, Category, Action) VALUES
        ${defValues};

      INSERT dbo.Permissions (Id, Name, DisplayName, Description, Category, Action, CreatedAt)
      SELECT LOWER(LEFT(REPLACE(CONVERT(VARCHAR(36), NEWID()), '-', ''), 24)),
             d.Name, d.DisplayName, d.Description, d.Category, d.Action, dbo.GetEnvDate()
      FROM @definitions d
      WHERE NOT EXISTS (SELECT 1 FROM dbo.Permissions p WITH (UPDLOCK, HOLDLOCK) WHERE p.Name = d.Name);
      DECLARE @registered INT = @@ROWCOUNT;

      INSERT dbo.RolePermissions (RoleId, PermissionId)
      SELECT r.Id, p.Id
      FROM dbo.Roles r
      CROSS JOIN dbo.Permissions p
      JOIN @definitions d ON d.Name = p.Name
      WHERE (r.Id IN ('role-admin', 'role-super-admin') OR r.Name IN ('admin', 'super_admin'))
        AND NOT EXISTS (SELECT 1 FROM dbo.RolePermissions rp WHERE rp.RoleId = r.Id AND rp.PermissionId = p.Id);
      DECLARE @adminGranted INT = @@ROWCOUNT;

      DECLARE @backfill TABLE (
        OldName NVARCHAR(200) COLLATE DATABASE_DEFAULT,
        NewName NVARCHAR(200) COLLATE DATABASE_DEFAULT
      );
      INSERT @backfill (OldName, NewName) VALUES
        ${mapValues};

      INSERT dbo.RolePermissions (RoleId, PermissionId)
      SELECT DISTINCT rp.RoleId, newP.Id
      FROM dbo.RolePermissions rp
      JOIN dbo.Permissions oldP ON oldP.Id = rp.PermissionId
      JOIN @backfill b ON b.OldName = oldP.Name COLLATE DATABASE_DEFAULT
      JOIN dbo.Permissions newP ON newP.Name = b.NewName COLLATE DATABASE_DEFAULT
      WHERE NOT EXISTS (
        SELECT 1 FROM dbo.RolePermissions existing
        WHERE existing.RoleId = rp.RoleId AND existing.PermissionId = newP.Id
      );
      DECLARE @backfilled INT = @@ROWCOUNT;

      COMMIT TRANSACTION;
      SELECT @registered AS registered, @adminGranted AS adminGranted, @backfilled AS backfilled;
    `);

    const { registered, adminGranted, backfilled } = result.recordset[0];
    console.log(`  ✓ Granular Sale Cost RBAC: ${registered} registered, ${adminGranted} admin grants, ${backfilled} role backfills`);
    return { registered, adminGranted, backfilled };
  },
};
