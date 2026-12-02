'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const reader = require('../services/tasks/workbookReader');
const registry = require('../services/tasks/profileRegistry');
const fixture = require('./fixtures/tasksRebuildR3Workbook.cjs');
const fileName = 'BC_Daily_Ops_14_Master(Trainer).xlsx';
const parse = (buffer, extra = {}) => reader.normalizeWorkbook({ fileName, buffer, ...extra });
const original = fixture.workbook();
const bad = work => assert.throws(work, error => error.code === 'TASKS_WORKBOOK_INVALID' && error.status === 400);

test('reviewed source reconciles all92 rows,13 codes,14 stable profiles and distinct priorities', async () => {
  const value = parse(await original), source = fixture.sourceRows();
  assert.deepEqual(value.summary, { profileCount: 14, sourceTaskIdCount: 13, rowCount: 92 });
  assert.equal(value.canCommit, true);
  assert.match(value.file.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(value.profiles.map(row => row.profileKey).sort(), registry.PROFILE_LIST.map(row => row.profileKey).sort());
  const retained = value.profiles.flatMap(profile => profile.sourceRowsDetail).sort((a, b) => a.row - b.row);
  for (const row of retained) assert.deepEqual(Object.values(row.cells), source[row.row - 1], `Source row ${row.row}`);
  for (const profile of value.profiles) {
    assert.equal(profile.definition.priority, registry.profile(profile.profileKey).sourcePriority);
    assert.equal(profile.definition.source.sha256, value.file.sha256);
    assert.equal(profile.definition.source.rowStart, Math.min(...profile.sourceRows));
    assert.deepEqual(profile.definition.activities, []);
    assert.ok(Object.values(profile.definition.policy).every(value => value === null));
    assert.equal(profile.readiness.executionReady, false);
    assert.ok(profile.unresolved.some(row => row.field === 'activities'));
    assert.ok(profile.suggestions.every(row => row.applied === false));
    assert.equal(profile.importedFields.length, 26);
  }
});

test('F42:F43 retains its merged title and both SOPs without creating a mandatory backup action', async () => {
  const value = parse(await original), profile = value.profiles.find(row => row.profileKey === 'DF_ORDER_OPERATIONS');
  const continuation = profile.sourceRowsDetail.find(row => row.row === 43);
  assert.equal(continuation.cells.F, '');
  assert.equal(continuation.mergedFrom, 'F42');
  assert.match(continuation.resolvedSubTask, /Backup Process/);
  assert.match(continuation.cells.G, /before 1:30 PM/);
  assert.ok(profile.proseRules.some(row => row.kind === 'BACKUP' && row.row === 42));
  assert.ok(profile.proseRules.some(row => row.kind === 'SCHEDULE' && row.row === 43));
  assert.deepEqual(profile.definition.activities, []);
  const manual = value.profiles.find(row => row.profileKey === 'MANAGEMENT_REQUEST');
  assert.equal(manual.sourceRowsDetail.find(row => row.row === 59).cells.E, 'Review management assigned tasks');
  assert.ok(manual.sourceRowsDetail.every(row => row.cells.G === ''));
});

test('group reordering changes file provenance while preserving semantic profile identities', async () => {
  const a = parse(await original), b = parse(await fixture.workbook({ reorderGroups: true }));
  assert.notEqual(a.file.sha256, b.file.sha256);
  for (const profile of a.profiles) {
    const other = b.profiles.find(row => row.profileKey === profile.profileKey);
    assert.equal(profile.sourceContentHash, other.sourceContentHash, profile.profileKey);
    assert.equal(reader.diffSource(profile, other).status, 'UNCHANGED');
  }
  assert.notDeepEqual(a.profiles[0].sourceRows, b.profiles[0].sourceRows);
});

test('a changed SOP, an added source row and a removed source row affect only their owning profile', async () => {
  const before = parse(await original);
  const mutations = [
    rows => { rows[1][6] += '\nReviewed follow-up instruction.'; },
    rows => { rows.splice(2, 0, ['1', 'DLY-001', 'P1', 'Top ASIN Performance Monitoring', '', 'New reviewed instruction', 'Record the newly approved output.', ...Array(19).fill('')]); },
    rows => { rows.splice(5, 1); },
  ];
  const counts = [92, 93, 91];
  for (let index = 0; index < mutations.length; index++) {
    const after = parse(await fixture.workbook({ mutateRows: mutations[index] }));
    assert.equal(after.summary.rowCount, counts[index]);
    assert.deepEqual(after.profiles.filter(profile => profile.sourceContentHash !== before.profiles.find(row => row.profileKey === profile.profileKey).sourceContentHash)
      .map(profile => profile.profileKey), ['TOP_ASIN_MONITORING']);
    const diff = reader.diffSource(before.profiles.find(row => row.profileKey === 'TOP_ASIN_MONITORING'), after.profiles.find(row => row.profileKey === 'TOP_ASIN_MONITORING'));
    assert.equal(diff.status, 'CHANGED'); assert.ok(diff.totalChanges > 0);
  }
});

test('report titles use the reviewed exact crosswalk or an explicit group mapping, never encounter order', async () => {
  const buffer = await fixture.workbook({ mutateRows(rows) {
    for (const row of rows) if (row[3] === 'Daily Business Report (1)\nTL-SWAGAT') row[3] = 'A renamed business report';
  } });
  const pending = parse(buffer), group = pending.groups.find(row => row.requiresMapping);
  assert.equal(pending.canCommit, false); assert.equal(group.sourceTaskId, 'DLY-0012');
  const resolved = parse(buffer, { profileMappings: [{ groupKey: group.groupKey, profileKey: 'ADS_WALLET_REPORT' }] });
  assert.equal(resolved.canCommit, true); assert.equal(resolved.profiles.length, 14);
  bad(() => parse(buffer, { profileMappings: [{ groupKey: group.groupKey, profileKey: 'GMS_DAILY_REPORT' }] }));
  const known = parse(await original).groups.find(row => row.profileKey === 'ADS_WALLET_REPORT');
  bad(() => parse(awaitValue, { profileMappings: [{ groupKey: known.groupKey, profileKey: 'GMS_DAILY_REPORT' }] }));
});

// Populated after the Promise above resolves, for synchronous rejection cases.
let awaitValue;
test.before(async () => { awaitValue = await original; });

test('blank ownership and policy cells stay unresolved; hidden rows remain visible in source review', async () => {
  const result = parse(await fixture.workbook({ mutateSheet(sheet) { sheet.getRow(2).hidden = true; } }));
  assert.equal(result.summary.rowCount, 92);
  assert.ok(result.warnings.some(value => /hidden rows/.test(value)));
  const source = result.profiles.find(row => row.profileKey === 'TOP_ASIN_MONITORING');
  assert.equal(source.sourceRowsDetail[0].hidden, true);
  assert.ok(source.unresolved.some(row => row.field === 'assignment.ownerId'));
  assert.equal(source.definition.policy.schedule, null);
  assert.equal(source.definition.policy.deadlines, null);
});

test('malformed, oversized, formula, unexpected sheet and credential uploads fail without echoing secrets', async () => {
  bad(() => parse(Buffer.from('not a workbook')));
  bad(() => parse(Buffer.alloc(reader.LIMITS.fileBytes + 1)));
  bad(() => parse(awaitValue, { fileName: '../source.xlsx' }));
  for (const mutateSheet of [
    sheet => { sheet.getCell('G2').value = { formula: '1+1', result: 2 }; },
    (_sheet, book) => { book.addWorksheet('Extra', { state: 'hidden' }); },
    sheet => { sheet.getCell('G2').value = 'password: private-value-never-return'; },
    sheet => { sheet.getCell('G2').value = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz12345'; },
    sheet => { sheet.unMergeCells('F42:F43'); },
  ]) {
    const buffer = await fixture.workbook({ mutateSheet });
    assert.throws(() => parse(buffer), error => error.code === 'TASKS_WORKBOOK_INVALID' && !error.message.includes('private-value'));
  }
});

test('macro parts, external relationships, XML entities and decompression bombs are rejected before extraction', async () => {
  for (const mutate of [
    parts => parts.set('xl/vbaProject.bin', Buffer.from('macro')),
    parts => parts.set('xl/_rels/workbook.xml.rels', parts.get('xl/_rels/workbook.xml.rels').toString().replace('</Relationships>', '<Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://example.invalid/private" TargetMode="External"/></Relationships>')),
    parts => parts.set('xl/worksheets/sheet1.xml', parts.get('xl/worksheets/sheet1.xml').toString().replace('<worksheet', '<!DOCTYPE worksheet [<!ENTITY secret SYSTEM "file:///private">]><worksheet')),
    parts => parts.set('xl/worksheets/sheet1.xml', '<worksheet>'),
  ]) {
    const parts = await fixture.parts(await original); mutate(parts); bad(() => parse(fixture.zip(parts)));
  }
  const parts = await fixture.parts(await original);
  parts.set('docProps/custom.xml', '<x>' + 'A'.repeat(512 * 1024) + '</x>');
  bad(() => parse(fixture.zip(parts, { compress: true })));
  const entries = [...await fixture.parts(await original)]; entries.push(entries[0]);
  bad(() => parse(fixture.zip(entries)));
});

test('ordinary login instructions stay source data and do not become an external action', async () => {
  const value = parse(await fixture.workbook({ mutateRows(rows) { rows[1][6] += '\nLog in with your password. Never share it.'; } }));
  assert.equal(value.canCommit, true);
  assert.deepEqual(value.profiles.find(row => row.profileKey === 'TOP_ASIN_MONITORING').definition.activities, []);
});
