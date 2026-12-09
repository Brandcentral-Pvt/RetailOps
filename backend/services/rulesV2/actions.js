'use strict';

const { invalid } = require('./sourceDates');

// An action declaration describes the local receipt committed with a matched item.
// REPORT has no external side effects. Its receipt identity is (run, catalog item, action).
const registry = new Map([
  ['REPORT', { receipt: 'REPORT' }],
  ['CREATE_TASK', { receipt: 'CREATE_TASK' }],
  ['SEND_ALERT', { receipt: 'SEND_ALERT' }],
]);
const actions = Object.freeze([...registry.keys()]);

function taskOptions(action, task, validateId) {
  if (action !== 'CREATE_TASK') return {};
  if (!task || typeof task !== 'object' || Array.isArray(task) ||
      Object.keys(task).some(key => !['templateVersionId','notifyOnMatch'].includes(key)) ||
      !Object.hasOwn(task, 'templateVersionId') ||
      (Object.hasOwn(task, 'notifyOnMatch') && task.notifyOnMatch !== true)) {
    throw invalid('Select a published task template version.');
  }
  return { task: { templateVersionId: validateId(task.templateVersionId),
    ...(task.notifyOnMatch === true && { notifyOnMatch: true }) } };
}

function receiptFor(action) {
  const definition = registry.get(action);
  if (!definition) throw invalid('Unsupported rule action.');
  return definition.receipt;
}

const sendsAlert = config => config.action === 'SEND_ALERT' ||
  (config.action === 'CREATE_TASK' && config.task?.notifyOnMatch === true);

const severities=Object.freeze(['INFO','WARNING','CRITICAL']);
const alertLimits=Object.freeze({severities,minimumMatches:[1,50000],cooldownMinutes:[0,10080]});
function alertOptions(action,task,alert){
  if(alert===undefined)return {};
  if(!sendsAlert({action,task})||!alert||typeof alert!=='object'||Array.isArray(alert)||
    Object.keys(alert).some(key=>!['severity','minimumMatches','cooldownMinutes','notifyTaskTeam'].includes(key))||
    !severities.includes(alert.severity)||
    !Number.isSafeInteger(alert.minimumMatches)||alert.minimumMatches<1||alert.minimumMatches>50000||
    !Number.isSafeInteger(alert.cooldownMinutes)||alert.cooldownMinutes<0||alert.cooldownMinutes>10080||
    (Object.hasOwn(alert,'notifyTaskTeam')&&(action!=='CREATE_TASK'||alert.notifyTaskTeam!==true)))
    throw invalid('Choose a valid alert severity, minimum match count and cooldown. Team alerts require a task action.');
  return {alert:{severity:alert.severity,minimumMatches:alert.minimumMatches,cooldownMinutes:alert.cooldownMinutes,
    ...(alert.notifyTaskTeam===true&&{notifyTaskTeam:true})}};
}
function alertDecision(policy,matched){
  if(!Number.isSafeInteger(matched)||matched<0)throw Error('Invalid matched count.');
  return !matched?'NO_MATCH':matched<policy.minimumMatches?'BELOW_THRESHOLD':'ELIGIBLE';
}
module.exports = { actions, receiptFor, taskOptions, sendsAlert, alertOptions, alertLimits, alertDecision };
