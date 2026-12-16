# Legacy rule migration workspace

The archive is a dedicated view inside Rulesets. It keeps the current rules directory out of the way while reviewing legacy definitions.

## Inventory

- Search the entire authorized inventory by literal rule name, rule ID, stored seller name or stored seller ID.
- Filter all, pending, active, paused or migrated legacy rules. The migration marker determines retirement; a paused rule is not migrated.
- Global summary counts are independent of the current filter and page. URL parameters preserve search and filter context when opening a rule and returning.
- Show the legacy action, seller (including mandatory seller-condition mappings), current execution state, last execution, recorded run count, mapping blockers and replacement status when authorized.
- Page through the archived execution history. No legacy writer is exposed.

## Review and cutover

Mapped predicates are a proposed translation, not verification. Compare against complete current catalog evidence, check totals and differences, and choose a compatible catalog template. The existing comparison and cutover service still requires exact equality, current authority, a fresh definition/evidence fingerprint, an idle legacy rule, and explicit approval. The read-only detail fingerprint excludes legacy runtime counters, so a completed run does not discard an in-progress review.

A successful cutover retires the legacy rule and creates an inactive replacement draft in the same transaction. It does not transfer the old schedule, widen a seller scope, reactivate the original rule, or certify that the new rule is operational. Unsupported mappings and unequal comparisons remain blocked. Publication, activation, and schedule approval are separate operations.

## Verification

The Rulesets regression workflow runs the model tests, real disposable SQL migration acceptance, and Playwright archive and workspace coverage. The SQL fixture checks filtered totals, literal search, inferred seller labels, permission-masked replacement state, history pages, and preservation of the exact review after legacy runtime updates.
