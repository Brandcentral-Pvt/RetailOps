'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {errorFacts,technicalFailure}=require('../services/rulesV2/executionDiagnostics');
test('nested driver errors are distinguished without exposing raw database messages',()=>{
  for(const [nested,expected] of [
    [{originalError:{info:{number:1222}}},'RULES_DATABASE_LOCK_TIMEOUT'],
    [{precedingErrors:[{number:1205}]},'RULES_DATABASE_DEADLOCK'],
    [{code:'ETIMEOUT'},'RULES_QUERY_TIMEOUT'],
    [{code:'ECONNCLOSED'},'RULES_DATABASE_CONNECTION_UNAVAILABLE'],
    [{code:'RULES_RUN_TIMEOUT'},'RULES_RUN_TIMEOUT']
  ]){
    const cause={code:'TASKS_R5_SCHEMA_UNAVAILABLE',cause:nested,message:'private SQL text'};
    assert.deepEqual(technicalFailure(cause),{code:expected,retryable:true});
    assert.doesNotMatch(JSON.stringify(errorFacts(cause)),/private SQL text/);
  }
  assert.deepEqual(technicalFailure({code:'TASKS_R5_AFFECTED_SCHEMA_UNAVAILABLE'}),{code:'RULES_SCHEMA_UNAVAILABLE',retryable:true});
  assert.deepEqual(technicalFailure({code:'TASKS_CONTROL_UNAVAILABLE'}),{code:'RULES_TASK_RUNTIME_UNAVAILABLE',retryable:true});
  assert.equal(technicalFailure({code:'TASKS_DATABASE_UNAVAILABLE'}),null);
});
test('diagnostic traversal terminates on cyclic errors',()=>{
  const cause={code:'EREQUEST',number:1222};cause.cause=cause;
  assert.deepEqual(errorFacts(cause),{codes:['EREQUEST'],numbers:[1222]});
});
