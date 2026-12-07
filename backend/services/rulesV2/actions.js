'use strict';

const { invalid } = require('./sourceDates');

// An action declaration describes the local receipt committed with a matched item.
// REPORT has no external side effects. Its receipt identity is (run, catalog item, action).
const registry = new Map([
  ['REPORT', { receipt: 'REPORT' }],
]);
const actions = Object.freeze([...registry.keys()]);

function receiptFor(action) {
  const definition = registry.get(action);
  if (!definition) throw invalid('Unsupported rule action.');
  return definition.receipt;
}

module.exports = { actions, receiptFor };
