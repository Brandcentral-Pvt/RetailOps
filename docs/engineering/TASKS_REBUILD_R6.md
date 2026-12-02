# Tasks R6: DLY-004 Out of Stock Monitoring and Replenishment

## Status

R6 is the next phase after merged R5 PR #368. This is the **in-progress implementation branch**, not a completed, deployed or certified OOS replacement. Preserve the older task, run, upload, submission, resync, incident and review records while building the replacement. Feature activation and legacy retirement are separate approval gates.

Source: trainer workbook `BC_Daily_Ops_14_Master(Trainer).xlsx`, `Daily Operations Master` rows 33 through 37, P1, owner hint BM. Existing canonical identity: `OOS_REPLENISHMENT`, renderer `OOS_REPLENISHMENT_V1`. The existing historical `OOS-RECON-001` workflow is a compatibility dependency, **not a second new canonical template**.

## Existing implementation that must survive

The source repository already implements the older OOS workflow. It is not safe to remove or silently replace its routes before a cutover.

| Existing state | Current owner | R6 requirement |
| --- | --- | --- |
| OOS runs/imports/observations/decisions | `OosRuns`, `OosImports`, `OosObservations`, `OosDecisions` | Preserve source row identity, raw quantities, timestamps, validation, imports and historical reports |
| Existing issue identity/history | `OosIncidents`, `OosIncidentEvents` | Resolve the same active seller/channel/ASIN incident; never create duplicate unresolved inventory work |
| Task-scoped legacy links | `OosTaskBindings` | Maintain authorized deep links and old task/run visibility until explicit migration is reconciled |
| Resync and external source operations | `OosResyncJobs`, legacy OOS services | A request or accepted resync is not proven replenishment; never infer restoration from a worker acknowledgement |
| Legacy reviews | `OosSubmissionReviews` | Preserve source review and waiver history; do not reinterpret prior approval as restored stock |
| Canonical Tasks lifecycle | `PemsTaskTemplateVersions`, `PemsTaskInstances`, runtime control and R2 receipts | Keep explicit current grants, immutable version snapshots, actor/seller scope and atomic review/write receipts |
| R4 / R5 triggers | Migration 125 canonical guards | Extend admission narrowly to R6 only after SQL integration proves R4 and R5 remain executable |

### Cutover safety rules

- Do not drop old OOS tables, routes, tasks, document links, evidence files or worker controls.
- Do not seed a second `OOS-RECON-001` template or reassign existing OOS records using name matching.
- Do not publish or admit `OOS_REPLENISHMENT` before migration, guards, renderer, current scopes and complete action contract are tested.
- Do not duplicate a live OOS incident because it appears in a new daily task. Carry its exact seller, channel, catalog and ASIN identity.
- Never equate a physical warehouse quantity with the storefront's availability status. Null stays unknown, not zero.
- Brand Central and RetailOps are alternative primary capture methods. Vendor Central is an Amazon India fallback when neither primary is usable. It requires a recorded reason, not three mandatory uploads.
- Historical legacy reviews and waiver decisions remain separate from the R6 evidence-based business outcome.
- Safe defaults: do not enable any new OOS worker, recurrence or marketplace write on deployment.

## R6 source and recovery policy foundation

`backend/services/tasks/r6OosPolicy.js` is a pure, server-side contract, with no persistence, implicit time, external calls or user-facing production activation. It requires explicit:

- Marketplace and source precedence, with Vendor Central last on Amazon India only.
- Freshness bound for each approved source, based on **actual observation time**, not receipt time.
- Recovery basis: `SELLABILITY`, `QUANTITY` or `BOTH`, with a minimum positive quantity threshold.
- Follow-up and escalation intervals, neither derived automatically from the workbook.
- Identity-pinned observations carrying seller, marketplace, catalog ID and ASIN.
- Correct provenance and independent post-submission provider-request times before an automatic recovery claim.

Current `r6OosPolicy` prevents cross-seller reuse, stale reports, conflicting evidence, unrecorded Vendor fallback, unknown-to-zero conversion and manual/report-based automatic recovery.

**Important:** a pure policy unit test does not establish a trusted provider. Public APIs must not accept `PROVIDER_ATTESTED` from a user-supplied body. Only a vetted, server-side source adapter can produce certified proof.

## Remaining R6 implementation, in the same PR

1. **Source adapter and binding:** Authorize seller-specific legacy reads, reconcile seller/channel/catalog/ASIN to existing runs and open incidents, and identify unmapped, ambiguous or inaccessible old records without mutation. Build source health and history.
2. **Versioned canonical policy:** Store reviewed R6 source and completion policy immutably, with operator-approved source precedence and proof contract. Allow only the exact renderer to publish.
3. **Task admission:** Introduce transaction-fenced explicit assignments with bounded catalog snapshots, current seller grants, independent review and immutable occurrence identity. Extend canonical SQL triggers for R6 without reopening unsupported R7 through R15 profiles.
4. **Employee OOS workspace:** Seller-wise inventory and availability grids, source time and coverage, unavailable/unknown/conflict buckets, observation history, seller notification receipt, replenishment ETA, next follow-up and documented action.
5. **Outcome/verification:** Keep task reporting acceptance separate from each incident's business outcome. A replenishment promise is not an observed recovery. Use fresh independently sourced observations under the chosen completion criterion; retry, deduplicate and escalate unverifiable or still-unavailable items.
6. **Manager operations and review:** Scoped queues, independent review and rework, authorized escalation targets, and immutable reports constructed from actual work records.
7. **Old-OOS coexistence/cutover:** Preserve historical links, outstanding incidents, reviews and queued resync jobs. Perform count reconciliation and disable only proven-unused old writers after final approval. No deletion in R6.
8. **Release checks:** Real SQL migration replay, R4/R5 regression, negative source/provenance/quantity checks, partial seller revocation, retry/rework/epoch fencing, duplicate incident prevention, 100k+ catalog performance, browser/mobile tests and a dry-run reconciliation report.

## Gates that must remain open

No approved production source precedence, freshness thresholds, replenishment recurrence, escalation SLA, independent certified recovery adapter or staged historical data reconciliation has yet been supplied by this planning branch. Those remain explicit operations/integration decisions, not inferred defaults.

R6 can be code reviewed while inactive, but it is **not production complete** until the source evidence, SQL integration, UI, security and recovery gates above have passed. The new contract tests are a first deliverable, not the full R6 acceptance suite.
