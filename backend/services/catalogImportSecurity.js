'use strict';

const security = require('./sellerSecurity');

// File imports are synchronous. Bound their parsed work as well as uploaded bytes.
const MAX_CATALOG_ROWS = 10000;
const IMPORT_MARKETPLACES = ['amazon.in', 'ajio'];
const key = value => String(value ?? '').trim().toLowerCase();

function requireImport(user, { global = false } = {}) {
  if (!security.has(user, 'asinmanager_import')) throw security.deny('Catalog import permission is required.');
  if (global) security.assertGlobal(user);
}

function checkRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw security.invalid('The file contains no catalog rows.');
  if (rows.length > MAX_CATALOG_ROWS) throw security.invalid(`Import at most ${MAX_CATALOG_ROWS.toLocaleString('en-US')} catalog rows per file. Split this file into smaller batches.`);
}

async function selectedSeller({ pool, sql, user, sellerId, lock = false, marketplace }) {
  requireImport(user);
  if (typeof sellerId !== 'string' || !sellerId.trim() || sellerId === 'all') {
    throw security.invalid('Select one target seller. Use Global Upload for an explicitly mapped multi-seller file.');
  }
  const seller = await security.checkedSeller({ pool, sql, user, id: sellerId, lock, active: true });
  const market = security.market(seller.Marketplace);
  if (!IMPORT_MARKETPLACES.includes(market)) throw security.invalid('Catalog file imports currently support Amazon.in and Ajio sellers.');
  if (marketplace && market !== marketplace) throw security.invalid('The selected seller does not belong to this import marketplace.');
  return { ...seller, Marketplace: market };
}

function checkRowTarget(row, seller, getValue, rowNumber) {
  const id = getValue(row, ['Seller ID', 'SellerId', 'Merchant ID']);
  const name = getValue(row, ['Seller Name', 'Store Name', 'Seller']);
  const marketplace = getValue(row, ['Marketplace', 'Market Place', 'Platform']);
  // Product Brand is metadata. It must never choose another seller implicitly.
  if (id && ![key(seller.Id), key(seller.SellerId)].includes(key(id))) {
    throw security.invalid(`Row ${rowNumber}: Seller ID does not match the selected seller.`);
  }
  if (name && key(name) !== key(seller.Name) && key(name) !== key(seller.SellerId)) {
    throw security.invalid(`Row ${rowNumber}: Seller name does not match the selected seller.`);
  }
  if (marketplace && security.market(marketplace) !== security.market(seller.Marketplace)) {
    throw security.invalid(`Row ${rowNumber}: Marketplace does not match the selected seller.`);
  }
}

function price(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const raw = String(value).trim().replace(/^(?:INR\s*|₹\s*)/i, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d{1,2})?$/.test(raw)) {
    throw security.invalid('Price must be a non-negative amount with at most two decimal places.');
  }
  const result = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(result) || result > 99999999.99) throw security.invalid('Price exceeds the supported catalog amount.');
  return result;
}

