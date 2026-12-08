'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchConfiguration } = require('../services/rulesV2/readiness');

test('readiness mirrors API startup defaults and local PM2 worker selection', () => {
  const defaults = { globalAutomation:true, rulesDispatch:false, primary:true, eligibleHere:false };
  assert.deepEqual(dispatchConfiguration({}), defaults);
  const on = { RULES_V2_DISPATCH_ENABLED: 'true' };
  assert.deepEqual(dispatchConfiguration(on), { ...defaults, rulesDispatch:true, eligibleHere:true });
  assert.equal(dispatchConfiguration({ ...on, NODE_APP_INSTANCE:'0' }).eligibleHere,true);
  assert.equal(dispatchConfiguration({ ...on, NODE_APP_INSTANCE:'1' }).eligibleHere,false);
  assert.equal(dispatchConfiguration({ ...on, AUTOMATION_ENABLED:'false' }).eligibleHere,false);
  // Only the exact lowercase literal false disables global automation at API startup.
  assert.equal(dispatchConfiguration({ ...on, AUTOMATION_ENABLED:'FALSE' }).eligibleHere,true);
  assert.equal(dispatchConfiguration({ RULES_V2_DISPATCH_ENABLED:'TRUE' }).eligibleHere,false);
});
