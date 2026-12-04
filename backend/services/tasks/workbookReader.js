'use strict';

// A deliberately small OOXML reader for the reviewed source register. It never
// evaluates formulas, follows links, loads Office objects or extracts files.
const { createHash } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const { TextDecoder } = require('node:util');
const path = require('node:path').posix;
const { SaxesParser } = require('saxes');
const crc32 = require('crc-32');
const contracts = require('./canonicalContracts');
const registry = require('./profileRegistry');

const LIMITS = Object.freeze({ fileBytes: 2 * 1024 * 1024, entries: 80, partBytes: 2 * 1024 * 1024,
  expandedBytes: 8 * 1024 * 1024, ratio: 150, rows: 256, cells: 6656, cellChars: 8192,
  sourceBytes: 768 * 1024, profileBytes: 192 * 1024 });
const SHEET = 'Daily Operations Master';
const COLUMNS = Object.freeze([
  ['A', 'Seq', 'seq'], ['B', 'Task ID', 'sourceTaskId'], ['C', 'Priority', 'priority'],
  ['D', 'Main Task', 'mainTask'], ['E', 'Sub-Task No', 'subTaskNumber'], ['F', 'Sub Task', 'subTask'],
  ['G', 'How to Perform - Execute (SOP Steps)', 'instructions'], ['H', 'Function', 'function'],
  ['I', 'Team', 'team'], ['J', 'Owner', 'owner'], ['K', 'Expected Output', 'expectedOutput'],
  ['L', 'Support Person', 'supportPerson'], ['M', 'Support Document', 'supportDocument'],
  ['N', 'Frequency', 'frequency'], ['O', 'Trigger', 'trigger'], ['P', 'Target', 'target'],
  ['Q', 'TAT', 'tat'], ['R', 'SLA', 'sla'], ['S', 'Completion Evidence', 'completionEvidence'],
  ['T', 'Reporting Method', 'reportingMethod'], ['U', 'Reviewer', 'reviewer'], ['V', 'Review Status', 'reviewStatus'],
  ['W', 'Achievement', 'achievement'], ['X', 'Variance', 'variance'], ['Y', 'KRI', 'kri'], ['Z', 'KPI', 'kpi'],
].map(value => Object.freeze(value)));
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const invalid = message => Object.assign(new Error(message), { code: 'TASKS_WORKBOOK_INVALID', status: 400 });
const unsafe = () => invalid('The workbook contains unsupported executable, external or credential content. Remove it before importing.');
const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const attr = (tag, name) => tag.attributes[name]?.value;
const xmlDecode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const cleanTitle = value => value.replace(/\r\n?/g, '\n').trim();

function assertNoCredentials(value) {
  if (/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{15,})\b/i.test(value)
    || /\b(?:password|passwd|pwd|client[ _-]?secret|api[ _-]?key|access[ _-]?token|refresh[ _-]?token)\s*[:=]\s*["']?[^\s"'<>]{4,}/i.test(value)
    || /\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]{12,}|[a-z]+:\/\/[^\s/@:]+:[^\s/@]+@/i.test(value)) throw unsafe();
}

function extraFields(bytes) {
  let at = 0;
  while (at < bytes.length) {
    if (at + 4 > bytes.length) throw invalid('Invalid workbook ZIP metadata.');
    const id = bytes.readUInt16LE(at), length = bytes.readUInt16LE(at + 2);
    if ([0x0001, 0x9901].includes(id) || at + 4 + length > bytes.length) throw unsafe();
    at += 4 + length;
  }
}

function allowedPart(name) {
  return /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core|custom)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|theme\/theme\d+\.xml|worksheets\/sheet\d+\.xml|worksheets\/_rels\/sheet\d+\.xml\.rels|printerSettings\/printerSettings\d+\.bin))$/.test(name);
}

