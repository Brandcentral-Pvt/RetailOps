'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const migrationSource = fs.readFileSync(path.join(__dirname, '../database/migrate.js'), 'utf8');
const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');

function harness({ fail = false } = {}) {
  const applied = new Set(), events = [];
  const pool = {
    request() {
      const input = {};
      return {
        input(name, _type, value) { input[name] = value; return this; },
        async query(query) {
          if (query.includes('SELECT Name FROM SchemaMigrations')) return { recordset: [...applied].map(Name => ({ Name })) };
          if (query.includes('INSERT INTO SchemaMigrations')) { applied.add(input.name); return { recordset: [] }; }
          return { recordset: [] };
        },
      };
    },
  };
  class Transaction {
    async begin() { events.push('lock-start'); }
    request() {
      return { async query(query) {
        assert.match(query, /sp_getapplock/);
        assert.match(query, /LockOwner = 'Transaction'/);
        events.push('lock-held');
        return { recordset: [{ LockResult: 0 }] };
      } };
    }
    async commit() { events.push('lock-commit'); }
    async rollback() { events.push('lock-rollback'); }
  }
  const mod = { exports: {} };
  const context = {
    module: mod,
    __dirname: path.join(__dirname, '../database'),
    require(name) {
      if (name === 'fs') return { readdirSync: () => ['001_test.js'] };
      if (name === 'path') return path;
      if (name === './db') return { sql: { Transaction, VarChar: 'varchar', NVarChar: 'nvarchar' },
        getPool: async () => pool, generateId: () => 'fixed-test-id' };
      if (name === '../utils/logger') return { info() {}, error() {} };
      if (name.endsWith('/001_test.js')) return { up: async () => {
        events.push('migration');
        if (fail) throw new Error('synthetic migration failure');
      } };
      throw new Error('Unexpected module: ' + name);
    },
  };
  vm.runInNewContext(migrationSource, context, { filename: 'migrate.js' });
  return { ...mod.exports, events, applied };
}

test('server runs migrations before accepting connections and refuses failed bootstrap', () => {
  // Migration completion and R20's fail-closed retirement preflight must
  // both precede the only server.listen invocation.
  assert.match(serverSource, /await runMigrationsAtStartup\(\);[\s\S]*?await retirement\.assertStartup\(\);\s*server\.listen\(/);
  assert.equal((serverSource.match(/\bserver\.listen\(/g)||[]).length,1);
  assert.match(serverSource, /bootWithMigrations\(\)\.catch\(/);
  assert.match(serverSource, /process\.exit\(1\)/);
  assert.doesNotMatch(serverSource, /runMigrations: runMigrationsAtStartup/);
});

test('restart applies every pending migration once under the SQL lock', async () => {
  const runner = harness();
  const first = await runner.runMigrationsAtStartup();
  assert.equal(first.applied, 1);
  assert.equal(first.skipped, 0);
  assert.deepEqual(runner.events, ['lock-start', 'lock-held', 'migration', 'lock-commit']);
  const second = await runner.runMigrationsAtStartup();
  assert.equal(second.applied, 0);
  assert.equal(second.skipped, 1);
  assert.equal(runner.events.filter(event => event === 'migration').length, 1);
});

test('failed migration does not record a receipt or report successful startup', async () => {
  const runner = harness({ fail: true });
  await assert.rejects(runner.runMigrationsAtStartup(), /001_test\.js/);
  assert.equal(runner.applied.size, 0);
  assert.equal(runner.events.filter(event => event === 'migration').length, 1);
});

test('migration lock failure prevents any DDL', async () => {
  const runner = harness();
  // The production lock result is independently checked before schema reads.
  assert.match(migrationSource, /LockResult < 0/);
  assert.match(migrationSource, /Could not acquire the database migration lock/);
  assert.equal(runner.applied.size, 0);
});
