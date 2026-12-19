'use strict';

const XLSX = require('xlsx');

/**
 * Sale Cost Margin sheet parser.
 *
 * Pure parsing and row-level validation for the two source sheets. Nothing in
 * here touches the database: catalog (ASIN) and vendor-code checks are applied
 * by saleCostImportService on top of the rows returned here.
 *
 * - Sale Cost sheet: accounting panel export, one row per Master SKU / ASIN.
 * - PO/DF Cost sheet: Amazon cost sheet ("Cost" tab), instruction rows above
 *   the column headers.
 *
 * The header row is located by content rather than by a fixed row number, so
 * exports with or without leading title/instruction rows both parse.
 */

const HEADER_SCAN_ROWS = 30;
const MAX_DATA_ROWS = 20000;
const CALC_TOLERANCE = 0.05;

const normalizeHeader = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

const text = (key, aliases, maxLength, extra = {}) => ({ key, aliases, type: 'text', maxLength, ...extra });
const money = (key, aliases, extra = {}) => ({ key, aliases, type: 'money', ...extra });
const percent = (key, aliases) => ({ key, aliases, type: 'percent' });

const SALE_COST_FIELDS = [
  text('sourceRowLabel', ['no', 'sno', 'srno', 'serialno'], 50),
  text('sellerName', ['sellername', 'seller'], 255),
  text('productName', ['itemname', 'productname', 'item', 'title'], 4000),
  text('category', ['category'], 255),
  text('brand', ['brand'], 255),
  text('type', ['type'], 100),
  text('masterSku', ['mastersku', 'masterskucode'], 255),
  text('asinCode', ['asinnumber', 'asin', 'asincode'], 50, { upper: true }),
  text('sellerSku', ['skunumber', 'sku', 'sellersku'], 100),
  text('hsnCode', ['hsnnumber', 'hsn', 'hsncode'], 50),
  text('color', ['itemcolor', 'color', 'colour'], 100),
  { key: 'weight', aliases: ['weight', 'itemweight'], type: 'number' },
  text('weightUnit', ['weightunit'], 20),
  { key: 'length', aliases: ['length'], type: 'number' },
  text('lengthUnit', ['lengthunit'], 20),
  { key: 'width', aliases: ['width'], type: 'number' },
  text('widthUnit', ['widthunit'], 20),
  { key: 'height', aliases: ['height'], type: 'number' },
  text('heightUnit', ['heightunit'], 20),
  money('mrpPrice', ['mrpprice', 'mrp']),
  money('channelPrice', ['channelprice', 'asp', 'sellingprice']),
  percent('purchaseMarginPct', ['purchasemargin', 'purchasemarginpct', 'purchasemarginpercent']),
  money('purchaseCost', ['purchasecost']),
  percent('purchaseTaxPct', ['purchasetax', 'purchasetaxpct', 'purchasetaxpercent']),
  money('purchaseTaxAmt', ['purchasetaxamt', 'purchasetaxamount']),
  money('finalPurchaseCost', ['finalpurchasecost', 'purchaselandedcost']),
  percent('saleMarginPct', ['salemargin', 'salemarginpct', 'salemarginpercent']),
  money('saleCost', ['salecost']),
  percent('saleTaxPct', ['saletax', 'saletaxpct', 'saletaxpercent']),
  money('saleTaxAmt', ['saletaxamt', 'saletaxamount']),
  money('finalSaleCost', ['finalsalecost', 'salelandedcost']),
];

const PO_DF_FIELDS = [
  text('vendorCode', ['vendor', 'vendorcode'], 50, { upper: true }),
  text('asinCode', ['asin', 'asincode', 'asinnumber'], 50, { upper: true }),
  text('externalId', ['eanupc', 'ean', 'upc', 'externalid'], 100),
  text('modelNumber', ['model', 'modelnumber', 'modelno'], 100),
  text('productDescription', ['productdescription', 'description', 'title'], 4000),
  text('replenishmentStatus', ['replenishmentstatus'], 100),
  { key: 'proposedEffectiveDate', aliases: ['proposedeffectivedateddmmyyyy', 'proposedeffectivedate', 'effectivedate'], type: 'date' },
  money('currentCost', ['currentcost'], { scale: 4 }),
  money('costPrice', ['cost', 'costprice', 'newcost', 'proposedcost'], { scale: 4 }),
  text('currentCostCurrency', ['currentcostcurrency'], 3, { upper: true, currency: true }),
  text('costCurrency', ['costcurrency'], 3, { upper: true, currency: true }),
];