function unzip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.length > LIMITS.fileBytes || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw invalid('Upload an unencrypted XLSX workbook no larger than 2 MiB.');
  }
  let end = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 65557); at--) {
    if (buffer.readUInt32LE(at) === 0x06054b50 && at + 22 + buffer.readUInt16LE(at + 20) === buffer.length) { end = at; break; }
  }
  if (end < 0) throw invalid('The workbook ZIP is incomplete.');
  const count = buffer.readUInt16LE(end + 10), size = buffer.readUInt32LE(end + 12), offset = buffer.readUInt32LE(end + 16);
  if (buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6) || count !== buffer.readUInt16LE(end + 8)
    || count < 1 || count > LIMITS.entries || offset + size !== end) throw invalid('Unsupported workbook ZIP structure.');
  const files = new Map(), spans = [];
  let at = offset, expanded = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== 0x02014b50) throw invalid('Invalid workbook ZIP directory.');
    const flags = buffer.readUInt16LE(at + 8), method = buffer.readUInt16LE(at + 10), crc = buffer.readUInt32LE(at + 16);
    const compressed = buffer.readUInt32LE(at + 20), unpacked = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28), extraLength = buffer.readUInt16LE(at + 30), commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42), next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end || !nameLength || nameLength > 180 || extraLength > 4096 || commentLength > 1024
      || buffer.readUInt16LE(at + 34) || (flags & ~0x080e) || ![0, 8].includes(method)
      || unpacked > LIMITS.partBytes || compressed > LIMITS.fileBytes || unpacked > Math.max(1024, compressed * LIMITS.ratio)
      || (expanded += unpacked) > LIMITS.expandedBytes || local + 30 > offset) throw invalid('The workbook exceeds its safe ZIP limits.');
    const name = xmlDecode(buffer.subarray(at + 46, at + 46 + nameLength));
    if (files.has(name) || !/^[A-Za-z0-9_[\]./-]+$/.test(name) || name.includes('..') || name.startsWith('/')) throw unsafe();
    extraFields(buffer.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength));
    if (buffer.readUInt32LE(local) !== 0x04034b50 || buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method) throw invalid('Inconsistent workbook ZIP entry.');
    const localNameLength = buffer.readUInt16LE(local + 26), localExtraLength = buffer.readUInt16LE(local + 28);
    const start = local + 30 + localNameLength + localExtraLength;
    if (start + compressed > offset || localNameLength !== nameLength || localExtraLength > 4096
      || xmlDecode(buffer.subarray(local + 30, local + 30 + localNameLength)) !== name) throw invalid('Inconsistent workbook ZIP entry.');
    extraFields(buffer.subarray(local + 30 + localNameLength, start));
    let finish = start + compressed;
    if (flags & 8) {
      if (finish + 12 > offset) throw invalid('Incomplete workbook ZIP descriptor.');
      const descriptor = buffer.readUInt32LE(finish) === 0x08074b50 ? finish + 4 : finish;
      if (descriptor + 12 > offset || buffer.readUInt32LE(descriptor) !== crc || buffer.readUInt32LE(descriptor + 4) !== compressed
        || buffer.readUInt32LE(descriptor + 8) !== unpacked) throw invalid('Inconsistent workbook ZIP descriptor.');
      finish = descriptor + 12;
    } else if (buffer.readUInt32LE(local + 14) !== crc || buffer.readUInt32LE(local + 18) !== compressed
      || buffer.readUInt32LE(local + 22) !== unpacked) throw invalid('Inconsistent workbook ZIP sizes.');
    spans.push([local, finish]);
    const directory = name.endsWith('/');
    if (directory ? (!/^(?:_rels|docProps|xl(?:\/(?:_rels|theme|worksheets(?:\/_rels)?|printerSettings))?)\/$/.test(name) || unpacked)
      : !allowedPart(name)) throw unsafe();
    const body = buffer.subarray(start, start + compressed);
    const data = method === 0 ? body : inflateRawSync(body, { maxOutputLength: Math.max(1, Math.min(unpacked + 1, LIMITS.partBytes)) });
    if (data.length !== unpacked || (crc32.buf(data) >>> 0) !== crc) throw invalid('The workbook contains a damaged ZIP entry.');
    if (name.endsWith('.bin') && data.length > 16384) throw unsafe();
    files.set(name, data);
    at = next;
  }
  spans.sort((a, b) => a[0] - b[0]);
  if (at !== end || spans[0][0] !== 0 || spans.at(-1)[1] !== offset || spans.some((span, i) => i && spans[i - 1][1] !== span[0])) throw invalid('The workbook contains overlapping or hidden ZIP entries.');
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels']) {
    if (!files.has(name)) throw invalid('The XLSX workbook is missing required metadata.');
  }
  return files;
}

