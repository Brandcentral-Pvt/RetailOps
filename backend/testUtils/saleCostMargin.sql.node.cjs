'use strict';
// SQL Server integration test for the Sale Cost Margin & PO/DF Cost module.
// Runs against a throwaway database:
//   GMS_SQLSERVER_SMOKE=1 GMS_TEST_SQLSERVER_PASSWORD=... node --test testUtils/saleCostMargin.sql.node.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');

// Audit logging writes to the application database; keep it out of the test.
require('../services/SystemLogService').log = async () => {};

const importService = require('../services/saleCostImportService');
const saleCostService = require('../services/saleCostMarginService');
const poDfService = require('../services/poDfCostService');
const masterSkuService = require('../services/masterSkuService');
const vendorCodeService = require('../services/vendorCodeService');

const SALE_HEADERS = [
  'No.', 'Seller Name', 'Item Name', 'Category', 'Brand', 'Type', 'Master SKU', 'ASIN Number', 'SKU Number', 'HSN Number',
  'MRP Price', 'Channel Price', 'Purchase Margin(%)', 'Purchase Cost', 'Purchase Tax(%)', 'Purchase Tax Amt',
  'Final Purchase Cost', 'Sale Margin(%)', 'Sale Cost', 'Sale Tax(%)', 'Sale Tax Amt', 'Final Sale Cost', 'Rack',
];
const saleRow = (masterSku, asin, channelPrice, extra = {}) => {
  const base = {
    'Seller Name': 'Acme', 'Item Name': `Item ${masterSku}`, Category: 'Apparel', Brand: 'Mahek', Type: 'Kurta',
    'Master SKU': masterSku, 'ASIN Number': asin, 'SKU Number': `SKU-${masterSku}`, 'HSN Number': 61091000,
    'MRP Price': 1999, 'Channel Price': channelPrice, 'Purchase Margin(%)': 40, 'Purchase Cost': 500,
    'Purchase Tax(%)': 5, 'Purchase Tax Amt': 25, 'Final Purchase Cost': 525, 'Sale Margin(%)': 22.5,
    'Sale Cost': 900, 'Sale Tax(%)': 5, 'Sale Tax Amt': 45, 'Final Sale Cost': 945, Rack: 'R4', ...extra,
  };
  return SALE_HEADERS.map(header => base[header] ?? '');
};
const PO_DF_HEADERS = [
  'Vendor', 'ASIN', 'EAN/UPC', 'Model #', 'Product Description', 'Replenishment Status',
  'Proposed Effective Date (dd/MM/yyyy)', 'Current Cost', 'Cost', 'Current Cost Currency', 'Cost Currency',
];
const costRow = (vendor, asin, cost) => [vendor, asin, 8901234567890, 'M-1', 'Cotton Kurta', 'Active', '05/03/2026', cost - 10, cost, 'INR', 'INR'];