const SHEET_KINDS = {
  SALE_COST: {
    label: 'Sale Cost sheet',
    fields: SALE_COST_FIELDS,
    headerRequires: ['masterSku'],
    expectedHeaders: ['Master SKU', 'Item Name', 'ASIN Number', 'MRP Price', 'Channel Price'],
    preferredSheets: [],
    validateRow: validateSaleCostRow,
  },
  PO_DF_COST: {
    label: 'PO/DF Cost sheet',
    fields: PO_DF_FIELDS,
    headerRequires: ['vendorCode', 'asinCode', 'costPrice'],
    expectedHeaders: ['Vendor', 'ASIN', 'Cost'],
    preferredSheets: ['cost'],
    validateRow: validatePoDfRow,
  },
};

class SheetFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SheetFormatError';
    this.status = 400;
    this.code = 'invalid_sheet';
  }
}

function cellAt(sheet, row, col) {
  return sheet[XLSX.utils.encode_cell({ r: row, c: col })];
}

function cellText(cell) {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (cell.t === 'n') {
    // Long identifiers (EAN, HSN) must not come back in scientific notation.
    if (Number.isInteger(cell.v)) return String(cell.v);
    return String(cell.w ?? cell.v).trim();
  }
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  if (cell.t === 'e') return '';
  if (cell.v instanceof Date) return cell.w ? String(cell.w).trim() : cell.v.toISOString().slice(0, 10);
  return String(cell.v).trim();
}

function rawValue(cell) {
  if (!cell || cell.v === undefined || cell.v === null || cell.t === 'e') return null;
  if (cell.v instanceof Date) return cell.w ? String(cell.w) : cell.v.toISOString();
  if (typeof cell.v === 'string') {
    const trimmed = cell.v.trim();
    return trimmed === '' ? null : trimmed;
  }
  return cell.v;
}

