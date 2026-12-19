'use strict';

const XLSX = require('xlsx');
const { parseSheet, SheetFormatError } = require('../../services/saleCostSheetParser');
const { _internal } = require('../../services/saleCostImportService');

const SALE_HEADERS = [
  'No.', 'Seller Name', 'Item Name', 'Category', 'Brand', 'Type', 'Master SKU', 'ASIN Number', 'SKU Number',
  'HSN Number', 'MRP Price', 'Channel Price', 'Purchase Margin(%)', 'Purchase Cost', 'Purchase Tax(%)',
  'Purchase Tax Amt', 'Final Purchase Cost', 'Sale Margin(%)', 'Sale Cost', 'Sale Tax(%)', 'Sale Tax Amt',
  'Final Sale Cost', 'Warehouse Note',
];
const saleRow = (overrides = {}) => {
  const base = {
    'No.': 1, 'Seller Name': 'Acme Retail', 'Item Name': 'Cotton Kurta Yellow M', Category: 'Apparel', Brand: 'Mahek',
    Type: 'Kurta', 'Master SKU': 'SW.Mahek.Yellow.M', 'ASIN Number': 'b0gzw3hmch', 'SKU Number': 'MK-YL-M',
    'HSN Number': 61091000, 'MRP Price': 1999, 'Channel Price': '₹1,299.00', 'Purchase Margin(%)': 40,
    'Purchase Cost': 500, 'Purchase Tax(%)': 5, 'Purchase Tax Amt': 25, 'Final Purchase Cost': 525,
    'Sale Margin(%)': '22.5%', 'Sale Cost': 900, 'Sale Tax(%)': 5, 'Sale Tax Amt': 45, 'Final Sale Cost': 945,
    'Warehouse Note': 'rack 4',
  };
  return SALE_HEADERS.map(header => ({ ...base, ...overrides })[header] ?? '');
};

const PO_DF_HEADERS = [
  'Vendor', 'ASIN', 'EAN/UPC', 'Model #', 'Product Description', 'Replenishment Status',
  'Proposed Effective Date (dd/MM/yyyy)', 'Current Cost', 'Cost', 'Current Cost Currency', 'Cost Currency',
];

function workbookBuffer(sheets, bookType = 'xlsx') {
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return XLSX.write(workbook, { type: 'buffer', bookType });
}

describe('sale cost sheet', () => {
  test('maps the accounting columns, normalises values and keeps every cell in raw', () => {
    const parsed = parseSheet(workbookBuffer({ Sheet1: [SALE_HEADERS, saleRow()] }), 'SALE_COST');

    expect(parsed.headerRowNumber).toBe(1);
    expect(parsed.totalRows).toBe(1);
    expect(parsed.unmappedHeaders).toEqual(['Warehouse Note']);
    const [row] = parsed.rows;
    expect(row.rowNumber).toBe(2);
    expect(row.errors).toEqual([]);
    expect(row.data).toMatchObject({
      masterSku: 'SW.Mahek.Yellow.M', asinCode: 'B0GZW3HMCH', sellerSku: 'MK-YL-M', hsnCode: '61091000',
      mrpPrice: 1999, channelPrice: 1299, purchaseMarginPct: 40, finalPurchaseCost: 525,
      saleMarginPct: 22.5, finalSaleCost: 945,
    });
    expect(row.raw['Warehouse Note']).toBe('rack 4');
    expect(row.raw['Master SKU']).toBe('SW.Mahek.Yellow.M');
  });

  test('finds the header below title rows and skips blank rows', () => {
    const parsed = parseSheet(workbookBuffer({
      Export: [['Sale cost export'], [], SALE_HEADERS, saleRow(), [], saleRow({ 'Master SKU': 'SKU-2', 'ASIN Number': '' })],
    }), 'SALE_COST');

    expect(parsed.headerRowNumber).toBe(3);
    expect(parsed.rows.map(row => row.rowNumber)).toEqual([4, 6]);
    expect(parsed.rows[1].data.asinCode).toBeNull();
  });

  test('reports missing required fields and unreadable numbers as row errors', () => {
    const parsed = parseSheet(workbookBuffer({
      Sheet1: [SALE_HEADERS, saleRow({ 'Master SKU': '', 'Item Name': '', 'MRP Price': 'twelve' })],
    }), 'SALE_COST');

    expect(parsed.rows[0].errors.map(error => error.field).sort()).toEqual(['masterSku', 'mrpPrice', 'productName']);
  });

  test('warns, without rejecting the row, when final cost is not cost + tax', () => {
    const parsed = parseSheet(workbookBuffer({ Sheet1: [SALE_HEADERS, saleRow({ 'Final Sale Cost': 999 })] }), 'SALE_COST');

    expect(parsed.rows[0].errors).toEqual([]);
    expect(parsed.rows[0].warnings).toEqual([expect.objectContaining({ field: 'finalSaleCost' })]);
  });

  test('reads percent-formatted cells as percentages', () => {
    const sheet = XLSX.utils.aoa_to_sheet([SALE_HEADERS, saleRow()]);
    const column = SALE_HEADERS.indexOf('Sale Margin(%)');
    sheet[XLSX.utils.encode_cell({ r: 1, c: column })] = { t: 'n', v: 0.225, z: '0.00%' };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');

    const parsed = parseSheet(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'SALE_COST');
    expect(parsed.rows[0].data.saleMarginPct).toBe(22.5);
  });

  test('rejects a file that is not a sale cost sheet', () => {
    expect(() => parseSheet(workbookBuffer({ Sheet1: [['Foo', 'Bar'], [1, 2]] }), 'SALE_COST')).toThrow(SheetFormatError);
  });
});

