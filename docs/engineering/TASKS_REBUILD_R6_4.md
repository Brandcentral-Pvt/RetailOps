# Tasks R6.4: exact-source legacy OOS reconciliation and reviewed cutover ledger

## Scope and outcome

R6.3 (merged PR #372) adds independently timestamped, persisted source-proof records and an R6 outcome ledger, while intentionally leaving the original `OosIncidents` unchanged. R6.4 closes the **visibility and operator review gap**, not the remaining live provider certification gap.

This branch implements an additive source-to-incident comparison, current authorization and evidence fingerprinting, an immutable reviewer decision ledger, and desktop/mobile UI. It does **not** certify an unapproved provider, automatically close a legacy incident, impersonate a reviewer, send seller communications, or alter older OOS review/resync history.

## Evidence reconciliation

Every candidate is pinned to the same R6 task, active seller, marketplace, catalog ID and 10-character ASIN as the existing legacy incident. Historical evidence comes from `OosObservations` joined to its real `OosRuns`, with matching seller, channel and ASIN plus `IsValid=1`. Observation creation/receipt time is not substituted for source observation time.

The read model distinguishes:

1. Canonical `PemsR6ItemOutcomes.State=VERIFIED` and the linked `RECOVERED` job from an employee or manager work approval.
2. The immutable provider source key, adapter identity, request-start time, observation time, received time and original policy hash.
3. An exact still-open `OosIncidents` identity, the current live seller/catalog identity and the latest submission ID.
4. Legacy source aliases (`BRANDCENTRAL` to `BRAND_CENTRAL`, `VENDORCENTRAL` to `VENDOR_CENTRAL`, `RETAILOPS`) without claiming that the source has been certified.
5. Missing, unknown, stale, invalid or newer contradictory raw source observations. Unknown quantity remains unknown. A newer legacy OOS observation always causes a hold.

The hash is computed from original source facts, task and submission identities, proof lineage, policy, seller/catalog status, original incident state and source observation metadata. It excludes the transient API response timestamp. A changed source row or incident invalidates a review command and requires a fresh preview.

**EVIDENCE_MATCHED is not an authorization to close stock.** All responses still report `allowLegacyClosure=false` and `liveProviderCertified=false`.

## Reviewer flow

`GET /api/pems/r6/reconciliation/tasks/:taskId/preview` is task-scoped, bounded and private. It checks the current database user, full seller portfolio, task version and policy hash before disclosing any incident. Review history is retrieved only for item IDs on the current page.

The authorized, independent assigned reviewer may submit `ACKNOWLEDGED`, `HOLD` or `REQUEST_REFRESH` with an exact item ID, a current evidence hash, task revision and a meaningful explanation. An acknowledgment requires matching current evidence from a current submission and exact sealed provider proof. It cannot grant source certification or close a legacy record.

Migration 128 adds `PemsR6LegacyReconciliationReviews` with immutable audit records, command deduplication, original OOS incident foreign key, source/submission proof integrity and active task runtime guards. R2 command receipts and task outbox invalidation apply. No `UPDATE OosIncidents` path exists in the R6.4 service.

## Activation and certification prerequisites

```dotenv
TASKS_R6_OOS_ENABLED=false
TASKS_R6_VERIFICATION_ENABLED=false
TASKS_R6_TRUSTED_STOCK_ENABLED=false
TASKS_R6_RECONCILIATION_ENABLED=false
```

Do not enable the new reconciliation flag until migration128, real SQL Server checks, UI checks and a seller-scope staging review pass. The UI is a subordinate section inside the existing OOS task, not an additional primary navigation destination.

No approved production live-stock adapter is bundled. Test-injected `PROVIDER_ATTESTED` receipts are **test artifacts only**. A future independently reviewed adapter certification must prove authenticated provider identity, source observation time, seller/catalog/ASIN scope, safe credentials, policy freshness, retry limits, false-positive prevention, source revocation, regression compatibility and a signed operational rollback plan. The cutover must also define the explicit authority for closing an original OOS case and handle a newer contradictory source observation atomically.

Until then, leave the legacy OOS writer intact, keep cases open, and treat review acknowledgments as an auditable handoff. An administrator's ability to acknowledge the new ledger must not become permission to invent restored stock.

## Tests and release gate

CI for this phase runs source policy and HTTP authorization tests; a real disposable SQL Server migration replay through 128 and R4/R5/R6.3 regression; source-fingerprint/replay and immutable reviewer records; newer contradictory source and partial-revocation checks; legacy case unchanged; production frontend build; and Chromium employee/reviewer/mobile tests.

The branch is a draft until current-head tests are green. It is not a completed **live provider certification or automated legacy closeout**.