function parseNumeric(cell, { isPercent = false } = {}) {
  if (!cell || cell.v === undefined || cell.v === null || cell.t === 'e') return { value: null };
  if (cell.t === 'n') {
    let value = cell.v;
    // Excel stores a percent-formatted 18% as 0.18.
    if (isPercent && typeof cell.z === 'string' && cell.z.includes('%')) value *= 100;
    return Number.isFinite(value) ? { value } : { error: 'is not a valid number' };
  }
  const source = String(cell.v).trim();
  if (source === '' || source === '-' || /^(n\/?a|null|nil)$/i.test(source)) return { value: null };
  const negative = /^\(.*\)$/.test(source);
  const cleaned = source.replace(/^\(|\)$/g, '').replace(/[,\s₹$€£%]|rs\.?|inr|usd/gi, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return { error: `"${source}" is not a number` };
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return { error: `"${source}" is not a number` };
  return { value: negative ? -value : value };
}

const pad = n => String(n).padStart(2, '0');

function isRealDate(year, month, day) {
  if (!(year >= 1900 && year <= 2200 && month >= 1 && month <= 12 && day >= 1 && day <= 31)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Returns an ISO date (YYYY-MM-DD). Text dates are read as dd/MM/yyyy. */
function parseDate(cell) {
  if (!cell || cell.v === undefined || cell.v === null || cell.t === 'e') return { value: null };
  if (cell.v instanceof Date) {
    if (Number.isNaN(cell.v.getTime())) return { error: 'is not a valid date' };
    return { value: cell.v.toISOString().slice(0, 10) };
  }
  if (cell.t === 'n') {
    const parts = XLSX.SSF.parse_date_code(cell.v);
    if (!parts || !isRealDate(parts.y, parts.m, parts.d)) return { error: 'is not a valid date' };
    return { value: `${parts.y}-${pad(parts.m)}-${pad(parts.d)}` };
  }
  const source = String(cell.v).trim();
  if (source === '' || source === '-') return { value: null };
  let match = source.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (match) {
    const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (!isRealDate(year, month, day)) return { error: `"${source}" is not a valid dd/MM/yyyy date` };
    return { value: `${year}-${pad(month)}-${pad(day)}` };
  }
  match = source.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (!isRealDate(year, month, day)) return { error: `"${source}" is not a valid date` };
    return { value: `${year}-${pad(month)}-${pad(day)}` };
  }
  return { error: `"${source}" is not a valid dd/MM/yyyy date` };
}

function mapHeaderRow(sheet, row, range, fields) {
  const byAlias = new Map();
  for (const field of fields) for (const alias of field.aliases) byAlias.set(alias, field);
  const columns = new Map(); // field key -> { col, header }
  const headers = []; // every non-empty header cell: { col, header, key }
  for (let col = range.s.c; col <= range.e.c; col++) {
    const header = cellText(cellAt(sheet, row, col));
    if (!header) continue;
    const field = byAlias.get(normalizeHeader(header));
    const key = field && !columns.has(field.key) ? field.key : null;
    if (key) columns.set(key, { col, header });
    headers.push({ col, header, key });
  }
  return { columns, headers };
}

function locateHeader(workbook, kind) {
  const names = workbook.SheetNames;
  const preferred = names.filter(name => kind.preferredSheets.includes(name.trim().toLowerCase()));
  const ordered = [...preferred, ...names.filter(name => !preferred.includes(name))];
  for (const sheetName of ordered) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet || !sheet['!ref']) continue;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    const lastScanRow = Math.min(range.e.r, range.s.r + HEADER_SCAN_ROWS - 1);
    for (let row = range.s.r; row <= lastScanRow; row++) {
      const mapped = mapHeaderRow(sheet, row, range, kind.fields);
      if (kind.headerRequires.every(key => mapped.columns.has(key))) {
        return { sheetName, sheet, range, headerRow: row, ...mapped };
      }
    }
  }
  return null;
}

function validateSaleCostRow(data, issues) {
  if (!data.masterSku) issues.errors.push({ field: 'masterSku', message: 'Master SKU is required' });
  if (!data.productName) issues.errors.push({ field: 'productName', message: 'Item Name is required' });
  const checkSum = (field, a, b, label) => {
    if (data[a] === null || data[b] === null || data[field] === null) return;
    const expected = Math.round((data[a] + data[b]) * 100) / 100;
    if (Math.abs(expected - data[field]) > CALC_TOLERANCE) {
      issues.warnings.push({ field, message: `${label} (${data[field]}) does not match the sheet's own cost + tax (${expected})` });
    }
  };
  checkSum('finalPurchaseCost', 'purchaseCost', 'purchaseTaxAmt', 'Final Purchase Cost');
  checkSum('finalSaleCost', 'saleCost', 'saleTaxAmt', 'Final Sale Cost');
}

function validatePoDfRow(data, issues) {
  if (!data.vendorCode) issues.errors.push({ field: 'vendorCode', message: 'Vendor code is required' });
  if (!data.asinCode) issues.errors.push({ field: 'asinCode', message: 'ASIN is required' });
  if (data.costPrice === null && !issues.errors.some(e => e.field === 'costPrice')) {
    issues.errors.push({ field: 'costPrice', message: 'Cost is required' });
  }
  if (data.costPrice !== null && data.costPrice < 0) issues.errors.push({ field: 'costPrice', message: 'Cost cannot be negative' });
}

