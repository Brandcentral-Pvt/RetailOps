import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {specialistManagerLocation} from '../workflowWorkspace.mjs';
const require=createRequire(import.meta.url);
const policy=require('../../../../../backend/services/tasks/r14OperationsPolicy.js');
test('every canonical workflow has the exact backend-defined specialist manager destination',()=>{
 assert.equal(policy.profiles.length,14);
 for(const profile of policy.profiles)assert.equal(specialistManagerLocation(profile.profileKey),policy.route(profile,'management'));
 assert.equal(specialistManagerLocation('UNKNOWN'),null);
 assert.equal(specialistManagerLocation('__proto__'),null);
});
