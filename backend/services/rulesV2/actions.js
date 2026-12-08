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

module.exports = { actions, receiptFor, taskOptions, sendsAlert };
