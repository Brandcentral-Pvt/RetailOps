import {test} from 'node:test';
import assert from 'node:assert/strict';
import {historicalTaskLocation} from '../retiredNavigation.mjs';
test('existing and foundation bookmarks preserve the exact historical identity',()=>{
 for(const system of ['existing','versioned'])for(const field of ['task','taskId','id','instanceId'])assert.equal(historicalTaskLocation(new URLSearchParams({taskSystem:system,[field]:'old record'})),'/tasks/archive?task=old%20record');
 assert.equal(historicalTaskLocation(new URLSearchParams('taskSystem=existing')),null);
 assert.equal(historicalTaskLocation(new URLSearchParams('taskSystem=canonical&task=canonical-id')),null);
 assert.equal(historicalTaskLocation(new URLSearchParams('task=unknown')),null);
});
