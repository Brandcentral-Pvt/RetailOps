'use strict';
const { TextDecoder } = require('node:util');
const { createHash } = require('node:crypto');
const { AdsScopeError } = require('./adsCanonicalScope');
const security = require('./sellerSecurity');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 1000;
const HEADERS = ['Store Name', 'Seller ID', 'Marketplace', 'Email', 'Manager IDs', 'Manager Emails'];
const ALIASES = { name: 'name', storename: 'name', sellerid: 'sellerId', marketplace: 'marketplace', email: 'email', managerids: 'managerIds', manageremails: 'managerEmails' };
class SellerImportError extends AdsScopeError {
  constructor(code, message, status = 400) { super(code, message, status); this.name = 'SellerImportError'; }
}
const fail = (code, message) => { throw new SellerImportError(code, message); };
const issue = (column, code, message) => ({ column, code, message });

// CSV record numbers include the header and remain stable with quoted newlines.
function* records(text) {
  let cells = [], value = '', state = 'start', row = 1;
  const finish = () => { cells.push(value); value = ''; state = 'start'; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (state === 'quoted') {
      if (ch === '"') {
        if (text[i + 1] === '"') { value += '"'; i++; } else state = 'closed';
      } else value += ch;
      continue;
    }
    if (ch === ',' || ch === '\r' || ch === '\n') {
      finish();
      if (ch !== ',') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        yield { row: row++, cells }; cells = [];
      }
      continue;
    }
    if (state === 'closed') fail('malformed_csv', `Unexpected text after a closing quote in record ${row}.`);
    if (ch === '"') {
      if (state !== 'start') fail('malformed_csv', `Unexpected quote in record ${row}.`);
      state = 'quoted';
    } else { value += ch; state = 'plain'; }
  }
  if (state === 'quoted') fail('malformed_csv', `Unterminated quoted field in record ${row}.`);
  if (cells.length || value.length || state !== 'start') { finish(); yield { row, cells }; }
}
function parseSellerCsv(input) {
  if (typeof input !== 'string' && !Buffer.isBuffer(input)) fail('invalid_csv', 'Supply the CSV file contents.');
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) fail('file_size', 'Select a nonempty UTF-8 CSV no larger than 2 MiB.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); }
  catch { fail('invalid_encoding', 'Save the CSV using UTF-8 encoding.'); }
  if (/[\u0000\uFFFD]/.test(text)) fail('invalid_encoding', 'The CSV contains invalid or unsupported characters. Save it using UTF-8.');
  const iterator = records(text), first = iterator.next().value;
  if (!first) fail('missing_header', 'The CSV is empty.');
  const columns = {}, fields = [];
  for (const header of first.cells) {
    const key = header.trim().toLowerCase().replace(/[ _]/g, '');
    const field = Object.hasOwn(ALIASES, key) ? ALIASES[key] : null;
    if (!field) fail('unsupported_header', 'Use only the columns from the seller import template. Integration settings and credentials are not accepted.');
    if (Object.hasOwn(columns, field)) fail('duplicate_header', `The CSV repeats the ${field} column.`);
    columns[field] = fields.length; fields.push(field);
  }
  for (const field of ['name', 'sellerId', 'marketplace']) if (!Object.hasOwn(columns, field)) fail('missing_header', `The CSV requires a ${field} column.`);
  const rows = [];
  for (const record of iterator) {
    if (record.cells.every(cell => !cell.trim())) continue;
    if (rows.length >= MAX_ROWS) fail('row_limit', 'A seller import supports at most 1,000 nonblank rows. Split the file into smaller batches.');
    const at = field => (record.cells[columns[field]] || '').trim();
    const row = { row: record.row, name: at('name'), sellerId: at('sellerId'), marketplace: security.market(at('marketplace')), email: at('email'), managerIds: [], managerEmails: [], errors: [] };
    if (record.cells.length !== fields.length) row.errors.push(issue('', 'column_count', `Expected ${fields.length} columns; this row has ${record.cells.length}.`));
    if (row.name.length < 2 || row.name.length > 255 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.name)) row.errors.push(issue('name', 'invalid_name', 'Enter a store name containing 2 to 255 characters.'));
    if (!row.sellerId || row.sellerId.length > 100 || /[\u0000-\u001f\u007f]/.test(row.sellerId)) row.errors.push(issue('sellerId', 'invalid_seller_id', 'Enter an external seller ID containing 1 to 100 characters without control characters.'));
    if (!Object.hasOwn(security.MARKETPLACES, row.marketplace)) row.errors.push(issue('marketplace', 'invalid_marketplace', 'Use amazon.in, ajio or myntra.'));
    if (row.email && (row.email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email))) row.errors.push(issue('email', 'invalid_email', 'Enter a valid contact email or leave the field empty.'));
    for (const field of ['managerIds', 'managerEmails']) {
      const raw = at(field);
      row[field] = raw ? [...new Set(raw.split(';').map(value => value.trim()))] : [];
      const invalid = row[field].length > 500 || row[field].some(value => !value || (field === 'managerIds' ? value.length > 50 || /[,\s*]/.test(value) : value.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)));
      if (invalid) row.errors.push(issue(field, 'invalid_manager_reference', 'Use exact manager IDs or emails separated by semicolons, without empty entries.'));
    }
    rows.push(row);
  }
  if (!rows.length) fail('empty_csv', 'The CSV has no nonblank seller rows.');
  return { rows, sourceSha256: createHash('sha256').update(bytes).digest('hex') };
}
const csvCell = value => {
  let text = String(value ?? '');
  // Downloads may be opened in spreadsheet software. Preserve text as text.
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
};
const csvLine = values => values.map(csvCell).join(',');
function templateCsv() { return '\uFEFF' + HEADERS.join(',') + '\r\n'; }
function issuesCsv(rows) {
  const lines = [csvLine(['Source row', 'Store name', 'Seller ID', 'Marketplace', 'Field', 'Code', 'Reason'])];
  for (const row of rows) for (const problem of row.errors || []) lines.push(csvLine([row.row, row.name, row.sellerId, row.marketplace, problem.column, problem.code, problem.message]));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
module.exports = { parseSellerCsv, SellerImportError, MAX_FILE_BYTES, MAX_ROWS, templateCsv, issuesCsv };
