'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const xlsxModule = require.resolve(process.env.ADS_TEST_XLSX_MODULE || 'xlsx');
const XLSX = require(xlsxModule);
const readerModule = require.resolve('../services/catalogFileReader');
const securityModule = require.resolve('../services/catalogImportSecurity');
const zones = ['UTC', 'Asia/Kolkata', 'America/Los_Angeles'];

function fixture(t, extension) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-catalog-reader-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, `catalog.${extension}`);
}

function decoded(filePath, options = {}) {
  // Each process parses the same physical file using its own local timezone.
  // Compare calendar fields because SQL stores this date without an offset.
  const script = `
    const [xlsxModule, readerModule, securityModule, filePath, options] = process.argv.slice(1);
    const { readCatalogRows, getCatalogDateValue } = require(readerModule);
    const { parseCatalogDate } = require(securityModule);
    const rows = readCatalogRows(require(xlsxModule), filePath, JSON.parse(options));
    process.stdout.write(JSON.stringify(rows.map(row => {
      let date = null, errorStatus = null;
      try {
        const parsed = parseCatalogDate(getCatalogDateValue(row));
        if (parsed) date = [parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()];
      } catch (error) { errorStatus = error.status; }
      return { ...row, sourceRow: row.__rowNum__ + 1, parsedDate: date, errorStatus };
    })));
  `;
  return zones.map(TZ => ({
    TZ,
    rows: JSON.parse(execFileSync(process.execPath, ['-e', script, xlsxModule, readerModule, securityModule, filePath, JSON.stringify(options)], {
      encoding: 'utf8', env: { ...process.env, TZ },
    })),
  }));
}

const serial = (year, month, day) => (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000;

test('real CSV decoding preserves ISO dates, invalid calendar input and leading-zero identities', t => {
  const filePath = fixture(t, 'csv');
  fs.writeFileSync(filePath, '\ufeffSeller ID,ASIN,SKU,Release Date\r\n'
    + '000123,B000000001,000045,2026-01-05\r\n'
    + '000123,B000000002,000046,2026-05-01\r\n'
    + '000123,B000000003,000047,2026-02-31\r\n'
    + '000123,B000000004,000048,2026-04-31\r\n'
    + '000123,B000000005,000049,01/05/2026\r\n');
  for (const { TZ, rows } of decoded(filePath)) {
    assert.equal(rows.length, 5, TZ);
    assert.deepEqual(rows.slice(0, 2).map(row => row.parsedDate), [[2026, 1, 5], [2026, 5, 1]], TZ);
    assert.equal(rows[0]['Seller ID'], '000123', TZ);
    assert.equal(rows[0].SKU, '000045', TZ);
    assert.equal(rows[2]['Release Date'], '2026-02-31', TZ);
    assert.equal(rows[3]['Release Date'], '2026-04-31', TZ);
    assert.deepEqual(rows.slice(2, 4).map(row => row.errorStatus), [400, 400], TZ);
    assert.deepEqual(rows[4].parsedDate, [2026, 5, 1], TZ);
    assert.deepEqual(rows.map(row => row.sourceRow), [2, 3, 4, 5, 6], TZ);
  }
});

test('real XLSX dates retain their calendar day and numeric SKU formatting in every server timezone', t => {
  const filePath = fixture(t, 'xlsx');
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Seller ID', 'ASIN', 'SKU', 'Release Date'],
    [123, 'B000000001', 45, serial(2026, 1, 5)],
    [123, 'B000000002', 46, serial(2026, 5, 1)],
    [123, 'B000000003', 47, 60],
    ['000123', 'B000000004', '000048', '2026-02-31'],
  ]);
  for (const row of [2, 3, 4]) {
    sheet[`A${row}`].z = '000000';
    sheet[`C${row}`].z = '000000';
    sheet[`D${row}`].z = 'm/d/yy';
  }
  XLSX.utils.book_append_sheet(workbook, sheet, 'Catalog');
  XLSX.writeFile(workbook, filePath);
  for (const { TZ, rows } of decoded(filePath)) {
    assert.deepEqual(rows.slice(0, 2).map(row => row.parsedDate), [[2026, 1, 5], [2026, 5, 1]], TZ);
    assert.equal(rows[0]['Seller ID'], '000123', TZ);
    assert.equal(rows[0].SKU, '000045', TZ);
    assert.equal(rows[0]['Release Date'], serial(2026, 1, 5), TZ);
    assert.equal(rows[2]['Release Date'], 60, TZ);
    assert.equal(rows[2].errorStatus, 400, TZ);
    assert.equal(rows[3]['Release Date'], '2026-02-31', TZ);
    assert.equal(rows[3].errorStatus, 400, TZ);
  }
});

test('real 1904-date-system workbooks convert their epoch without losing zero or leap days', t => {
  const filePath = fixture(t, 'xlsx');
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { WBProps: { date1904: true } };
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Seller ID', 'ASIN', 'SKU', 'Release Date'],
    ['000123', 'B000000001', '000045', 0],
    ['000123', 'B000000002', '000046', 59],
    ['000123', 'B000000003', '000047', 60],
  ]);
  for (const row of [2, 3, 4]) sheet[`D${row}`].z = 'm/d/yy';
  XLSX.utils.book_append_sheet(workbook, sheet, 'Catalog');
  XLSX.writeFile(workbook, filePath);
  for (const { TZ, rows } of decoded(filePath)) {
    assert.deepEqual(rows.map(row => row.parsedDate), [[1904, 1, 1], [1904, 2, 29], [1904, 3, 1]], TZ);
    assert.ok(rows.every(row => row.errorStatus === null), TZ);
  }
});

test('header discovery preserves physical source rows and raw dates below report preambles', t => {
  const filePath = fixture(t, 'csv');
  fs.writeFileSync(filePath, 'Catalog report\r\n\r\nSeller ID,ASIN,SKU,Launch Date\r\n000123,B000000001,000045,2026-01-05\r\n');
  for (const { TZ, rows } of decoded(filePath, { discoverHeaders: true })) {
    assert.equal(rows.length, 1, TZ);
    assert.equal(rows[0].sourceRow, 4, TZ);
    assert.equal(rows[0]['Launch Date'], '2026-01-05', TZ);
    assert.deepEqual(rows[0].parsedDate, [2026, 1, 5], TZ);
    assert.equal(rows[0].SKU, '000045', TZ);
  }
});
