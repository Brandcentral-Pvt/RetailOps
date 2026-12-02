# Tasks R6.2: Canonical DLY-004 OOS execution

## What this implementation actually completes

PR #369 added the R6 evidence policy, and PR #370 added read-only continuity for legacy OOS tasks. This increment implements a separate, canonical execution path for `OOS_REPLENISHMENT`, while retaining the legacy OOS system's authoritative incidents and historical evidence.

The reviewed DLY-004 policy is explicit, versioned and immutable. It uses `MONITORING_DISPOSITION` for task completion and `HUMAN` for work acceptance. **Business outcome remains uncertified** after human approval.

- Admin/authorized global operations manager chooses an explicitly completed canonical R6 draft and publishes it with the matching OOS source policy, source precedence, observed-time freshness thresholds, review, calendar and escalation rules.
- Assignment is an explicit one-time action, not an inferred daily schedule. It is bounded to 1 through 20 active sellers on one marketplace and 1 through 200 existing, open, catalog-matched `OosIncidents`. The match uses seller, marketplace/channel, exact ASIN and active catalog ID. An ambiguous or empty seller/incident scope is rejected. Existing incidents are not rewritten or duplicated.
- Employee accepts, starts, documents a disposition and investigation per pinned incident, records attributable seller contact, optional replenishment ETA and next follow-up, and submits the exact current revision for independent review.
- Reviewer accepts the work or requests a documented correction. Rework needs new actions, superseding previous action evidence without editing immutable submissions and reviews.
- All writes use current database user and full seller scope, current permissions, review independence, transaction grants, expected revisions, request receipts, audit and task invalidation. A network retry with the same request ID does not duplicate a submission or action.
- The new frontend is a specialized OOS workbench in the existing five-destination Tasks shell; row-level investigation opens a drawer, with wide table scrolling and an explicit stock-recovery warning. It is not a sixth primary task destination.
- Migration 126 is additive and preserves the R4 Management Request and R5 Buy Box canonical publication and assignment guards; all unsupported profiles remain denied.
- Production flag `TASKS_R6_OOS_ENABLED=false` by default.

## Required distinctions

| Event | Human task progress | Certified inventory recovery |
| --- | --- | --- |
| Seller replies or provides ETA | Recorded as attributed work | No |
| Report from Brand Central or Vendor Central uploaded | Raw evidence with observed-time assessment | No, unless separately certified |
| Employee submits monitoring report | Submitted for independent human review | No |
| Manager accepts documented work | Work accepted | No |
| Existing OOS case status changes in older system | Historical state shown separately | Not automatically reinterpreted as R6 proof |
| Trusted new provider observation confirms approved quantity/sellability criterion | Future verified outcome step | Only after approved adapter, time, scope and policy validation |

## Remaining R6 gates

- R6.3: durable system-first follow-up, verified source adapter, exact-scope new observation, retries, deadline enforcement, escalation and explicit waivers. Without this, do not enable an automatic recovered count.
- R6.4: link newer OOS source records and legacy incident history to the canonical task with source gap/conflict display and per-seller coverage, plus validated re-import.
- Real SQL Server regression for migration 115–126, R4/R5 guard compatibility, actual OOS legacy incident preservation, revision and role revocation; browser tests on employee, manager and independent reviewer modes and responsive widths.
- Staging current-portfolio/seller scoping, production migration reconciliation, backup and rollback simulation. No automatic recurrence, external messages, inventory change or legacy writer retirement in this PR.

**Release status:** Source code is an implementation proposal until exact-head CI and production gate evidence are verified. A successful merge alone must not enable the R6 flag or certify full DLY-004 automation.
