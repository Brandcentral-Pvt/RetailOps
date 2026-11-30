'use strict';

const security = require('./sellerSecurity');
const normalize = value => String(value).toLowerCase().trim().replace(/[^a-z0-9]/g, '');
const DATE_HEADERS = ['Release Date', 'Released Date', 'Realeased date', 'Launch Date', 'Created Date', 'Date', 'First Available'];
const DATE_KEYS = new Set(DATE_HEADERS.map(normalize));
const IDENTIFIER_HEADERS = ['asin', 'article', 'code', 'jiocode', 'sku', 'productid', 'identifier', 'itemcode', 'style'];

function getCatalogDateValue(row, aliases = DATE_HEADERS) {
  const keys = Object.keys(row || {});
  for (const alias of aliases) {
    const key = keys.find(candidate => normalize(candidate) === normalize(alias));
    const value = key === undefined ? undefined : row[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return null;
}

function projectRows(XLSX, sheet, { range, date1904 }) {
  const options = { defval: '', ...(range === undefined ? {} : { range }) };
  // Keep formatted text for identities and SKUs, including numeric cells whose
  // number format supplies leading zeros. Dates alone need their raw values.
  const rows = XLSX.utils.sheet_to_json(sheet, { ...options, raw: false });
  if (!rows.length) return rows;
  const dateColumns = Object.keys(rows[0]).filter(column => DATE_KEYS.has(normalize(column)));
  if (!dateColumns.length) return rows;
  const rawRows = XLSX.utils.sheet_to_json(sheet, { ...options, raw: true });
  const bySourceRow = new Map(rawRows.filter(row => Number.isInteger(row.__rowNum__)).map(row => [row.__rowNum__, row]));
  rows.forEach((row, index) => {
    const raw = Number.isInteger(row.__rowNum__) ? bySourceRow.get(row.__rowNum__) : rawRows[index];
    if (!raw) return;
    for (const column of dateColumns) {
      const value = raw[column];
      // Numeric Excel dates avoid timezone inference and keep the fictitious
      // 1900-02-29 serial (60) visible to the strict calendar validator.
      // 1904 workbooks use a different origin; zero is 1904-01-01 there.
      if (typeof value === 'number') row[column] = date1904 && value >= 0 ? value + 1462 : value;
      else if (value instanceof Date) row[column] = value;
    }
  });
  return rows;
}

function readCatalogRows(XLSX, filePath, { discoverHeaders = false } = {}) {
  let workbook;
  try {
    // raw prevents CSV text such as 2026-02-31 or 000123 from being silently
    // coerced before validation. Numeric dates in actual XLSX files remain
    // serials so their calendar day does not depend on the server timezone.
    workbook = XLSX.readFile(filePath, { raw: true, cellDates: false });
  } catch {
    throw security.invalid('The catalog file could not be read. Upload a valid CSV or Excel file.');
  }
  const date1904 = workbook.Workbook?.WBProps?.date1904 === true || workbook.Workbook?.WBProps?.date1904 === 1;
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    let rows = projectRows(XLSX, sheet, { date1904 });
    if (!rows.length) continue;
    if (discoverHeaders && !Object.keys(rows[0]).some(key => IDENTIFIER_HEADERS.some(expected => normalize(key).includes(expected)))) {
      const rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
      const header = rawRows.slice(0, 30).findIndex(row => Array.isArray(row) && row.some(cell => typeof cell === 'string' && IDENTIFIER_HEADERS.some(expected => normalize(cell).includes(expected))));
      if (header !== -1) rows = projectRows(XLSX, sheet, { range: header, date1904 });
    }
    if (rows.length) return rows;
  }
  return [];
}

module.exports = { readCatalogRows, getCatalogDateValue };
