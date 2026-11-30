'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  parseSellerCsv, SellerImportError, MAX_FILE_BYTES, MAX_ROWS, templateCsv, issuesCsv,
} = require('../services/sellerImportCsv');

const header = 'name,sellerId,marketplace,email,managerIds,managerEmails';
const csv = (line = 'New Store,000123,amazon.in,contact@example.test,manager-1,') => `${header}\n${line}\n`;
const rejected = input => assert.throws(() => parseSellerCsv(input), error => error instanceof SellerImportError && error.status === 400);

test('seller CSV preserves quoted fields, escaped quotes, UTF-8 BOM, logical records and string identities', () => {
  const source = '\ufeffStore Name,Seller ID,Marketplace,Email,Manager IDs,Manager Emails\r\n'
    + '"Arcadia, ""Home""\nCollection",000123,Amazon India,contact@example.test,"manager-1;manager-2",\r\n';
  const parsed = parseSellerCsv(Buffer.from(source));
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0], {
    row: 2, name: 'Arcadia, "Home"\nCollection', sellerId: '000123', marketplace: 'amazon.in',
    email: 'contact@example.test', managerIds: ['manager-1', 'manager-2'], managerEmails: [], errors: [],
  });
  assert.equal(parsed.sourceSha256, createHash('sha256').update(Buffer.from(source)).digest('hex'));
});

test('seller CSV accounts for blank records without silently dropping incomplete seller rows', () => {
  const parsed = parseSellerCsv(`${header}\n\n,,,,,\nValid Store,ID-1,ajio,,,\n,ID-2,myntra,,,\n`);
  assert.deepEqual(parsed.rows.map(row => row.row), [4, 5]);
  assert.equal(parsed.rows[0].errors.length, 0);
  assert.ok(parsed.rows[1].errors.some(error => error.column === 'name'));
  assert.equal(parsed.rows[1].sellerId, 'ID-2');
});

test('seller CSV validates required identity, marketplace, contact and manager references per row', () => {
  const parsed = parseSellerCsv(`${header}\nGood Store,,amazon.in,invalid-mail,,\nOther Store,ID-2,unsupported,,,\n`);
  assert.equal(parsed.rows.length, 2);
  assert.ok(parsed.rows[0].errors.some(error => error.column === 'sellerId'));
  assert.ok(parsed.rows[0].errors.some(error => error.column === 'email'));
  assert.ok(parsed.rows[1].errors.some(error => error.column === 'marketplace'));
  const managers = parseSellerCsv(csv('Good Store,ID-3,ajio,,,manager@example.test;other@example.test')).rows[0];
  assert.equal(managers.errors.length, 0);
  assert.deepEqual(managers.managerEmails, ['manager@example.test', 'other@example.test']);
});

test('seller CSV rejects malformed, duplicate, missing and privileged header contracts', () => {
  for (const input of [
    '', '\n', 'name,sellerId\nStore,ID-1\n',
    'name,Store Name,sellerId,marketplace\nOne,Two,ID-1,ajio\n',
    'name,sellerId,marketplace,liveSyncClientSecret\nStore,ID-1,ajio,secret\n',
    'name,sellerId,marketplace,status\nStore,ID-1,ajio,Active\n',
    `${header}\n"Unclosed,ID-1,ajio,,,`,
    `${header}\n"Store"extra,ID-1,ajio,,,`,
    `${header}\nBad"quote,ID-1,ajio,,,`,
    Buffer.from([0xff, 0xfe, 0x00, 0x61]),
  ]) rejected(input);
});

test('seller CSV exposes row width errors and bounds bytes and data records before staging', () => {
  const wrongWidth = parseSellerCsv(`${header}\nStore,ID-1,ajio\n`);
  assert.ok(wrongWidth.rows[0].errors.length > 0);
  assert.equal(MAX_FILE_BYTES, 2 * 1024 * 1024);
  assert.equal(MAX_ROWS, 1000);
  rejected(Buffer.alloc(MAX_FILE_BYTES + 1, 'a'));
  const rows = Array.from({ length: MAX_ROWS }, (_, index) => `Store ${index},ID-${index},ajio,,,`);
  assert.equal(parseSellerCsv(`${header}\n${rows.join('\n')}`).rows.length, MAX_ROWS);
  rejected(`${header}\n${rows.join('\n')}\nOverflow,ID-overflow,ajio,,,`);
});