test('sale cost margin module against SQL Server', { skip: process.env.GMS_SQLSERVER_SMOKE !== '1', timeout: 300000 }, async () => {
  const sql = require('mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.GMS_TEST_SQLSERVER_PASSWORD,
    options: { trustServerCertificate: true, encrypt: false }, requestTimeout: 120000,
  };
  const database = `SaleCostMargin_${Date.now()}`;
  let admin; let pool; let dir;

  const writeSheet = async (name, sheets) => {
    const workbook = XLSX.utils.book_new();
    for (const [sheetName, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
    const filePath = path.join(dir, name);
    XLSX.writeFile(workbook, filePath);
    return { filePath, fileName: name };
  };
  const scalar = async query => Object.values((await pool.request().query(query)).recordset[0])[0];

  admin = await new sql.ConnectionPool(config).connect();
  try {
    await admin.request().query(`CREATE DATABASE [${database}]`);
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sale-cost-test-'));

    await pool.request().batch('CREATE FUNCTION dbo.GetEnvDate() RETURNS DATETIME2 AS BEGIN RETURN SYSDATETIME() END');
    await pool.request().query(`
      CREATE TABLE dbo.Users (Id VARCHAR(50) PRIMARY KEY, Email NVARCHAR(255));
      INSERT dbo.Users VALUES ('u1', 'one@example.com'), ('u2', 'two@example.com');
      CREATE TABLE dbo.Asins (Id VARCHAR(24) PRIMARY KEY, AsinCode VARCHAR(50) NOT NULL, SellerId VARCHAR(50) NOT NULL, Title NVARCHAR(MAX));
      CREATE UNIQUE INDEX UX_Asins_AsinCode_Seller ON dbo.Asins (AsinCode, SellerId);
      -- The same ASIN listed by two sellers, as in the live catalog.
      INSERT dbo.Asins VALUES ('a1', 'B000000001', 's1', N'Kurta Yellow'), ('a2', 'B000000001', 's2', N'Kurta Yellow (s2)'),
                              ('a3', 'B000000002', 's1', N'Kurta Red'), ('a4', 'B000000003', 's1', N'Kurta Blue');
      CREATE TABLE dbo.Sellers (Id VARCHAR(50) PRIMARY KEY, Name NVARCHAR(255), SellerId NVARCHAR(100), Marketplace NVARCHAR(50), IsActive BIT NOT NULL DEFAULT 1);
      CREATE TABLE dbo.Roles (Id VARCHAR(50) PRIMARY KEY, Name NVARCHAR(100));
      INSERT dbo.Roles VALUES ('role-super-admin', 'super_admin'), ('role-admin', 'admin'), ('role-brand-manager', 'brand_manager');
      CREATE TABLE dbo.Permissions (Id VARCHAR(50) PRIMARY KEY, Name NVARCHAR(200) NOT NULL, DisplayName NVARCHAR(400) NOT NULL,
        Description NVARCHAR(MAX), Category NVARCHAR(100) NOT NULL, Action NVARCHAR(100) NOT NULL, CreatedAt DATETIME2 NOT NULL);
      CREATE TABLE dbo.RolePermissions (RoleId VARCHAR(50) NOT NULL, PermissionId VARCHAR(50) NOT NULL, PRIMARY KEY (RoleId, PermissionId));
    `);

    /* ---- migrations: the FK-free 164 applies, 165/166 are additive and repeatable ---- */
    await require('../migrations/164_sale_cost_margin_module').up(pool);
    await require('../migrations/167_seller_po_df_warehouse_codes').up(pool);
    await require('../migrations/167_seller_po_df_warehouse_codes').up(pool);
    for (const column of ['PoCode', 'DfCode', 'WarehouseCode']) assert.equal(await scalar(`SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Sellers') AND name = '${column}'`), 1);
    await pool.request().query("INSERT dbo.Sellers (Id,Name,SellerId,Marketplace,IsActive,PoCode,DfCode,WarehouseCode) VALUES ('seller-codes','Codes Seller','s3','amazon.in',1,'SELPO, SELPO2','SELDF','WH1')");
    assert.deepEqual(await saleCostService.listSellerCodes(pool), [{ id: 'seller-codes', name: 'Codes Seller', sellerId: 's3', marketplace: 'amazon.in', poCode: 'SELPO, SELPO2', dfCode: 'SELDF', warehouseCode: 'WH1', isActive: true }]);
    await require('../migrations/166_sale_cost_margin_raw_rows').up(pool);
    await require('../migrations/166_sale_cost_margin_raw_rows').up(pool);
    const permissions = require('../migrations/165_sale_cost_margin_permissions');
    assert.deepEqual(await permissions.up(pool), { registered: 11, granted: 22 });
    assert.deepEqual(await permissions.up(pool), { registered: 0, granted: 0 });
    assert.equal(await scalar("SELECT COUNT(*) FROM dbo.RolePermissions WHERE RoleId = 'role-brand-manager'"), 0);

    /* ---- vendor registry ---- */
    await vendorCodeService.createVendorCode({ vendorCode: 'kr8ev', vendorName: 'KR8 PO', codeType: 'PO' }, 'u1', pool);
    await vendorCodeService.createVendorCode({ vendorCode: 'KR8EV', vendorName: 'KR8 DF', codeType: 'DF' }, 'u1', pool);
    const totox = await vendorCodeService.createVendorCode({ vendorCode: 'TOTOX', codeType: 'PO' }, 'u1', pool);
    await assert.rejects(() => vendorCodeService.createVendorCode({ vendorCode: 'TOTOX', codeType: 'PO' }, 'u1', pool), { status: 409 });
    await assert.rejects(() => vendorCodeService.createVendorCode({ vendorCode: 'X', codeType: 'ZZ' }, 'u1', pool), { status: 400 });
    assert.equal(totox.vendorCode, 'TOTOX');
    assert.equal((await vendorCodeService.listVendorCodes({ codeType: 'PO' }, pool)).pagination.total, 2);

    /* ---- sale cost: preview stores nothing but the staged batch ---- */
    const saleFile = await writeSheet('sale-cost.xlsx', {
      Sheet1: [
        ['Accounting export'], [],
        SALE_HEADERS,
        saleRow('MSKU-1', 'B000000001', 1100),          // superseded by the last row
        saleRow('MSKU-2', 'B000000002', 1200),
        saleRow('MSKU-3', '', 1300),                    // no ASIN is allowed
        saleRow('MSKU-4', 'B0NOTINCAT', 1400),          // unknown ASIN -> rejected
        saleRow('', 'B000000002', 1500),                // no Master SKU -> rejected
        saleRow('msku-1', 'B000000001', 1150),          // same key as row 4, last one wins
      ],
    });
    const preview = await importService.previewSaleCostSheet({ ...saleFile, userId: 'u1' }, pool);
    assert.equal(preview.headerRowNumber, 3);
    assert.deepEqual(preview.unmappedHeaders, ['Rack']);
    assert.deepEqual(
      { ...preview.preview, errors: undefined, warnings: undefined, sampleValidRows: undefined },
      { totalRows: 6, validRows: 3, invalidRows: 2, duplicateRows: 1, errorCount: 2, warningCount: 1,
        newMasterSkus: 3, existingMasterSkus: 0, errors: undefined, warnings: undefined, sampleValidRows: undefined }
    );
    assert.deepEqual(preview.preview.errors.map(e => [e.row, e.field]), [[7, 'asinCode'], [8, 'masterSku']]);
    assert.match(preview.preview.errors[0].message, /ASIN B0NOTINCAT not found in catalog/);
    assert.equal(await scalar('SELECT COUNT(*) FROM dbo.SaleCostData'), 0);
    assert.equal(await scalar('SELECT COUNT(*) FROM dbo.MasterSkus'), 0);

    /* ---- confirm: only the uploader, only once, all valid rows ---- */
    await assert.rejects(() => importService.confirmSaleCostImport({ batchId: preview.batchId, userId: 'u2' }, pool), { status: 403 });
    await assert.rejects(() => importService.confirmPoDfCostImport({ batchId: preview.batchId, userId: 'u1' }, pool), { status: 404 });
    const confirmed = await importService.confirmSaleCostImport({ batchId: preview.batchId, userId: 'u1' }, pool);
    assert.deepEqual(confirmed, {
      batchId: preview.batchId, processed: 3, skipped: 3, masterSkusCreated: 3, masterSkusUpdated: 0,
      saleCostRecordsCreated: 3, saleCostRecordsUpdated: 0,
    });
    await assert.rejects(() => importService.confirmSaleCostImport({ batchId: preview.batchId, userId: 'u1' }, pool), { status: 409 });
    const batch = await importService.getUploadBatch(preview.batchId, pool);
    assert.equal(batch.status, 'COMPLETED');
    assert.equal(batch.fileName, 'sale-cost.xlsx');
    assert.equal(batch.uploadedByEmail, 'one@example.com');
    assert.equal(batch.summary.processed, 3);
    assert.equal(batch.errors.length, 2);
    assert.equal(await scalar(`SELECT COUNT(*) FROM dbo.SaleCostUploadBatches WHERE Id = '${preview.batchId}' AND PreviewData LIKE '%"rows"%'`), 0);

    const stored = (await saleCostService.querySaleCostData({ sortBy: 'masterSku', sortOrder: 'asc' }, pool)).data;
    assert.deepEqual(stored.map(r => [r.masterSku, r.asinCode, r.channelPrice]), [['msku-1', 'B000000001', 1150], ['MSKU-2', 'B000000002', 1200], ['MSKU-3', null, 1300]]);
    assert.equal(stored[0].sourceRowNumber, 9);
    assert.equal(stored[0].hsnCode, '61091000');
    const detail = await saleCostService.getSaleCostById(stored[0].id, pool);
    assert.equal(detail.rawRow.Rack, 'R4'); // unmapped cells are kept

    /* ---- a later upload supersedes; history stays, "current" does not duplicate ---- */
    const saleFile2 = await writeSheet('sale-cost-2.xlsx', { Sheet1: [SALE_HEADERS, saleRow('MSKU-1', 'B000000001', 999, { Brand: 'Mahek Plus' }), saleRow('MSKU-5', 'B000000003', 700)] });
    const preview2 = await importService.previewSaleCostSheet({ ...saleFile2, userId: 'u1' }, pool);
    assert.equal(preview2.preview.newMasterSkus, 1);
    assert.equal(preview2.preview.existingMasterSkus, 1);
    const confirmed2 = await importService.confirmSaleCostImport({ batchId: preview2.batchId, userId: 'u1' }, pool);
    assert.deepEqual([confirmed2.processed, confirmed2.masterSkusCreated, confirmed2.masterSkusUpdated, confirmed2.saleCostRecordsCreated, confirmed2.saleCostRecordsUpdated], [2, 1, 1, 1, 1]);

    const current = await saleCostService.querySaleCostData({ sortBy: 'masterSku', sortOrder: 'asc' }, pool);
    assert.equal(current.pagination.total, 4);
    assert.equal(current.data[0].channelPrice, 999);
    assert.equal(current.data[0].brand, 'Mahek Plus');
    assert.equal((await saleCostService.querySaleCostData({ latestOnly: 'false' }, pool)).pagination.total, 5);
    assert.equal((await saleCostService.querySaleCostData({ batchId: preview.batchId }, pool)).pagination.total, 3);
    assert.equal((await saleCostService.querySaleCostData({ search: 'msku-5' }, pool)).pagination.total, 1);
    assert.equal((await saleCostService.querySaleCostData({ search: '%' }, pool)).pagination.total, 0); // wildcards are literal
    assert.equal((await importService.listUploadBatches({ batchType: 'SALE_COST' }, pool)).pagination.total, 2);

    /* ---- PO/DF: the vendor code decides PO vs DF ---- */
    const costFile = await writeSheet('amazon-cost.xlsx', {
      Notes: [['read me']],
      Cost: [['Amazon cost sheet'], ['instructions'], [], PO_DF_HEADERS,
        costRow('TOTOX', 'B000000001', 500), costRow('KR8EV', 'B000000002', 610), costRow('NOPE1', 'B000000001', 1), costRow('TOTOX', 'B0NOTINCAT', 1)],
    });
    const auto = await importService.previewPoDfCostSheet({ ...costFile, userId: 'u1', codeType: 'AUTO' }, pool);
    assert.equal(auto.sheetName, 'Cost');
    assert.equal(auto.headerRowNumber, 4);
    assert.deepEqual([auto.preview.validRows, auto.preview.invalidRows, auto.preview.poCount, auto.preview.dfCount], [1, 3, 1, 0]);
    assert.match(auto.preview.errors.find(e => e.row === 6).message, /registered for both PO and DF/);
    assert.match(auto.preview.errors.find(e => e.row === 7).message, /not registered/);
    assert.match(auto.preview.errors.find(e => e.row === 8).message, /not found in catalog/);
    assert.deepEqual(await importService.cancelPreview(auto.batchId, 'u1', pool), { cancelled: true });
    await assert.rejects(() => importService.confirmPoDfCostImport({ batchId: auto.batchId, userId: 'u1' }, pool), { status: 404 });

    const po = await importService.previewPoDfCostSheet({ ...costFile, userId: 'u1', codeType: 'PO' }, pool);
    assert.deepEqual([po.preview.validRows, po.preview.invalidRows, po.preview.poCount], [2, 2, 2]);
    assert.equal(po.preview.errors.find(e => e.row === 7).message, 'Vendor code NOPE1 not registered for PO type');
    const poDone = await importService.confirmPoDfCostImport({ batchId: po.batchId, userId: 'u1' }, pool);
    assert.deepEqual([poDone.processed, poDone.poCount, poDone.dfCount, poDone.poDfRecordsCreated], [2, 2, 0, 2]);

    const dfFile = await writeSheet('amazon-cost-df.xlsx', { Cost: [PO_DF_HEADERS, costRow('KR8EV', 'B000000002', 655.5), costRow('KR8EV', 'B000000003', 300)] });
    const df = await importService.previewPoDfCostSheet({ ...dfFile, userId: 'u1', codeType: 'DF' }, pool);
    await importService.confirmPoDfCostImport({ batchId: df.batchId, userId: 'u1' }, pool);

    // Same ASIN, one PO record and one DF record.
    const both = await poDfService.getPoDfForAsin('b000000002', pool);
    assert.equal(both.hasBoth, true);
    assert.deepEqual([both.po.length, both.df.length, both.poCost, both.dfCost, both.difference], [1, 1, 610, 655.5, 45.5]);
    assert.equal(both.po[0].proposedEffectiveDate.toISOString().slice(0, 10), '2026-03-05');
    assert.equal(both.po[0].externalId, '8901234567890');

    // The catalog has B000000001 twice (two sellers); the grid must not.
    const grid = await poDfService.queryPoDfCostData({ sortBy: 'costPrice', sortOrder: 'asc' }, pool);
    assert.equal(grid.pagination.total, 4);
    assert.deepEqual(grid.data.map(r => [r.asinCode, r.codeType, r.costPrice]), [['B000000003', 'DF', 300], ['B000000001', 'PO', 500], ['B000000002', 'PO', 610], ['B000000002', 'DF', 655.5]]);
    assert.equal(grid.data[1].asinTitle, 'Kurta Yellow');
    assert.equal((await poDfService.queryPoDfCostData({ codeType: 'df' }, pool)).pagination.total, 2);
    assert.equal((await poDfService.queryPoDfCostData({ vendorCode: 'totox' }, pool)).pagination.total, 1);
    assert.deepEqual(await poDfService.getAsinsWithBothPoAndDf(pool), [{ asinCode: 'B000000002', asinTitle: 'Kurta Red', poCount: 1, dfCount: 1 }]);

    const comparison = await poDfService.getPoDfComparison({}, pool);
    assert.equal(comparison.length, 3);
    assert.deepEqual([comparison[0].asinCode, comparison[0].poCost, comparison[0].dfCost, comparison[0].difference, Number(comparison[0].differencePct.toFixed(2))], ['B000000002', 610, 655.5, 45.5, 7.46]);
    assert.equal((await poDfService.getPoDfComparison({ onlyBoth: 'true' }, pool)).length, 1);
    assert.equal((await poDfService.getPoDfComparison({ asinCodes: ['b000000001'] }, pool)).length, 1);
    const poDfAnalytics = await poDfService.getPoDfAnalytics({}, pool);
    assert.deepEqual(poDfAnalytics.summary.map(s => [s.codeType, s.recordCount, s.uniqueAsins]), [['DF', 2, 2], ['PO', 2, 2]]);

    /* ---- analytics and the unified view ---- */
    const margin = await saleCostService.getMarginAnalysis({}, pool);
    assert.deepEqual([margin.summary.totalRecords, margin.summary.totalMasterSkus, margin.summary.totalAsins], [4, 4, 3]);
    assert.deepEqual(margin.marginDistribution, [{ marginBand: '20-30%', count: 4 }]);
    assert.equal(margin.byBrand.length, 2);
    const profitability = await saleCostService.getMasterSkuProfitability({}, pool);
    const msku2 = profitability.find(r => r.masterSku === 'MSKU-2');
    assert.deepEqual([profitability.length, msku2.asinCount, msku2.avgAsp, msku2.avgPoCost, msku2.avgDfCost], [4, 1, 1200, 610, 655.5]);

    const mapped = await saleCostService.getCompleteMappedView({}, pool);
    assert.equal(mapped.pagination.total, 4);
    const mappedRow = mapped.data.find(r => r.masterSku === 'MSKU-2');
    assert.deepEqual([mappedRow.asinCode, mappedRow.poVendorCode, mappedRow.poCostPrice, mappedRow.dfVendorCode, mappedRow.dfCostPrice, mappedRow.dfMinusPo], ['B000000002', 'KR8EV', 610, 'KR8EV', 655.5, 45.5]);
    assert.equal((await saleCostService.getCompleteMappedView({ asinCode: 'B000000001' }, pool)).pagination.total, 1);
    assert.equal((await saleCostService.getCompleteMappedView({ vendorCode: 'totox' }, pool)).pagination.total, 1);
    const mapping = await saleCostService.getMasterSkuMapping(mappedRow.masterSkuId, pool);
    assert.deepEqual(mapping.map(r => [r.asinCode, r.asinTitle, r.poCostPrice, r.dfCostPrice]), [['B000000002', 'Kurta Red', 610, 655.5]]);

    const exported = await saleCostService.exportSaleCostData({ brand: 'Mahek' }, pool);
    assert.equal(exported.length, 3);
    assert.equal(exported[0]['Master SKU'], 'MSKU-2');
    assert.equal((await poDfService.exportPoDfCostData({ codeType: 'PO' }, pool))[0]['Proposed Effective Date (dd/MM/yyyy)'], '05/03/2026');

    /* ---- edits and deletes ---- */
    const edited = await saleCostService.updateSaleCost(current.data[0].id, { finalPurchaseCost: 530.5, sellerName: 'Acme 2', saleMarginPct: 12.3456 }, pool);
    assert.deepEqual([edited.finalPurchaseCost, edited.sellerName, edited.saleMarginPct], [530.5, 'Acme 2', 12.3456]);
    await assert.rejects(() => saleCostService.updateSaleCost('missing', { mrpPrice: 1 }, pool), { status: 404 });
    const editedCost = await poDfService.updatePoDfCost(grid.data[0].id, { costPrice: 310.1234, costCurrency: 'USD', proposedEffectiveDate: '2026-04-01' }, pool);
    assert.deepEqual([editedCost.costPrice, editedCost.costCurrency, editedCost.proposedEffectiveDate.toISOString().slice(0, 10)], [310.1234, 'USD', '2026-04-01']);

    const master = (await masterSkuService.listMasterSkus({ search: 'MSKU-3' }, pool)).data[0];
    assert.equal(master.asinCount, 0);
    await assert.rejects(() => masterSkuService.deleteMasterSku(master.id, 'u1', pool), { status: 409 });
    await assert.rejects(() => masterSkuService.createMasterSku({ masterSku: 'msku-3' }, 'u1', pool), { status: 409 });
    const manual = await masterSkuService.createMasterSku({ masterSku: ' NEW-1 ', brand: 'B', weight: 1.5, dimensions: { length: 10, lengthUnit: 'cm' } }, 'u1', pool);
    assert.deepEqual([manual.masterSku, manual.weight, manual.dimensions.length], ['NEW-1', 1.5, 10]);
    assert.equal((await masterSkuService.updateMasterSku(manual.id, { brand: '', category: 'C' }, 'u1', pool)).brand, null);
    await masterSkuService.deleteMasterSku(manual.id, 'u1', pool);
    await assert.rejects(() => vendorCodeService.deleteVendorCode(totox.id, 'u1', pool), { status: 409 });
    await saleCostService.deleteSaleCost(current.data[0].id, pool);
    await assert.rejects(() => saleCostService.deleteSaleCost(current.data[0].id, pool), { status: 404 });
    // With the newest row gone, the earlier upload is current again.
    assert.equal((await saleCostService.querySaleCostData({ masterSku: 'MSKU-1' }, pool)).data[0].channelPrice, 1150);

    /* ---- an inactive vendor code no longer accepts uploads ---- */
    await vendorCodeService.updateVendorCode(totox.id, { isActive: false }, 'u1', pool);
    const inactive = await importService.previewPoDfCostSheet({ ...costFile, userId: 'u1', codeType: 'PO' }, pool);
    assert.match(inactive.preview.errors.find(e => e.row === 5).message, /inactive/);

    /* ---- PO/DF codes defined on Sellers register themselves on confirm ---- */
    const sellerCostFile = await writeSheet('seller-codes-cost.xlsx', { Cost: [PO_DF_HEADERS, costRow('SELPO2', 'B000000001', 430), costRow('SELDF', 'B000000001', 440)] });
    const sellerPreview = await importService.previewPoDfCostSheet({ ...sellerCostFile, userId: 'u1', codeType: 'AUTO' }, pool);
    assert.deepEqual([sellerPreview.preview.validRows, sellerPreview.preview.poCount, sellerPreview.preview.dfCount], [2, 1, 1]);
    const sellerCostDone = await importService.confirmPoDfCostImport({ batchId: sellerPreview.batchId, userId: 'u1' }, pool);
    assert.deepEqual([sellerCostDone.processed, sellerCostDone.poCount, sellerCostDone.dfCount], [2, 1, 1]);
    assert.equal(await scalar("SELECT COUNT(*) FROM dbo.VendorCodes WHERE VendorCode IN ('SELPO2','SELDF')"), 2);
    assert.equal(await scalar("SELECT COUNT(*) FROM dbo.PoDfCostData p JOIN dbo.VendorCodes v ON v.Id = p.VendorCodeId WHERE v.VendorCode IN ('SELPO2','SELDF') AND p.AsinCode = 'B000000001'"), 2);

    /* ---- volume: 6000 rows in one upload ---- */
    await pool.request().query(`
      INSERT dbo.Asins (Id, AsinCode, SellerId, Title)
      SELECT CONCAT('bulk', n), CONCAT('B9', RIGHT(CONCAT('00000000', n), 8)), 's1', CONCAT(N'Bulk ', n)
      FROM (SELECT TOP 6000 ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b) numbers
    `);
    const bulkRows = Array.from({ length: 6000 }, (_, i) => saleRow(`BULK-${i + 1}`, `B9${String(i + 1).padStart(8, '0')}`, 100 + i));
    const bulkFile = await writeSheet('bulk.xlsx', { Sheet1: [SALE_HEADERS, ...bulkRows] });
    const started = Date.now();
    const bulkPreview = await importService.previewSaleCostSheet({ ...bulkFile, userId: 'u1' }, pool);
    assert.deepEqual([bulkPreview.preview.validRows, bulkPreview.preview.invalidRows], [6000, 0]);
    const bulkDone = await importService.confirmSaleCostImport({ batchId: bulkPreview.batchId, userId: 'u1' }, pool);
    assert.deepEqual([bulkDone.processed, bulkDone.masterSkusCreated, bulkDone.saleCostRecordsCreated], [6000, 6000, 6000]);
    console.log(`  6000-row sale cost upload: preview + confirm in ${Date.now() - started} ms`);
    assert.equal(await scalar(`SELECT COUNT(*) FROM dbo.SaleCostData WHERE UploadBatchId = '${bulkPreview.batchId}' AND RawRow IS NOT NULL`), 6000);
    const page = await saleCostService.querySaleCostData({ page: 2, limit: 100, sortBy: 'channelPrice', sortOrder: 'desc' }, pool);
    assert.deepEqual([page.data.length, page.pagination.totalPages], [100, 61]);

    /* ---- a failed import saves nothing ---- */
    const failing = await importService.previewSaleCostSheet({ ...saleFile2, userId: 'u1' }, pool);
    await pool.request().query('ALTER TABLE dbo.SaleCostData WITH NOCHECK ADD CONSTRAINT CK_Test_Fail CHECK (ChannelPrice <> 700)');
    const before = await scalar('SELECT COUNT(*) FROM dbo.SaleCostData');
    await assert.rejects(() => importService.confirmSaleCostImport({ batchId: failing.batchId, userId: 'u1' }, pool));
    assert.equal(await scalar('SELECT COUNT(*) FROM dbo.SaleCostData'), before);
    assert.equal((await importService.getUploadBatch(failing.batchId, pool)).status, 'FAILED');
  } finally {
    if (pool) await pool.close().catch(() => {});
    await admin.request().query(`IF DB_ID('${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`).catch(error => console.error('cleanup failed:', error.message));
    await admin.close().catch(() => {});
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});
