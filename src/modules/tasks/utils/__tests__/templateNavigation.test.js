import test from 'node:test';
import assert from 'node:assert/strict';
import { isVersionedTemplate, templateDetailLocation, templateEditLocation, templateRunLocation } from '../templateNavigation.js';

test('only server generation metadata routes a template into Studio', () => {
  assert.equal(isVersionedTemplate({ Id: 'RPL-new', viewKey: 'BUY_BOX_V1' }), false);
  assert.equal(isVersionedTemplate({ Id: 'legacy', isReplacement: 'true' }), false);
  assert.equal(isVersionedTemplate({ Id: 'versioned', isReplacement: true }), true);
});

test('versioned template edit, clone and run stay on the pinned version destination', () => {
  const template = { Id: 'v-template', isReplacement: true, latestVersionId: 'v3' };
  assert.equal(templateDetailLocation(template), '/tasks/templates/v-template?version=v3');
  assert.equal(templateEditLocation(template), '/tasks/templates/v-template?version=v3&action=edit');
  assert.equal(templateEditLocation(template, 'clone'), '/tasks/templates/v-template?version=v3&action=clone');
  assert.equal(templateRunLocation(template), '/tasks/templates/v-template?version=v3');
  assert.equal(templateDetailLocation(template, { versionId: 'v1' }), '/tasks/templates/v-template?version=v1');
});

test('existing templates preserve compatible editor, clone, and creation destinations', () => {
  const template = { Id: 'legacy id', isReplacement: false };
  assert.equal(templateDetailLocation(template), '/tasks/templates/legacy%20id');
  assert.equal(templateEditLocation(template), '/tasks/templates?taskSystem=existing&edit=legacy+id');
  assert.equal(templateEditLocation(template, 'clone'), '/tasks/templates?taskSystem=existing&clone=legacy+id');
  assert.equal(templateRunLocation(template), '/tasks/operations?template=legacy+id&new=1');
});

test('missing identities and unsupported editor actions fail instead of opening another template', () => {
  assert.throws(() => templateDetailLocation({}), /identity/);
  assert.throws(() => templateEditLocation({ Id: 't' }, 'delete'), /Unsupported/);
  assert.throws(() => templateRunLocation({}), /identity/);
});
