'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const experience = require('../services/pems/templateExperience');
const sql = { VarChar: () => 'varchar' };

test('draft and active filters preserve boolean false from HTTP query strings', () => {
  for (const value of [false, 'false', 0, '0']) assert.equal(experience.activeFilter(value), 0);
  for (const value of [true, 'true', 1, '1']) assert.equal(experience.activeFilter(value), 1);
  assert.equal(experience.activeFilter(undefined), undefined);
  for (const value of ['yes', [], {}]) assert.throws(() => experience.activeFilter(value), { status: 400 });
});
test('generation filters reject arbitrary SQL and keep pre-migration compatibility explicit', () => {
  assert.equal(experience.generationClause('legacy', false), '');
  assert.equal(experience.generationClause('replacement', false), ' AND 1=0');
  for (const value of ["legacy' OR 1=1", [], {}]) assert.throws(() => experience.generation(value), { status: 400 });
});
test('any stored version blocks writes from the earlier engine after acquiring template identity lock', async () => {
  const statements = [];
  const db = { request: () => ({ input() { return this; }, async query(statement) {
    statements.push(statement);
    if (statement.includes('OBJECT_ID')) return { recordset: [{ versionTableId: 123 }] };
    if (statement.includes('WITH (UPDLOCK,HOLDLOCK)')) return { recordset: [{ Id: 't1' }] };
    return { recordset: [{ Id: 'draft-version' }] };
  } }) };
  await assert.rejects(experience.assertLegacy(db, sql, 't1'), { status: 409, code: 'TASK_TEMPLATE_STUDIO_REQUIRED' });
  assert.ok(statements[1].includes('UPDLOCK,HOLDLOCK'));
});
test('installations without version storage do not query missing tables', async () => {
  let calls = 0;
  const db = { request: () => ({ query: async () => { calls++; return { recordset: [{ versionTableId: null }] }; } }) };
  await experience.assertLegacy(db, sql, 'old-task-template');
  assert.equal(calls, 1);
});
