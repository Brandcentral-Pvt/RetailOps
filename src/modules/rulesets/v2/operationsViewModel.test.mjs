import test from 'node:test';
import assert from 'node:assert/strict';
import {operationsContractCurrent} from './operationsViewModel.mjs';
const summary={total:1,approved:1,attention:0,manual:0,stopped:0,active:1,paused:0,scheduled:1,postSync:0,running:0,due:0,failed:0};
const row={id:'r1',revision:3,draftVersion:1,stopGeneration:1};
test('overview contract accepts real zero counts and current fences',()=>{
  assert.equal(operationsContractCurrent({summary,rules:[row]}),true);
  assert.equal(operationsContractCurrent({summary:{...summary,total:0,approved:0,active:0,scheduled:0},rules:[]}),true);
});
test('older or partial responses cannot enable new filters and mutations',()=>{
  assert.equal(operationsContractCurrent({summary:{total:1,approved:1,attention:0,manual:0,stopped:0},rules:[row]}),false);
  assert.equal(operationsContractCurrent({summary:{...summary,due:null},rules:[row]}),false);
  assert.equal(operationsContractCurrent({summary,rules:[{id:'r1',ruleState:'ACTIVE'}]}),false);
  assert.equal(operationsContractCurrent({summary,rules:[{...row,revision:'3'}]}),false);
  assert.equal(operationsContractCurrent(null),false);
});