function parseXml(bytes, handlers = {}) {
  const source = xmlDecode(bytes);
  if (/<!DOCTYPE|<!ENTITY|<\?(?!xml(?:\s|\?>))/i.test(source) || /<\?xml[^?]*encoding\s*=\s*["'](?!UTF-8["'])/i.test(source)) throw unsafe();
  assertNoCredentials(source);
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0, nodes = 0;
  parser.on('error', () => { throw invalid('The workbook contains malformed XML.'); });
  parser.on('doctype', () => { throw unsafe(); });
  parser.on('processinginstruction', () => { throw unsafe(); });
  parser.on('opentag', tag => {
    if (++depth > 40 || ++nodes > 25000 || Object.keys(tag.attributes).length > 40
      || Object.values(tag.attributes).some(value => value.value.length > 8192)) throw invalid('The workbook XML exceeds its safe limits.');
    if (['f', 'formula', 'formula1', 'formula2', 'externalLink', 'externalReference', 'externalReferences',
      'oleObject', 'oleObjects', 'control', 'controls', 'connection', 'queryTable', 'webPublishItem'].includes(tag.local)) throw unsafe();
    if (Object.values(tag.attributes).some(value => /macroEnabled|vbaProject|activeX|oleObject|externalLink/i.test(value.value))) throw unsafe();
    handlers.open?.(tag);
  });
  parser.on('closetag', tag => { handlers.close?.(tag); depth--; });
  parser.on('text', value => handlers.text?.(value));
  parser.on('cdata', value => handlers.text?.(value));
  parser.write(source).close();
}

function localTarget(owner, target) {
  if (typeof target !== 'string' || !target || /[:\\\0?#%]/.test(target) || target.startsWith('//')) throw unsafe();
  const result = target.startsWith('/') ? target.slice(1) : path.normalize(path.join(path.dirname(owner), target));
  if (!allowedPart(result)) throw unsafe();
  return result;
}

function readXlsx(buffer) {
  const files = unzip(buffer), sheets = [], relations = new Map(), shared = [];
  for (const [name, bytes] of files) {
    if (name.endsWith('/') || name.endsWith('.bin')) continue;
    let si = null, inText = false, defined = null, definedText = '';
    const rels = new Map();
    parseXml(bytes, {
      open(tag) {
        if (tag.local === 'Relationship' && tag.uri === PACKAGE_NS) {
          const id = attr(tag, 'Id'), type = attr(tag, 'Type'), target = attr(tag, 'Target');
          if (attr(tag, 'TargetMode') || !id || rels.has(id)
            || !/\/(?:officeDocument|worksheet|styles|theme|sharedStrings|printerSettings|core-properties|extended-properties|custom-properties)$/.test(type || '')) throw unsafe();
          const owner = name === '_rels/.rels' ? '' : name.replace('/_rels/', '/').replace(/\.rels$/, '');
          const resolved = localTarget(owner, target);
          if (!files.has(resolved)) throw invalid('The workbook references a missing local part.');
          rels.set(id, { type, target: resolved });
        }
        if (name === 'xl/workbook.xml' && tag.uri === MAIN_NS) {
          if (tag.local === 'sheet') sheets.push({ name: attr(tag, 'name'), state: attr(tag, 'state') || 'visible', id: Object.values(tag.attributes).find(value => value.uri === REL_NS && value.local === 'id')?.value });
          if (tag.local === 'definedName') { defined = attr(tag, 'name'); definedText = ''; }
        }
        if (name === 'xl/sharedStrings.xml' && tag.uri === MAIN_NS) {
          if (tag.local === 'si') { if (si !== null) throw invalid('Malformed shared workbook text.'); si = ''; }
          if (tag.local === 't' && si !== null) inText = true;
        }
      },
      text(value) { if (si !== null && inText) { si += value; if (si.length > LIMITS.cellChars) throw invalid('A workbook cell exceeds 8192 characters.'); } if (defined !== null) definedText += value; },
      close(tag) {
        if (tag.local === 't') inText = false;
        if (name === 'xl/sharedStrings.xml' && tag.local === 'si') { shared.push(si); si = null; if (shared.length > LIMITS.cells) throw invalid('The workbook has too many shared strings.'); }
        if (tag.local === 'definedName' && defined !== null) {
          if (!['_xlnm._FilterDatabase', '_xlnm.Print_Area', '_xlnm.Print_Titles'].includes(defined)
            || !/^'Daily Operations Master'!\$?[A-Z]{1,2}\$?[1-9]\d{0,2}:\$?[A-Z]{1,2}\$?[1-9]\d{0,2}$/.test(definedText)) throw unsafe();
          defined = null;
        }
      },
    });
    if (name.endsWith('.rels')) relations.set(name, rels);
  }
  if (sheets.length !== 1 || sheets[0].name !== SHEET || sheets[0].state !== 'visible') throw invalid(`Use exactly one visible worksheet named ${SHEET}.`);
  const relation = relations.get('xl/_rels/workbook.xml.rels')?.get(sheets[0].id);
  if (!relation || !relation.type.endsWith('/worksheet')) throw invalid('The workbook sheet relationship is invalid.');
  if ([...files.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).length !== 1) throw invalid('Unexpected hidden worksheet content.');
  const rows = new Map(), merges = [], hiddenRows = new Set();
  let hiddenColumns = false;
  let cell = null, capture = null, row = null, count = 0;
  const decodeCell = value => value.replace(/_x([0-9a-f]{4})_/gi, (_, digits) => String.fromCharCode(parseInt(digits, 16))).replace(/\r\n?/g, '\n');
  parseXml(files.get(relation.target), {
    open(tag) {
      if (tag.uri !== MAIN_NS) return;
      if (tag.local === 'row') {
        row = Number(attr(tag, 'r'));
        if (!Number.isSafeInteger(row) || row < 1 || row > LIMITS.rows || rows.has(row)) throw invalid('Duplicate or out-of-range source rows are not supported.');
        if (attr(tag, 'hidden') === '1') hiddenRows.add(row);
        rows.set(row, Object.fromEntries(COLUMNS.map(([column]) => [column, ''])));
      }
      if (tag.local === 'col' && attr(tag, 'hidden') === '1') hiddenColumns = true;
      if (tag.local === 'c') {
        const ref = attr(tag, 'r'), match = /^([A-Z])([1-9]\d{0,2})$/.exec(ref || '');
        if (cell || !match || Number(match[2]) !== row || ++count > LIMITS.cells) throw invalid('A source cell is outside the supported A:Z range.');
        cell = { ref, column: match[1], type: attr(tag, 't') || 'n', value: '', seen: false };
        if (!['s', 'inlineStr', 'n', 'str', 'b'].includes(cell.type)) throw invalid(`Unsupported source value at ${ref}.`);
      }
      if (cell && ['v', 't'].includes(tag.local)) { capture = tag.local; if (capture === 'v' && cell.seen) throw invalid('Duplicate source cell value.'); cell.seen = true; }
      if (tag.local === 'mergeCell') { const ref = attr(tag, 'ref'); if (!/^F[1-9]\d{0,2}:F[1-9]\d{0,2}$/.test(ref || '') || merges.length >= 32) throw invalid('Only bounded Sub Task continuation merges are supported.'); merges.push(ref); }
    },
    text(value) { if (cell && capture) { cell.value += value; if (cell.value.length > LIMITS.cellChars) throw invalid(`Source cell ${cell.ref} exceeds 8192 characters.`); } },
    close(tag) {
      if (tag.local === capture) capture = null;
      if (tag.local === 'c' && cell) {
        let value = cell.value;
        if (cell.type === 's') { if (!/^\d+$/.test(value) || Number(value) >= shared.length) throw invalid(`Invalid source text reference at ${cell.ref}.`); value = shared[Number(value)]; }
        if (cell.type === 'b' && value) { if (!['0', '1'].includes(value)) throw invalid(`Invalid source boolean at ${cell.ref}.`); value = value === '1' ? 'TRUE' : 'FALSE'; }
        value = decodeCell(value);
        if (value.length > LIMITS.cellChars || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw invalid(`Unsupported source text at ${cell.ref}.`);
        assertNoCredentials(value);
        const values = rows.get(row);
        if (!values || Object.hasOwn(values, '_' + cell.column)) throw invalid(`Duplicate source cell ${cell.ref}.`);
        values[cell.column] = value; values['_' + cell.column] = true; cell = null;
      }
      if (tag.local === 'row') row = null;
    },
  });
  return { rows: [...rows].sort((a, b) => a[0] - b[0]).map(([number, cells]) => ({ row: number, hidden: hiddenRows.has(number), cells: Object.fromEntries(COLUMNS.map(([column]) => [column, cells[column]])) })), merges, hiddenColumns };
}

function mappingList(input = []) {
  if (!Array.isArray(input) || input.length > 14) throw invalid('Provide at most 14 explicit profile mappings.');
  const seen = new Set();
  const result = input.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['groupKey', 'profileKey'].includes(key))
      || !/^[a-f0-9]{64}$/.test(value.groupKey || '') || seen.has(value.groupKey)) throw invalid('Invalid or duplicate explicit profile mapping.');
    seen.add(value.groupKey);
    const profile = registry.profile(value.profileKey);
    return { groupKey: value.groupKey, profileKey: profile.profileKey };
  });
  return result.sort((a, b) => a.groupKey.localeCompare(b.groupKey));
}

function semantic(profile) {
  const indices = new Map(profile.sourceRowsDetail.map((row, index) => [row.row, index]));
  return { profileKey: profile.profileKey, sourceTaskId: profile.sourceTaskId, variantKey: profile.variantKey,
    rows: profile.sourceRowsDetail.map(row => ({ cells: row.cells, mergedFromIndex: row.mergedFrom ? indices.get(Number(row.mergedFrom.slice(1))) : null })) };
}

function classify(rows, definition) {
  const importedFields = COLUMNS.map(([column, label, field]) => ({ field, label, column,
    values: rows.map(row => ({ row: row.row, value: row.cells[column] })) }));
  const proseRules = [];
  const rules = [['BACKUP', /\bbackup|back-up|only when|not working|unavailable\b/i],
    ['ALTERNATIVE', /\bmethod\s*\d|\balternativ|\boption\s*\d|^OR$/i],
    ['SCHEDULE', /\bdaily|\bweekly|\bmonthly|\btwice|\bMonday|\bThursday|\bbefore\s+\d|\bwithin\b|\bminutes?\b|\bhours?\b/i],
    ['OUTPUT', /\bexpected output|^output\b|\bcompletion\b/i]];
  for (const row of rows) for (const column of ['E', 'F', 'G', 'J', 'K', 'N', 'Q', 'R', 'S', 'U']) {
    const lines = row.cells[column].split('\n').filter(value => value.trim());
    for (const text of lines) {
      const kinds = ['J', 'U'].includes(column) ? ['OWNER_HINT'] : rules.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
      for (const kind of kinds) if (proseRules.length < 180) proseRules.push({ kind, text, row: row.row, column, requiresConfirmation: true });
    }
  }
  const sourceRows = rows.map(row => row.row), readiness = contracts.readiness(definition);
  return { importedFields, proseRules, readiness,
    suggestions: [{ code: 'AUTHOR_TYPED_OUTCOMES', message: 'Review these source instructions and author typed outcomes, dependencies and alternative paths before execution.', sourceRows, applied: false }],
    unresolved: [
      ...readiness.missingPolicy.map(field => ({ field, code: 'EXPLICIT_POLICY_REQUIRED', message: `Configure ${field}; source prose and owner labels are not active policy.`, sourceRows })),
      { field: 'activities', code: 'ACTIVITY_MAPPING_REQUIRED', message: 'Classify instructions, outcomes, alternatives, backups and examples before creating executable activities.', sourceRows },
    ],
  };
}

function normalizeWorkbook({ fileName, buffer, profileMappings }) {
  if (typeof fileName !== 'string' || fileName !== fileName.trim() || fileName.length > 255 || !/\.xlsx$/i.test(fileName) || /[\\/\u0000-\u001f\u007f]/.test(fileName)) throw invalid('Use a plain XLSX filename.');
  assertNoCredentials(fileName);
  const mappings = mappingList(profileMappings);
  let workbook;
  try { workbook = readXlsx(buffer); } catch (cause) {
    if (cause.code?.startsWith('TASK')) throw cause;
    throw invalid('The workbook is malformed or exceeds its safe parsing limits.');
  }
  const header = workbook.rows.find(row => row.row === 1);
  if (!header || COLUMNS.some(([column, label]) => header.cells[column].trim() !== label)) throw invalid('Keep the reviewed 26 source headers in A1:Z1.');
  const rows = workbook.rows.filter(row => row.row > 1 && Object.values(row.cells).some(value => value.trim()));
  if (rows.length < 14 || rows.length >= LIMITS.rows) throw invalid('Provide bounded source rows for all 14 reviewed workflow profiles.');
  const rowMap = new Map(rows.map(row => [row.row, row])), merged = new Map();
  for (const range of workbook.merges) {
    const [start, end] = range.match(/\d+/g).map(Number);
    if (end !== start + 1 || !rowMap.get(start)?.cells.F.trim() || !rowMap.has(end) || rowMap.get(end).cells.F.trim()
      || rowMap.get(start).cells.B !== rowMap.get(end).cells.B || rowMap.get(start).cells.D !== rowMap.get(end).cells.D || merged.has(end)) throw invalid(`Invalid Sub Task continuation merge ${range}.`);
    merged.set(end, start);
  }
  const groups = new Map(), codes = new Set();
  for (const row of rows) {
    const sourceTaskId = row.cells.B.trim(), sourceMainTask = cleanTitle(row.cells.D), priority = row.cells.C.trim();
    if (!registry.PROFILE_LIST.some(profile => profile.sourceTaskId === sourceTaskId)) throw invalid(`Row ${row.row}: map the source Task ID explicitly to the reviewed register before importing.`);
    if (!sourceMainTask || sourceMainTask.length > 180 || !['P1', 'P2', 'P3', 'P4'].includes(priority)) throw invalid(`Row ${row.row}: Main Task must be 1-180 characters and Priority must be an exact P1-P4 value.`);
    if (/^[=+@-]/.test(sourceTaskId) || /^[=@]/.test(sourceMainTask)) throw unsafe();
    if (!row.cells.F.trim() && !merged.has(row.row)) throw invalid(`Row ${row.row}: a blank Sub Task requires its actual merged continuation, not a guessed preceding title.`);
    const values = Object.values(row.cells);
    if (values.some((value, index) => /^(?:password|api[ _-]?key|client[ _-]?secret|access[ _-]?token)$/i.test(value.trim()) && values[index + 1]?.trim().length >= 4)) throw unsafe();
    codes.add(sourceTaskId);
    const groupKey = hash({ sourceTaskId, sourceMainTask });
    if (!groups.has(groupKey)) groups.set(groupKey, { groupKey, sourceTaskId, sourceMainTask, rows: [] });
    groups.get(groupKey).rows.push({ ...row, resolvedSubTask: merged.has(row.row) ? rowMap.get(merged.get(row.row)).cells.F : row.cells.F,
      mergedFrom: merged.has(row.row) ? 'F' + merged.get(row.row) : null });
  }
  if (codes.size !== 13 || groups.size !== 14) throw invalid('The reviewed source requires 13 Task IDs and 14 distinct code/title groups.');
  if (mappings.some(mapping => !groups.has(mapping.groupKey))) throw invalid('An explicit mapping references a group absent from this workbook.');
  const file = { fileName, sha256: hash(buffer), sheet: SHEET }, profiles = [], groupResults = [], used = new Set(), warnings = [];
  if (rows.some(row => row.hidden) || workbook.hiddenColumns) warnings.push(`Workbook filters and hidden rows or columns do not limit this import. All ${rows.length} source rows and all 26 columns are included for review.`);
  for (const group of groups.values()) {
    const candidates = registry.PROFILE_LIST.filter(profile => profile.sourceTaskId === group.sourceTaskId);
    const explicit = mappings.find(mapping => mapping.groupKey === group.groupKey);
    let profile = candidates.length === 1 ? candidates[0] : candidates.find(item => cleanTitle(item.name) === group.sourceMainTask);
    if (explicit) {
      const mapped = registry.profile(explicit.profileKey);
      if (mapped.sourceTaskId !== group.sourceTaskId || (profile && mapped.profileKey !== profile.profileKey)) throw invalid('The explicit profile mapping contradicts the reviewed source identity.');
      profile = mapped;
    }
    groupResults.push({ groupKey: group.groupKey, sourceTaskId: group.sourceTaskId, sourceMainTask: group.sourceMainTask,
      sourceRows: group.rows.map(row => row.row), profileKey: profile?.profileKey || null, requiresMapping: !profile });
    if (!profile) { warnings.push(`Source rows ${group.rows.map(row => row.row).join(', ')} require an explicit report-profile mapping.`); continue; }
    if (used.has(profile.profileKey) || !group.rows.length) throw invalid(`Profile ${profile.profileKey} requires its own nonempty source row group.`);
    used.add(profile.profileKey);
    const priorities = new Set(group.rows.map(row => row.cells.C.trim()));
    if (priorities.size !== 1) throw invalid(`Profile ${profile.profileKey} has conflicting source priorities.`);
    const sourceRows = group.rows.map(row => row.row);
    const definition = contracts.definition({ schemaVersion: 1, profileKey: profile.profileKey,
      name: group.sourceMainTask, priority: [...priorities][0], source: { ...file, rowStart: Math.min(...sourceRows), rowEnd: Math.max(...sourceRows) },
      policy: {}, activities: [] }).value;
    const item = { profileKey: profile.profileKey, name: definition.name, sourceTaskId: group.sourceTaskId,
      variantKey: profile.variantKey, sourceRows, sourceRowsDetail: group.rows, definition,
      ...classify(group.rows, definition) };
    item.sourceContentHash = hash(semantic(item));
    if (Buffer.byteLength(JSON.stringify(item), 'utf8') > LIMITS.profileBytes) throw invalid(`Profile ${profile.profileKey} exceeds the supported source content limit.`);
    profiles.push(item);
  }
  profiles.sort((a, b) => a.profileKey.localeCompare(b.profileKey));
  groupResults.sort((a, b) => a.groupKey.localeCompare(b.groupKey));
  const result = { file, summary: { profileCount: profiles.length, sourceTaskIdCount: codes.size, rowCount: rows.length },
    profiles, groups: groupResults, warnings, canCommit: profiles.length === 14, profileMappings: mappings };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > LIMITS.sourceBytes) throw invalid('The normalized workbook exceeds its supported source content limit.');
  return result;
}

