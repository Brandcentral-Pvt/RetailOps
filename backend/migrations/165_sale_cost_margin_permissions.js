'use strict';

/**
 * 165 — Register the Sale Cost Margin & PO/DF Cost permissions.
 *
 * roleController's defaultPermissions lists these, but that list is only
 * applied by migration 016, which has already run on existing databases and
 * replaces every role's mapping when re-run. This migration is additive:
 *
 * - inserts the missing permission rows (existing ids are preserved);
 * - grants them to the full-access admin roles only, which by design carry
 *   every permission (see 017). No other role's access is changed here;
 *   grant the module to further roles from Roles & Permissions.
 */

const PERMISSIONS = [
  ['sale_cost_margin_view', 'Sale Cost Margin: View', 'View sale cost, margin, and profitability data', 'Sale Cost Margin', 'view'],
  ['sale_cost_margin_import', 'Sale Cost Margin: Import', 'Upload sale cost sheets (accounting panel)', 'Sale Cost Margin', 'import'],
  ['sale_cost_margin_export', 'Sale Cost Margin: Export', 'Export sale cost margin data', 'Sale Cost Margin', 'export'],
  ['sale_cost_margin_delete', 'Sale Cost Margin: Delete', 'Delete sale cost records', 'Sale Cost Margin', 'delete'],
  ['sale_cost_margin_manage_master_sku', 'Sale Cost Margin: Manage Master SKU', 'Create and manage Master SKU registry', 'Sale Cost Margin', 'manage'],
  ['po_df_cost_view', 'PO/DF Cost: View', 'View PO and DF cost data from Amazon', 'PO/DF Cost', 'view'],
  ['po_df_cost_import', 'PO/DF Cost: Import', 'Upload PO/DF cost sheets (Amazon cost sheet)', 'PO/DF Cost', 'import'],
  ['po_df_cost_export', 'PO/DF Cost: Export', 'Export PO/DF cost data', 'PO/DF Cost', 'export'],
  ['po_df_cost_delete', 'PO/DF Cost: Delete', 'Delete PO/DF cost records', 'PO/DF Cost', 'delete'],
  ['po_df_cost_manage_vendor_codes', 'PO/DF Cost: Manage Vendor Codes', 'Manage vendor PO/DF code registry', 'PO/DF Cost', 'manage'],
  ['sale_cost_analytics_view', 'Sale Cost Analytics: View', 'View margin analysis, PO vs DF comparison, profitability dashboards', 'Sale Cost Margin', 'view'],
];

const literal = value => `N'${String(value).replace(/'/g, "''")}'`;

module.exports = {
  PERMISSIONS,
  up: async (pool) => {
    const values = PERMISSIONS.map(row => `(${row.map(literal).join(', ')})`).join(',\n        ');
    const result = await pool.request().query(`
      SET XACT_ABORT ON;
      BEGIN TRANSACTION;

      DECLARE @definitions TABLE (
        Name NVARCHAR(200) COLLATE DATABASE_DEFAULT PRIMARY KEY,
        DisplayName NVARCHAR(400), Description NVARCHAR(MAX),
        Category NVARCHAR(100), Action NVARCHAR(100)
      );
      INSERT @definitions (Name, DisplayName, Description, Category, Action) VALUES
        ${values};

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
      DECLARE @granted INT = @@ROWCOUNT;

      COMMIT TRANSACTION;
      SELECT @registered AS registered, @granted AS granted;
    `);
    const { registered, granted } = result.recordset[0];
    console.log(`  ✓ Sale Cost Margin permissions: ${registered} registered, ${granted} admin grants added`);
    return { registered, granted };
  },
};
