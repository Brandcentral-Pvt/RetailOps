'use strict';

function makeTaskAdmission(deps) {
  // REPORT rules can run on installations where the Tasks feature is disabled.
  // Resolve the existing production admission engine only for a task action.
  let service;
  function creation() {
    if (!service) service = require('../tasks/r23CreationService').makeCreation({ ...deps,
      security: deps.security || require('../sellerSecurity'),
      explicitSeller: deps.explicitSeller || require('../adsCanonicalScope').explicitSeller });
    return service;
  }
  return {
    listTemplates: (tx, params) => creation().listRuleTemplates(tx, params),
    prepare: (...args) => creation().ruleAdmission.prepare(...args),
    previewRouting: (...args) => creation().ruleAdmission.previewRouting(...args),
    planRouting: (...args) => creation().ruleAdmission.planRouting(...args),
    admit: (...args) => creation().ruleAdmission.admit(...args),
  };
}
module.exports = { makeTaskAdmission };
