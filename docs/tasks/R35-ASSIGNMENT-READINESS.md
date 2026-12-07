# R35 assignment readiness

The Create Task warning previously represented every empty route list with one generic message. This could be a missing employee, missing supervisor, pinned template mismatch, account state, missing grant, seller access or assignment pause. It was not proof of any particular production data defect.

The existing route API now returns an additional diagnostics object only when the authorized management caller requests assignment choices and no eligible pair is found. The original eligible-route query and transactional admission checks are unchanged. Diagnostics use only the current selected seller/team mapping. No new privileges, automatic reassignment or administrator fallback.

For seller selection, all selected sellers must share one directly assigned eligible employee and that employee's independent direct supervisor. Internal team tasks require both employee and supervisor to be current members of the selected team. Existing explicit versions still pin employee and reviewer IDs; publish a new approved supervisor-routed version to change this.

The modal displays the exact missing permission keys and examples of affected mapped people, then allows refreshing after User Management, role, seller or team settings are corrected. The bootstrap planner reports the same diagnostic categories for its per-seller assignment checks. R12 assignment options also check additional permissions from the hash-verified pinned Ads/targets policy, not only the base profile registry.

A potential legacy installation issue is migration 041: its Brand Manager grant matches the literal role name "Brand Manager", not the alternate "brand_manager" spelling. Role seeding elsewhere recognizes both. This does not establish that the current production role is missing tasks_execute. Review the actual effective grants, including per-user exclusions, and correct only approved organization settings using User/Role Management. Do not run a broad role reseed or grant tasks_approve to all employees.

## Verification
Regression tests cover missing mappings, scope, permissions, pauses, self-review, explicit template pins, opt-in authorization and refresh. Check R33 bootstrap contract tests and the clean-workspace browser suite, then verify a real seller and a real internal team on production. A valid route should resolve the employee and reviewer; no task should be created until the operator submits. If a route remains blocked, use the reported reasons to correct actual mappings before scheduling. Live database state is not inferred from source code.
