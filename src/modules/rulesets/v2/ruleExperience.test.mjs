import test from 'node:test';
import assert from 'node:assert/strict';
import { RULE_STARTERS, starterForQuery, starterQuery, conditionStats, automationLabel } from './ruleExperience.mjs';

test('all supported creation shortcuts use the same inline builder',()=>{
  assert.deepEqual(RULE_STARTERS.map(item=>item.action),['REPORT','CREATE_TASK','SEND_ALERT']);
  for(const item of RULE_STARTERS) {
    const query=starterQuery(item.action);
    assert.equal(query.mode,'new');
    assert.equal(starterForQuery(query.action),item.action);
  }
  for(const value of [null,undefined,'unknown','__proto__']) assert.equal(starterForQuery(value),'REPORT');
  assert.deepEqual(starterQuery('unavailable'),{mode:'new'});
});

test('configuration summary counts leaf conditions without suggesting validation is complete',()=>{
  assert.deepEqual(conditionStats({mode:'ALL',children:[{field:'stock'},
    {mode:'ANY',children:[{field:''},{field:'rating'}]}]}),{count:3,selected:2});
  assert.deepEqual(conditionStats({field:''}),{count:1,selected:0});
  assert.deepEqual(conditionStats({mode:'ALL',children:[]}),{count:0,selected:0});
});

test('automation badges distinguish an approved trigger from actual running or stale automation',()=>{
  const current={dispatchEnabled:true,ruleApprovalCurrent:true,binding:{enabled:true,
    config:{kind:'SCHEDULE',calendarRevision:7}}};
  assert.equal(automationLabel(null).label,'Loading settings');
  assert.equal(automationLabel({...current,binding:null}).label,'Not configured');
  assert.equal(automationLabel({...current,binding:{...current.binding,enabled:false}}).label,'Stopped');
  assert.equal(automationLabel({...current,dispatchEnabled:false}).label,'Dispatch disabled');
  assert.equal(automationLabel({...current,ruleApprovalCurrent:false}).label,'Approval required');
  assert.equal(automationLabel({...current,binding:{...current.binding,planningFailureCode:'CALENDAR_CHANGED'}}).label,'Planning needs review');
  assert.equal(automationLabel(current,{revision:8}).label,'Calendar changed');
  assert.equal(automationLabel(current,{revision:7}).label,'Trigger approved');
  assert.equal(automationLabel({...current,binding:{enabled:true,config:{kind:'POST_SYNC'}}}).label,'Trigger approved');
});
