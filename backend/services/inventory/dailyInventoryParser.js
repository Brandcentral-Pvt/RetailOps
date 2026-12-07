'use strict';

const { TextDecoder } = require('node:util');
const { records } = require('../csvRecords');
const { workbookFormat, workbookCsv } = require('./dailyInventoryWorkbook');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 50000;

function invalid(message) {
  const err = new Error(message);
  err.status = 400;
  err.statusCode = 400;
  err.code = 'INVALID_INVENTORY_CSV';
  throw err;
}

function* report(input, label, required) {
  if (!Buffer.isBuffer(input) || !input.length) invalid('Select both inventory report files.');
  if (input.length > MAX_BYTES) invalid(label + ' exceeds 10 MiB.');
  const format = workbookFormat(input);
  let text;
  if (format) text = workbookCsv(input, format, label, MAX_ROWS, MAX_BYTES);
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(input);
    } catch {
      invalid(label + ' must be a UTF-8 CSV or an Excel workbook.');
    }
  }
  if (text.includes('\0')) invalid(label + ' contains a null character.');
  const iterator = records(text, (code, reason) => invalid(label + ': ' + reason));
  const header = iterator.next().value;
  const columns = new Map();
  for (const [index, name] of (header?.cells || []).entries()) {
    const key = name.trim().toLowerCase();
    if (columns.has(key)) invalid(label + ' contains a repeated column: ' + name);
    columns.set(key, index);
  }
  for (const key of required) {
    if (!columns.has(key)) invalid(label + ' is missing column ' + key + '.');
  }
  let count = 0;
  for (const { row, cells } of iterator) {
    if (cells.length === 1 && !cells[0].trim()) continue;
    const location = label + ', record ' + row;
    if (cells.length !== columns.size) invalid(location + ' has the wrong number of columns.');
    if (++count > MAX_ROWS) invalid(label + ' exceeds 50,000 rows.');
    const get = name => (cells[columns.get(name)] || '').trim();
    yield { get, location };
  }
  if (!count) invalid(label + ' has no inventory records.');
}

function identifier(raw) {
  if (raw.startsWith('="') && raw.endsWith('"')) return raw.slice(2, -1).trim();
  if (raw.startsWith('`')) return raw.slice(1).trim();
  return raw;
}

function quantity(raw, location) {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value)) {
    invalid(location + ' requires a whole, nonnegative quantity.');
  }
  return value;
}

function sum(left, right, location) {
  const result = left + right;
  if (!Number.isSafeInteger(result)) invalid(location + ' exceeds supported unit precision.');
  return result;
}

function parseInventoryPair({ brandCentral, vendorCentral } = {}) {
  const pairs = new Map();
  const skuAsins = new Map();
  const reportedBrands = new Set(), reportedWarehouses = new Set();
  const summary = { brandRows: 0, vcRows: 0, matchedPairs: 0, equalPairs: 0, differentPairs: 0,
    brandZeroItems: 0, vcZeroItems: 0, conflictingSkus: 0, brandOnly: 0, vcOnly: 0, brandUnits: 0, vcUnits: 0 };
  function item(rawSku, rawAsin, location) {
    const sku = identifier(rawSku);
    const asin = identifier(rawAsin).toUpperCase();
    if (!sku || sku.length > 255 || /[\u0000-\u001f\u007f]/.test(sku)) invalid(location + ' has an invalid SKU.');
    if (!/^[A-Z0-9]{10}$/.test(asin)) invalid(location + ' requires a 10-character ASIN.');
    if (!skuAsins.has(sku)) skuAsins.set(sku, new Set());
    skuAsins.get(sku).add(asin);
    const key = JSON.stringify([sku, asin]);
    if (!pairs.has(key)) pairs.set(key, { sku, asin, title: '', brandQuantity: null, proposedBrandQuantity: null,
      vcQuantity: null, warehouses: [], warehouseCodes: new Set() });
    return pairs.get(key);
  }
  for (const { get, location } of report(brandCentral, 'Brand Central', ['sku', 'model no', 'old_quantity'])) {
    const row = item(get('sku'), get('model no'), location);
    if (row.brandQuantity !== null) invalid(location + ' repeats a Brand Central SKU and ASIN.');
    row.brandQuantity = quantity(get('old_quantity'), location);
    if (get('new_quantity')) row.proposedBrandQuantity = quantity(get('new_quantity'), location);
    row.title = get('name');
    if (get('brand')) reportedBrands.add(get('brand'));
    summary.brandRows++;
    summary.brandUnits = sum(summary.brandUnits, row.brandQuantity, location);
  }
  for (const { get, location } of report(vendorCentral, 'VC', ['sku', 'asin', 'warehouse', 'available units'])) {
    const row = item(get('sku'), get('asin'), location);
    const code = get('warehouse');
    if (!code) invalid(location + ' requires a warehouse code.');
    const warehouseKey = code.toUpperCase();
    if (row.warehouseCodes.has(warehouseKey)) invalid(location + ' repeats a VC SKU, ASIN and warehouse.');
    row.warehouseCodes.add(warehouseKey);
    const units = quantity(get('available units'), location);
    row.warehouses.push({ code, name: get('warehouse name'), quantity: units, status: get('status') });
    row.title ||= get('title');
    if (get('warehouse name')) reportedWarehouses.add(get('warehouse name'));
    row.vcQuantity = sum(row.vcQuantity ?? 0, units, location);
    summary.vcRows++;
    summary.vcUnits = sum(summary.vcUnits, units, location);
  }
  summary.conflictingSkus = [...skuAsins.values()].filter(asins => asins.size > 1).length;
  const rows = [];
  for (const { warehouseCodes, ...row } of pairs.values()) {
    if (row.brandQuantity === 0) summary.brandZeroItems++;
    if (row.vcQuantity === 0) summary.vcZeroItems++;
    if (skuAsins.get(row.sku).size > 1) {
      row.matchStatus = 'IDENTITY_CONFLICT';
    } else if (row.vcQuantity === null) {
      row.matchStatus = 'BRAND_ONLY';
      summary.brandOnly++;
    } else if (row.brandQuantity === null) {
      row.matchStatus = 'VC_ONLY';
      summary.vcOnly++;
    } else {
      summary.matchedPairs++;
      if (row.brandQuantity === row.vcQuantity) {
        row.matchStatus = 'MATCHED';
        summary.equalPairs++;
      } else {
        row.matchStatus = 'QUANTITY_DIFF';
        summary.differentPairs++;
      }
    }
    rows.push(row);
  }
  summary.brandNames = [...reportedBrands].sort();
  summary.vcWarehouseNames = [...reportedWarehouses].sort();
  return { rows, summary };
}

module.exports = { parseInventoryPair };