function diffSource(before, after) {
  if (!before) return { status: 'NEW', changes: [], totalChanges: 0 };
  if (before.sourceContentHash === after.sourceContentHash) return { status: 'UNCHANGED', changes: [], totalChanges: 0 };
  const changes = []; let totalChanges = 0;
  function excerpts(a, b) {
    let first = 0;
    while (first < Math.min(a.length, b.length) && a[first] === b[first]) first++;
    const start = Math.max(0, first - 120);
    const excerpt = value => (start ? '…' : '') + value.slice(start, start + 500) + (value.length > start + 500 ? '…' : '');
    return { before: excerpt(a), after: excerpt(b), truncated: start > 0 || a.length > 500 || b.length > 500 };
  }
  const previous = before.sourceRowsDetail || [];
  for (let index = 0; index < Math.max(previous.length, after.sourceRowsDetail.length); index++) {
    const a = previous[index], b = after.sourceRowsDetail[index];
    for (const [column, label, field] of COLUMNS) if ((a?.cells[column] ?? null) !== (b?.cells[column] ?? null)) {
      totalChanges++;
      if (changes.length < 80) changes.push({ field, label, column, ...excerpts(a?.cells[column] ?? '', b?.cells[column] ?? ''),
        sourceRows: [a?.row, b?.row].filter(Boolean) });
    }
    if (Boolean(a?.mergedFrom) !== Boolean(b?.mergedFrom)) { totalChanges++; if (changes.length < 80) changes.push({ field: 'mergedContinuation', before: a?.mergedFrom || null, after: b?.mergedFrom || null, sourceRows: [a?.row, b?.row].filter(Boolean) }); }
  }
  return { status: 'CHANGED', changes, totalChanges };
}

module.exports = { LIMITS, COLUMNS, SHEET, hash, mappingList, semantic, classify, readXlsx, normalizeWorkbook, diffSource };
