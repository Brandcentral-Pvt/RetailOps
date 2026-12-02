'use strict';

// Disposable parser/SQL fixtures from the reviewed, checked-in CSV. This uses
// the application's existing ExcelJS dependency, not a runtime upload parser.
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const ExcelJS = require('exceljs');
const unzipper = require('unzipper');
const { deflateRawSync } = require('node:zlib');
const crc32 = require('crc-32');
const { SHEET } = require('../../services/tasks/workbookReader');

function sourceRows() {
  const text = fs.readFileSync(path.join(__dirname, '../../__tests__/fixtures/dailyOpsMaster.csv'), 'utf8');
  const parsed = XLSX.read(text, { type: 'string' });
  const rows = XLSX.utils.sheet_to_json(parsed.Sheets.Sheet1, { header: 1, defval: '', raw: false });
  // The audited XLSX (fbf1dd7f...1a444) retains one terminal space in G45
  // that the legacy CSV export dropped. Preserve that byte of source text;
  // the source's incomplete final sentence must remain incomplete.
  if (rows[44][6].endsWith('order acceptance and further')) rows[44][6] += ' ';
  return rows;
}
async function workbook({ mutateRows, mutateSheet, reorderGroups = false } = {}) {
  let rows = sourceRows();
  if (reorderGroups) {
    const groups = new Map();
    for (const row of rows.slice(1)) { const key = row[1] + '\0' + row[3]; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row); }
    rows = [rows[0], ...[...groups.values()].reverse().flat()];
  }
  if (mutateRows) { const result = mutateRows(rows); if (result) rows = result; }
  const book = new ExcelJS.Workbook();
  book.created = new Date('2026-01-01T00:00:00.000Z'); book.modified = new Date('2026-01-01T00:00:00.000Z');
  const sheet = book.addWorksheet(SHEET);
  rows.forEach(row => sheet.addRow(row));
  const continuation = rows.findIndex((row, index) => index && row[1] === 'DLY-005' && !String(row[5] || '').trim());
  if (continuation > 1) sheet.mergeCells(`F${continuation}:F${continuation + 1}`);
  if (mutateSheet) await mutateSheet(sheet, book);
  return Buffer.from(await book.xlsx.writeBuffer());
}
async function parts(buffer) {
  const archive = await unzipper.Open.buffer(buffer);
  return new Map(await Promise.all(archive.files.filter(entry => entry.type !== 'Directory')
    .map(async entry => [entry.path, await entry.buffer()])));
}
// Small deterministic ZIP encoder for hostile-archive fixtures, never uploads.
function zip(entries, { compress = false } = {}) {
  const local = [], central = []; let offset = 0;
  for (const [name, value] of entries) {
    const filename = Buffer.from(name), bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const body = compress ? deflateRawSync(bytes) : bytes, method = compress ? 8 : 0, crc = crc32.buf(bytes) >>> 0;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(method, 8); header.writeUInt32LE(crc, 14); header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, body);
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6);
    record.writeUInt16LE(method, 10); record.writeUInt32LE(crc, 16); record.writeUInt32LE(body.length, 20);
    record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(filename.length, 28); record.writeUInt32LE(offset, 42);
    central.push(record, filename); offset += header.length + filename.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), count = central.length / 2;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
module.exports = { sourceRows, workbook, parts, zip };