function parseField(field, cell, issues) {
  if (field.type === 'text') {
    let value = cellText(cell);
    if (!value) return null;
    if (field.upper) value = value.toUpperCase();
    if (field.currency && !/^[A-Z]{3}$/.test(value)) {
      issues.errors.push({ field: field.key, message: `"${value}" is not a 3-letter currency code` });
      return null;
    }
    if (field.maxLength && value.length > field.maxLength) {
      issues.errors.push({ field: field.key, message: `is longer than ${field.maxLength} characters` });
      return null;
    }
    return value;
  }
  if (field.type === 'date') {
    const parsed = parseDate(cell);
    if (parsed.error) { issues.errors.push({ field: field.key, message: parsed.error }); return null; }
    return parsed.value;
  }
  const parsed = parseNumeric(cell, { isPercent: field.type === 'percent' });
  if (parsed.error) { issues.errors.push({ field: field.key, message: parsed.error }); return null; }
  if (parsed.value === null) return null;
  const limit = field.type === 'percent' ? 1e4 : field.key === 'weight' ? 1e8 : 1e14;
  if (Math.abs(parsed.value) >= limit) {
    issues.errors.push({ field: field.key, message: `${parsed.value} is out of range` });
    return null;
  }
  const scale = field.type === 'percent' ? 4 : field.scale || 2;
  const factor = 10 ** scale;
  return Math.round(parsed.value * factor) / factor;
}

/**
 * Parse a workbook.
 *
 * @param {string|Buffer} source file path or file contents
 * @param {'SALE_COST'|'PO_DF_COST'} kindName
 * @param {{ fileName?: string }} [options] original file name (used to detect CSV)
 * @returns {{ sheetName: string, headerRowNumber: number, mappedColumns: object, unmappedHeaders: string[],
 *   totalRows: number, rows: Array<{ rowNumber: number, data: object, raw: object, errors: object[], warnings: object[] }> }}
 */
function parseSheet(source, kindName, { fileName = '' } = {}) {
  const kind = SHEET_KINDS[kindName];
  if (!kind) throw new Error(`Unknown sheet kind: ${kindName}`);

  // CSV cells stay text: the library would otherwise read 05/03/2026 as
  // month/day/year, while these sheets are dd/MM/yyyy.
  const options = { cellNF: true, cellText: true, raw: /\.csv$/i.test(fileName) };
  let workbook;
  try {
    workbook = Buffer.isBuffer(source)
      ? XLSX.read(source, { type: 'buffer', ...options })
      : XLSX.readFile(source, options);
  } catch (error) {
    throw new SheetFormatError('The file could not be read as an Excel or CSV sheet.');
  }

  const located = locateHeader(workbook, kind);
  if (!located) {
    throw new SheetFormatError(
      `This does not look like a ${kind.label}: no header row with ${kind.expectedHeaders.slice(0, 3).map(h => `"${h}"`).join(', ')} was found in the first ${HEADER_SCAN_ROWS} rows.`
    );
  }
  const { sheet, sheetName, range, headerRow, columns, headers } = located;

  const rows = [];
  for (let row = headerRow + 1; row <= range.e.r; row++) {
    const raw = {};
    let hasValue = false;
    for (const { col, header } of headers) {
      const value = rawValue(cellAt(sheet, row, col));
      if (value === null) continue;
      hasValue = true;
      // Repeated header text must not overwrite an earlier column.
      let name = header;
      for (let n = 2; Object.prototype.hasOwnProperty.call(raw, name); n++) name = `${header} (${n})`;
      raw[name] = value;
    }
    if (!hasValue) continue;

    if (rows.length >= MAX_DATA_ROWS) {
      throw new SheetFormatError(`The sheet has more than ${MAX_DATA_ROWS} data rows. Split the file and upload it in parts.`);
    }

    const issues = { errors: [], warnings: [] };
    const data = {};
    for (const field of kind.fields) {
      const column = columns.get(field.key);
      data[field.key] = column ? parseField(field, cellAt(sheet, row, column.col), issues) : null;
    }
    kind.validateRow(data, issues);
    rows.push({ rowNumber: row + 1, data, raw, errors: issues.errors, warnings: issues.warnings });
  }

  return {
    sheetName,
    headerRowNumber: headerRow + 1,
    mappedColumns: Object.fromEntries([...columns].map(([key, { header }]) => [key, header])),
    unmappedHeaders: headers.filter(h => !h.key).map(h => h.header),
    totalRows: rows.length,
    rows,
  };
}

module.exports = {
  parseSheet,
  SheetFormatError,
  SALE_COST_FIELDS,
  PO_DF_FIELDS,
  MAX_DATA_ROWS,
  // exported for tests
  _internal: { normalizeHeader, parseNumeric, parseDate },
};