// Catalog dates are validated before constructing Date objects. JavaScript's
// normal date rollover must never turn an impossible source date into a new day.
function parseCatalogDate(value) {
  if (value === null || value === undefined || typeof value === 'string' && !value.trim()) return null;
  const invalid = () => { throw security.invalid('Release date is invalid. Use a valid calendar date such as YYYY-MM-DD or DD/MM/YYYY.'); };
  const calendar = (year, month, day) => {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return Number.isInteger(year) && year >= 1 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  };
  const make = (year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0, zone = '') => {
    if (!calendar(year, month, day) || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59 || millisecond < 0 || millisecond > 999) return invalid();
    const date = new Date(0);
    if (zone) {
      date.setUTCFullYear(year, month - 1, day);
      date.setUTCHours(hour, minute, second, millisecond);
      if (zone !== 'Z') {
        const hours = Number(zone.slice(1, 3)), minutes = Number(zone.slice(4, 6));
        if (hours > 23 || minutes > 59) return invalid();
        const offset = (hours * 60 + minutes) * (zone[0] === '+' ? 1 : -1);
        date.setTime(date.getTime() - offset * 60000);
      }
      if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return invalid();
    } else {
      date.setFullYear(year, month - 1, day);
      date.setHours(hour, minute, second, millisecond);
      if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) return invalid();
    }
    return date;
  };
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime()) || value.getFullYear() < 1 || value.getFullYear() > 9999) return invalid();
    return new Date(value.getTime());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 1 || value >= 2958466 || Math.floor(value) === 60) return invalid();
    const whole = Math.floor(value), fraction = Math.round((value - whole) * 86400000);
    const serial = new Date(Date.UTC(1899, 11, 31) + (whole >= 60 ? whole - 1 : whole) * 86400000 + fraction);
    return make(serial.getUTCFullYear(), serial.getUTCMonth() + 1, serial.getUTCDate(), serial.getUTCHours(), serial.getUTCMinutes(), serial.getUTCSeconds(), serial.getUTCMilliseconds());
  }
  if (typeof value !== 'string') return invalid();
  const source = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(source);
  if (iso) return make(Number(iso[1]), Number(iso[2]), Number(iso[3]), Number(iso[4] || 0), Number(iso[5] || 0), Number(iso[6] || 0), Number((iso[7] || '').padEnd(3, '0')), iso[8] || '');
  const yearFirst = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(source);
  if (yearFirst) return make(Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3]));
  const shortYear = raw => raw.length === 2 ? Number(raw) + (Number(raw) < 50 ? 2000 : 1900) : Number(raw);
  const named = /^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2}|\d{4})$/.exec(source);
  if (named) {
    const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    const name = named[2].toLowerCase(), month = months.findIndex(candidate => candidate === name || candidate.slice(0, 3) === name) + 1;
    return make(shortYear(named[3]), month, Number(named[1]));
  }
  const delimited = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})$/.exec(source);
  if (delimited) {
    const first = Number(delimited[1]), second = Number(delimited[3]);
    const day = second > 12 && first <= 12 ? second : first;
    const month = second > 12 && first <= 12 ? first : second;
    return make(shortYear(delimited[4]), month, day);
  }
  return invalid();
}

function checkFields({ code = '', sku = '', parent = '', brand = '' }) {
  for (const [name, value, maximum] of [['Identifier', code, 30], ['SKU', sku, 100], ['Parent identifier', parent, 30], ['Brand', brand, 255]]) {
    if (String(value).length > maximum || /[\u0000-\u001f\u007f]/.test(String(value))) {
      throw security.invalid(`${name} must contain at most ${maximum} characters without control characters.`);
    }
  }
}

function globalSellerIndex(rows) {
  const byIdentity = new Map();
  const byExternalId = new Map();
  for (const row of rows) {
    const idMatches = byExternalId.get(key(row.SellerId)) || [];
    idMatches.push(row);
    byExternalId.set(key(row.SellerId), idMatches);
    for (const identity of new Set([key(row.Name), key(row.SellerId)].filter(Boolean))) {
      const matches = byIdentity.get(identity) || [];
      matches.push(row);
      byIdentity.set(identity, matches);
    }
  }
  return (identity, marketplace, { byId = false } = {}) => {
    let matches = (byId ? byExternalId : byIdentity).get(key(identity)) || [];
    if (marketplace) matches = matches.filter(row => security.market(row.Marketplace) === security.market(marketplace));
    if (matches.length !== 1) throw security.invalid(matches.length ? 'Seller identity is ambiguous. Use its unique external Seller ID.' : 'Seller identity was not found.');
    const seller = matches[0];
    if (!seller.IsActive) throw security.conflict('The target seller is paused.');
    if (!IMPORT_MARKETPLACES.includes(security.market(seller.Marketplace))) throw security.invalid('Catalog file imports currently support Amazon.in and Ajio sellers.');
    return seller;
  };
}

module.exports = { parseCatalogDate, MAX_CATALOG_ROWS, IMPORT_MARKETPLACES, requireImport, checkRows, selectedSeller, checkRowTarget, price, checkFields, globalSellerIndex };
