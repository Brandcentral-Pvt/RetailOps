import test from 'node:test';
import assert from 'node:assert/strict';
import { rulesetDetailUrl } from './ruleLinks.mjs';

test('Task origin opens the V2 rule in the unified workspace', () => {
  assert.equal(rulesetDetailUrl('rule-123'), '/rule-sets?rule=rule-123');
  assert.equal(rulesetDetailUrl('rule with / delimiter'), '/rule-sets?rule=rule%20with%20%2F%20delimiter');
  assert.equal(rulesetDetailUrl(''), '/rule-sets');
  assert.equal(rulesetDetailUrl(null), '/rule-sets');
});

test('notification deep link pins exact authorized run',()=>{
 assert.equal(rulesetDetailUrl('rule-123','run/456'),'/rule-sets?rule=rule-123&run=run%2F456');
 assert.equal(rulesetDetailUrl(null,'run-1'),'/rule-sets');
});