test('seller CSV template round-trips its documented headers and ordinary identity fields', () => {
  const template = templateCsv();
  assert.equal(typeof template, 'string');
  assert.equal(template.trim().split(/\r?\n/).length, 1, 'The downloadable template must not contain a sample seller that could be accidentally created');
  const parsed = parseSellerCsv(template + 'User Supplied Store,000123,amazon.in,user@example.test,manager-1,\r\n');
  assert.equal(parsed.rows.length, 1);
  assert.ok(parsed.rows.every(row => row.name && row.sellerId && row.marketplace));
  assert.ok(parsed.rows.every(row => row.errors.length === 0));
});

test('seller error CSV quotes source values and neutralizes spreadsheet formulas in all exported text', () => {
  const report = issuesCsv([{
    row: 2, name: '=HYPERLINK("https://invalid.test")', sellerId: ' +COMMAND', marketplace: 'amazon.in',
    errors: [{ column: '@column', code: 'validation_error', message: '\t=COMMAND, with "quotes"' }],
  }]);
  assert.equal(typeof report, 'string');
  assert.ok(report.startsWith('\ufeff'));
  for (const escaped of ["'=HYPERLINK", "' +COMMAND", "'@column", "'\t=COMMAND"]) assert.ok(report.includes(escaped), escaped);
  assert.ok(report.includes('""https://invalid.test""'));
  assert.ok(report.includes('""quotes""'));
  assert.ok(report.includes('\r\n'));
  const controlled = issuesCsv([{row: 3, name: '\u0001=COMMAND', sellerId: 'SAFE-ID', marketplace: 'ajio', errors: [{column:'name',code:'invalid_name',message:'Remove control characters.'}]}]);
  assert.ok(controlled.includes("'\u0001=COMMAND"), 'Rejected source fields with leading controls must remain spreadsheet text in error downloads');
});

test('seller onboarding HTTP rejects client-supplied replacement rows and privileged staging fields before SQL access', async () => {
  const dbPath=require.resolve('../database/db'),servicePath=require.resolve('../services/sellerImportService'),controllerPath=require.resolve('../controllers/sellerImportController');
  const saved=[dbPath,servicePath,controllerPath].map(id=>[id,require.cache[id]]);
  let poolReads=0,serviceCalls=0;
  require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{sql:{},getPool:async()=>{poolReads++;return {};}}};
  require.cache[servicePath]={id:servicePath,filename:servicePath,loaded:true,exports:{stageImport:async()=>{serviceCalls++;},confirmImport:async()=>{serviceCalls++;}}};
  delete require.cache[controllerPath];
  try {
    const controller=require(controllerPath);
    const invoke=async(method,body)=>{
      const res={statusCode:200,headers:{},set(key,value){this.headers[key]=value;return this;},status(value){this.statusCode=value;return this;},json(value){this.body=value;return this;}};
      await controller[method]({params:{importId:'reviewed-batch'},query:{},body},res);
      assert.equal(res.statusCode,400);assert.equal(res.body.success,false);assert.equal(res.headers['Cache-Control'],'private, no-store');
    };
    await invoke('confirm',{rows:[{name:'Unreviewed replacement',sellerId:'NEW-SECRET'}]});
    await invoke('stage',{fileName:'sellers.csv',csv:csv(),liveSyncClientSecret:'must-not-pass'});
    await invoke('stage',{fileName:'sellers.csv',csv:[],rows:[]});
    assert.equal(poolReads,0);assert.equal(serviceCalls,0);
  } finally {
    for(const [id,previous] of saved){if(previous)require.cache[id]=previous;else delete require.cache[id];}
  }
});