describe('PO/DF cost sheet', () => {
  const instructions = [['Amazon cost sheet'], ['Fill in the Cost column'], []];
  const dataRow = (overrides = {}) => {
    const base = {
      Vendor: 'kr8ev', ASIN: 'B0GZW3HMCH', 'EAN/UPC': 8901234567890, 'Model #': 'SW.Mahek.Yellow.M',
      'Product Description': 'Cotton Kurta', 'Replenishment Status': 'Active',
      'Proposed Effective Date (dd/MM/yyyy)': '05/03/2026', 'Current Cost': 480.5, Cost: 512.25,
      'Current Cost Currency': 'INR', 'Cost Currency': 'inr',
    };
    return PO_DF_HEADERS.map(header => ({ ...base, ...overrides })[header] ?? '');
  };

  test('reads the "Cost" tab below the instruction rows', () => {
    const parsed = parseSheet(workbookBuffer({
      Instructions: [['Read me']],
      Cost: [...instructions, PO_DF_HEADERS, dataRow()],
    }), 'PO_DF_COST');

    expect(parsed.sheetName).toBe('Cost');
    expect(parsed.headerRowNumber).toBe(4);
    expect(parsed.rows[0].rowNumber).toBe(5);
    expect(parsed.rows[0].errors).toEqual([]);
    expect(parsed.rows[0].data).toMatchObject({
      vendorCode: 'KR8EV', asinCode: 'B0GZW3HMCH', externalId: '8901234567890',
      proposedEffectiveDate: '2026-03-05', currentCost: 480.5, costPrice: 512.25,
      currentCostCurrency: 'INR', costCurrency: 'INR',
    });
  });

  test('treats text dates as dd/MM/yyyy in CSV files too', () => {
    const csv = XLSX.write(
      (() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([PO_DF_HEADERS, dataRow()]), 'Cost'); return wb; })(),
      { type: 'buffer', bookType: 'csv' }
    );
    const parsed = parseSheet(csv, 'PO_DF_COST', { fileName: 'cost.csv' });

    expect(parsed.rows[0].errors).toEqual([]);
    expect(parsed.rows[0].data.proposedEffectiveDate).toBe('2026-03-05');
    expect(parsed.rows[0].data.costPrice).toBe(512.25);
  });

  test('reads real Excel date cells', () => {
    const sheet = XLSX.utils.aoa_to_sheet([PO_DF_HEADERS, dataRow()]);
    const column = PO_DF_HEADERS.indexOf('Proposed Effective Date (dd/MM/yyyy)');
    sheet[XLSX.utils.encode_cell({ r: 1, c: column })] = { t: 'n', v: 46086, z: 'dd/mm/yyyy' }; // 2026-03-05
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Cost');

    const parsed = parseSheet(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'PO_DF_COST');
    expect(parsed.rows[0].data.proposedEffectiveDate).toBe('2026-03-05');
  });

  test('requires vendor, ASIN and cost, and rejects impossible dates and currencies', () => {
    const parsed = parseSheet(workbookBuffer({
      Cost: [
        PO_DF_HEADERS,
        dataRow({ Vendor: '', ASIN: '', Cost: '' }),
        dataRow({ 'Proposed Effective Date (dd/MM/yyyy)': '31/02/2026', 'Cost Currency': 'RUPEES' }),
      ],
    }), 'PO_DF_COST');

    expect(parsed.rows[0].errors.map(error => error.field).sort()).toEqual(['asinCode', 'costPrice', 'vendorCode']);
    expect(parsed.rows[1].errors.map(error => error.field).sort()).toEqual(['costCurrency', 'proposedEffectiveDate']);
  });
});

describe('vendor resolution (PO vs DF)', () => {
  const registry = new Map([
    ['KR8EV', { PO: { Id: 'v1', CodeType: 'PO', IsActive: true }, DF: { Id: 'v2', CodeType: 'DF', IsActive: true } }],
    ['TOTOX', { PO: { Id: 'v3', CodeType: 'PO', IsActive: true } }],
    ['OLD01', { DF: { Id: 'v4', CodeType: 'DF', IsActive: false } }],
  ]);
  const { resolveVendor } = _internal;

  test('an explicit type must be registered and active for that type', () => {
    expect(resolveVendor(registry, 'KR8EV', 'DF').vendor.Id).toBe('v2');
    expect(resolveVendor(registry, 'TOTOX', 'DF').error).toBe('Vendor code TOTOX not registered for DF type');
    expect(resolveVendor(registry, 'OLD01', 'DF').error).toMatch(/inactive/);
  });

  test('AUTO uses the single registered type and refuses to guess between PO and DF', () => {
    expect(resolveVendor(registry, 'TOTOX', 'AUTO').vendor.Id).toBe('v3');
    expect(resolveVendor(registry, 'KR8EV', 'AUTO').error).toMatch(/both PO and DF/);
    expect(resolveVendor(registry, 'NOPE1', 'AUTO').error).toMatch(/not registered/);
  });
});

describe('duplicates within one file', () => {
  test('the last row for a key is kept and earlier ones are flagged', () => {
    const rows = [
      { rowNumber: 2, key: 'a', warnings: [] },
      { rowNumber: 3, key: 'b', warnings: [] },
      { rowNumber: 4, key: 'a', warnings: [] },
    ];
    const { kept, duplicates } = _internal.dedupeLastWins(rows, row => row.key, 'key');

    expect(kept.map(row => row.rowNumber)).toEqual([3, 4]);
    expect(duplicates).toBe(1);
    expect(rows[0].warnings[0].message).toMatch(/row 4/);
  });
});
