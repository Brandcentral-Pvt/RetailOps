# Tasks rebuild acceptance, rollout and retirement contract

Date: 2 December 2026. Status: proposed implementation acceptance plan.

This document defines future checks and release conditions. It does not claim that these checks have run, that production data has been inspected, or that any feature is production certified. The source is `BC_Daily_Ops_14_Master(Trainer).xlsx`, sheet `Daily Operations Master`, together with the audited RetailOps source. No production removal, migration, provider request, outbound message or marketplace write is authorized by this planning document.

The recommended rollout keeps the current deployed workflow available while the replacement is built. The user has not selected a removal-first deployment. Historical task identifiers, submissions, evidence, reviews and audit records remain intact under either approach. Read the [master plan](TASKS_REBUILD_MASTER_PLAN.md) and [14-profile catalog](TASKS_REBUILD_TEMPLATE_CATALOG.md) alongside these gates.

## 1. Acceptance matrix

Each requirement must have a named test or documented acceptance procedure, an owner, the checked revision, and actual evidence before its release gate closes. A green fixture test proves its stated case only. It does not prove a live source contract, account permission or production configuration.

### Source fidelity and template import

| ID | Required result | Acceptance procedure |
| --- | --- | --- |
| SRC-01 | All workbook work is represented without inventing source tasks. | Reconcile 92 populated source rows, 13 distinct source task IDs and 14 profiles. Preserve separate DLY-0012 reporting variants and manual/bulk listing profiles. Retain source row references and a file hash. |
| SRC-02 | Parsing preserves meaning and remains stable across re-import. | Verify F42:F43 continuation, source alternatives, backup instructions and embedded schedules. Reorder source groups and confirm stable profile identities. Re-import unchanged content and confirm no duplicate template or task. |
| SRC-03 | Missing business policy stays unresolved. | Verify that empty ownership, review, frequency, target, TAT and SLA fields do not silently become active defaults. Preserve P1 through P4. Required gaps block publication, while drafts remain editable. |
| SRC-04 | Import and publication have distinct effects. | Import, edit and preview a workbook without creating occurrences, starting schedules or sending messages. All 14 profiles can exist as drafts, but a missing renderer or action implementation blocks executable preview and publication. Publish an exact immutable version only after validation; later changes create another version. |

### Authorization and private information

| ID | Required result | Acceptance procedure |
| --- | --- | --- |
| SEC-01 | Capabilities and current scope govern access. | Exercise employee, reviewer, operations, administrator and revoked accounts against list, count, detail and mutation routes. Workbook names, role labels and client filters never grant access. |
| SEC-02 | A mixed portfolio cannot leak after partial revocation. | Remove one seller or marketplace grant while a task is open. The former actor loses the complete protected aggregate, item pages, evidence and events. Authorized reassignment is audited. |
| SEC-03 | Review is independent and assigned. | Deny self-review, including administrator self-review, and unauthorized supervisor access. Resolve the reviewer from explicit assignment and current portfolio access. Show missing routing as unresolved. |
| SEC-04 | Private files and asynchronous work retain authorization. | Revoke access between upload, submission, job claim, provider return and download. Deny late commit or delivery. Validate sealed evidence identity, content hash and task ownership. |
| SEC-05 | Untrusted content remains data. | Reject executable template content, arbitrary source URLs, unapproved file types, oversized payloads, foreign item IDs and spreadsheet formulas in imported identifiers. Protect exports against formula injection and sanitize provider errors. |

### Lifecycle, handoffs and evidence

| ID | Required result | Acceptance procedure |
| --- | --- | --- |
| LIF-01 | Commands are atomic, revisioned and idempotent. | Submit simultaneous edits and decisions. Exactly one compatible transition commits. Repeating the same request returns its receipt; a changed body cannot reuse the request ID. |
| LIF-02 | Work, human acceptance and business outcome remain separate. | Approve employee work while an incident remains unresolved. Confirm the UI, reports and counters do not label it recovered. Partial recovery cannot complete the whole portfolio. |
| LIF-03 | Rework preserves history and invalidates stale work. | Return a sealed submission, start rework and resubmit. Earlier evidence and decisions remain readable to authorized users; stale decisions and superseded verification cannot change the new submission. |
| LIF-04 | Waiting and handoffs have accountable owners. | Transfer a PO or issue between BM, Accounts and the approved next actor. Require a reason, current recipient access, next action and due date. Show unroutable work instead of guessing a person. |
| LIF-05 | Completion depends on typed required outputs. | Test incomplete input, missing evidence, conditional activities, skipped alternatives and changed upstream answers. An instruction read or tick cannot stand in for a required artifact or verified result. |

### Acceptance for all 14 workflow profiles

| ID | Profile and source rows | Required evidence and boundary cases |
| --- | --- | --- |
| WF-01 | DLY-001, Top ASIN Performance Monitoring, rows 2:20 | The hub shows assigned eligible portfolios, a defined revenue period and coverage, and the threshold-crossing ASIN for the approximate 80% segment. It links existing Buy Box, OOS, pricing and listing incidents without duplicating corrective work. Weekly, twice-weekly and monthly checks appear when due. Example business-loss figures are never seeded as live values. |
| WF-02 | DLY-002, Buy Box, rows 21:26 | Distinguish unknown, intended-merchant won, another merchant won and proven no-offer states. Retain inventory context, suspected cause, DF/warehouse details and linked case ID. Automatic recovery requires valid fresh post-action/post-submission observations for the exact seller, catalog, marketplace and merchant. Unsupported evidence stays unknown; manual attestation has a separate label. |
| WF-03 | DLY-003, ASP, rows 27:32 | Import an approved, effective price source with currency and account scope. Test differences of -5, +5, just below and just above the source's INR 5 tolerance. Record the cost sheet, line-manager decision, external correction and later recheck separately. Missing approved price never becomes zero. |
| WF-04 | DLY-004, OOS, rows 33:37 | Distinguish alternative source methods from any separately approved reconciliation requirement. Preserve source/channel quantities, freshness, zero versus unknown and seller replenishment follow-up. Recovery needs newer valid evidence. An uploaded report or accepted resync request is not restored stock. |
| WF-05 | DLY-005, DF orders, rows 38:44 | Track invoice, label, ready-to-dispatch, manifest and pickup evidence by external account/order identity. Partial processing remains visible. Apply the source's 13:30 checkpoint only under a confirmed timezone/calendar policy. Treat the 50-label statement as a source instruction pending current validation. Never silently upload customer labels to a third-party converter. |
| WF-06 | DLY-006, PO activities, rows 45:48 | Validate Monday receipt and Thursday confirmation checkpoints, eligible brands, configured FC, duplicate PO lines, quantities and handoffs. Accepted quantity zero applies only to the specified preparation stage, not existing accepted orders. Require corrected price before invoice readiness. A closure/reopen request differs from confirmed external completion. |
| WF-07 | DLY-007, support cases, rows 49:54 | Capture provider/account, case ID, issue links, current status, response evidence, next follow-up and escalation. Daily occurrences reuse open cases. Reopening a case preserves history. A closed case does not resolve its linked business issue without the relevant outcome evidence. |
| WF-08 | DLY-008, seller communication, rows 55:58 | Support WhatsApp, call, meeting and email records with the source's response expectations represented as explicit channel policies. Distinguish drafted, attempted, sent/delivered where supported, responded and resolved. Configure business hours and clock pauses before SLA activation. No outbound send occurs without an approved adapter and authorized action. |
| WF-09 | DLY-009, priority work, rows 59:66 | An authorized manager supplies scope, deliverables, due time and reviewer before assignment. Undefined RC, deal, address and training steps use approved typed profiles or remain constrained manual work. Mandatory evidence is specified per assignment; no fabricated SOP or automatic completion. |
| WF-10 | DLY-0010A, manual listing, rows 67:71 | Record proposed versus approved content, relevant ASIN/parent-child identity, external submission receipt and verification. The 15-30 minute source interval schedules a recheck, not guaranteed success. Pending propagation and failed fields stay visible. |
| WF-11 | DLY-0010B, bulk listing, rows 88:93 | Validate variation keys and intended changed fields, preserve untouched values, record file hash and upload receipt, and parse processing results by line. Test partial success, duplicate upload, rejected children and later corrected re-upload. A successful file upload is not proof that every listing changed. |
| WF-12 | DLY-0011, GMS analysis, rows 72:74 | Use scoped canonical facts and compatible comparison periods. Preserve missing coverage and zero denominators. Separate revenue, units and order count. Root-cause suggestions link supporting observations and existing issues; a sales decline alone does not prove OOS or suppression. |
| WF-13 | DLY-0012, Ads business report, rows 75:80 | Use a confirmed reporting-lag policy, exact brand coverage and canonical ratios. Record wallet balance as a separate timestamped observation. Missing wallet data is not zero. Seal the report snapshot and record actual authorized sharing evidence independently of report creation. |
| WF-14 | DLY-0012, GMS business report, rows 81:87 | Support yesterday, seven-day and MTD comparisons with explicit source periods, currencies and target definitions. Define comparable prior-year days rather than silently comparing unequal periods. Treat example dollar values as examples. Preserve explanation, issues, actions and the exact reviewed report snapshot. |

### Durable jobs and integrations

| ID | Required result | Acceptance procedure |
| --- | --- | --- |
| JOB-01 | Admission cannot lose or duplicate required work. | Commit submission and verification admission together. Race repeated schedule and event delivery against publication. One occurrence/job identity results, with a durable deferred or missed outcome when work cannot be admitted. |
| JOB-02 | Restart, retry and cancellation are fenced. | Terminate a worker before and after provider return. Recover expired leases, apply bounded backoff and reject obsolete tokens. Cancel or supersede a submission during work and prove late results cannot commit. |
| JOB-03 | Provider inability is visible and bounded. | Simulate missing credentials, quota, timeout, invalid identity, stale data and partial coverage. Preserve diagnostic reason, next attempt and deadline. Deadline escalation reports inability to verify, not confirmed business failure or recovery. |
| JOB-04 | Incidents and escalations deduplicate correctly. | Repeat an unresolved item across daily occurrences. Reuse its open incident, prevent duplicate escalation at the same level, and revalidate recipient scope before notification. Late provider results cannot close another seller's incident. |

### Interface, data contracts and operational reporting

| ID | Required result | Acceptance procedure |
| --- | --- | --- |
| UX-01 | All profiles have appropriate usable workspaces. | Review the five primary destinations and each profile at mobile, tablet and desktop widths. Check keyboard navigation, readable contrast, fixed action areas, scrollable content, empty/error/loading states and large item sets. No permanent old/new experience switch remains after cutover. |
| UX-02 | Updates preserve user work and respect access loss. | Exercise poll/reconnect, background review decisions, draft edits, uncertain mutation retries and browser navigation. Preserve drafts when safe, explain conflicts and clear private state immediately after observed revocation. |
| UX-03 | Metrics and integrations are truthful. | Reconcile canonical GMS/Ads/target reads, compatible dates/currencies, item counts and exports. Failures and missing sources show unavailable states rather than healthy zeroes. Shared Downloads retain progress, authorization and meaningful error reports. |
| UX-04 | Scale and failure behavior meet measured release targets. | Benchmark representative disposable/staging datasets, including 100k and 250k catalog records where applicable, concurrent assignments/reviews/verification/exports, query plans, logical reads, browser memory and queue recovery. Agree p95 latency, backlog and resource targets from the deployment baseline before the release test; record observed results. Large tables remain paginated and responsive. |

### Release and retirement

| ID | Required result | Acceptance procedure |
| --- | --- | --- |
| REL-01 | Every phase is reviewable independently. | One phase per PR, with scope, migrations, feature gates, checked revision, real test results and remaining limitations. Fixture evidence and live-source evidence are labeled separately. |
| REL-02 | Shared application features remain intact. | Verify API startup, catalog sync, OOS authorization, seller intelligence, dashboards, Objectives/Actions and shared email/export registries after each extraction. |
| REL-03 | Historical data reconciles before cutover. | Record baseline task/template counts, status totals, evidence/review counts and mapped IDs. Compare after migration and verify representative historical deep links and private downloads. Investigate discrepancies before activation. |
| REL-04 | One writer and scheduler own each migrated workflow. | Attempt writes through old routes, rulesets, manual runs and queued jobs. Deny or route them deliberately. Confirm no fallback creates legacy Actions and no old schedule admits duplicate work. |
| REL-05 | Recovery and deletion are evidenced. | Rehearse backup restore, stop new admissions and fence workers, recover the prior compatible release, and reconcile unfinished work. Delete old code only after dependency, route, import and queue checks prove it is unused. Keep numbered migrations and historical records. |
| REL-06 | Required automation is verified with an actual approved source. | Run scoped staging acceptance using real source/account samples, current credentials and permission boundaries. For Buy Box, demonstrate fresh intended-merchant recovery and unresolved-item escalation through the complete workflow. A fixture or manual attestation cannot close this required system-verification gate. |

## 2. Integration readiness gates

Catalog, GMS, canonical Ads, targets and OOS services exist in source. Each adapter still needs a documented contract, representative samples, current authorization tests, freshness/coverage semantics and error behavior before its workflow is enabled.

Approved ASP, DF orders and shipping manifests, PO/invoice handoffs, wallet balances, Vendor support cases and seller communication need explicit source contracts. No verified end-to-end integration for those capabilities was established by this audit. A validated file import or recorded manual external action is an acceptable initial mode when the template labels it honestly and its evidence/review policy is complete.

The current Buy Box adapter in `backend/services/pems/replacementBuyBoxContract.js` deliberately records `ObservedAtUtc` as NULL because the bundled provider contract does not establish observation time or explicit no-offer proof. This blocks automatic verification using that evidence. It does not prevent a separate manual-attestation workflow, which must never display “system verified.” The source adapter must pass exact identity, timestamp, freshness, coverage and provenance tests before automatic completion is enabled. System-first Buy Box verification remains part of the user's required end state. Manual fallback can provide interim utility but cannot substitute for that requirement or justify declaring the complete rebuild finished.

## 3. Current dependency retirement map

| Current paths | Required retirement or extraction action |
| --- | --- |
| `src/App.jsx`, `src/main.jsx`, `src/modules/tasks` | Replace active route/render registrations and old editors. Preserve intended historical navigation. Remove obsolete CSS, resolvers and experience switches only after coverage. |
| `backend/server.js`, `backend/routes/pems` | Reconcile every API mount and startup import. Extract shared live-data/tracker behavior before deleting task-owned routes. |
| `backend/services/pems/dailyOpsImporter.js`, `routineService.js` | Retire implicit eight-hour SLAs, Monday-Saturday schedules, priority collapsing, name-based policy and import-triggered generation. Keep source provenance through draft import. |
| `backend/routes/taskRoutes.js`, `controllers/taskController.js` | Retire the separate legacy task writer as well as PEMS writes. Do not remove Objectives functionality merely because its controller filename contains “tasks.” |
| `backend/services/rulesetEngineService.js` | Fence individual and grouped task creation and their fallback to `Actions`. Other ruleset actions keep their own behavior. |
| `backend/services/schedulerService.js`, `recurringTaskScheduler.js`, `backend/jobs/processors.js`, `eventHandlers.js` | Stop relevant producers and fence already queued recurrence, SLA and notification work. Preserve unrelated schedules. |
| `backend/middleware/oosTaskAccess.js`, `services/pems/oosTaskAssignmentService.js`, `services/oos` | Preserve task-bound scope, identity and history until an authorized compatibility adapter or migration is verified. Do not silently reactivate OOS templates. |
| `backend/services/liveDataSyncService.js` | Move or deliberately replace the import of the Buy Box contract before removing its containing task directory. General sync must still start. |
| `backend/services/sellerIntelligenceService.js`, `dashboardTaskIntelligence.js`, `dashboardOperationalIntelligence.js` | Remove stale action links and reconcile counts. Show archived/unavailable states accurately during any retirement interval. |
| `backend/emails/index.js`, `emails/templates/pems`, task permissions and numbered migrations | Reconcile registries and consumers before code removal. Retain grants needed by OOS/tracking and retain migration history. |

## 4. Business decisions that block activation

| ID | Decision | Accountable owner | Gate |
| --- | --- | --- | --- |
| DEC-01 | Keep deployed Tasks available or explicitly pause it before rebuilding | Product owner and operations lead | Before a removal-only release; keeping it available is the planning default. |
| DEC-02 | Seller versus catalog-brand scope, shared-work grouping and stable reporting-variant mapping | Operations lead and data owner | R2-R3 identities and publication. No display-name ownership inference. |
| DEC-03 | Reviewers, handoff recipients, hierarchy eligibility and fallback queue | Operations lead | R4 assignment and R5 escalation activation. Named workbook TL text is only a source hint. |
| DEC-04 | Workdays, timezone, holiday rules, due times, missed occurrences and SLA pauses | Operations lead | R4 schedule activation. Twice-weekly days and composite checkpoints must be explicit. |
| DEC-05 | Top-ASIN revenue versus volume ranking, lookback, eligibility and coverage | Analytics and operations owners | R12 portfolio ranking; source rows 5, 21 and 36. |
| DEC-06 | Intended merchant IDs, allowed offer context, freshness, minimum delay, retries, deadline and consecutive observations | Buy Box owner and integration engineer | R5 automatic verification and escalation. |
| DEC-07 | Actual provider provenance, quotas and permitted external read/write capabilities | Integration engineer and service/account owner | Every live adapter; REL-06 before required automatic recovery. |
| DEC-08 | Meaning of CRA/PRA and the MRP/ASP percentage statement | Pricing/compliance subject-matter owner | Before those source-row-26 labels drive automated decisions. |
| DEC-09 | Approved ASP schema, tax/unit/effective-date basis, correction criterion and approval chain | Pricing and Accounting owners | R7 reconciliation and closure; source rows 27-32. |
| DEC-10 | OOS source precedence, conflicting observations, quantity versus sellability recovery and critical escalation | Inventory operations owner | R6 completion rules; source rows 33-37. |
| DEC-11 | Order terminal condition, 13:30 cutoff calendar, late-arriving orders, batch limit and approved label conversion | Fulfillment owner | R9 completion and private label handling; source rows 41-44. |
| DEC-12 | PO/Accounting schemas, authorized FC list, initial zero acceptance, partial invoicing and DRR quantity policy | PO, Accounts and operations owners | R10 automation and handoffs; source rows 45-48. |
| DEC-13 | RC meaning, request-specific SOPs, outputs and acceptance criteria | Management request owner | R4 publication of each DLY-009 category; source rows 59-66. |
| DEC-14 | Channel response targets, elapsed versus business time, delivery evidence and narrower payment-document access | Seller operations lead | R8 communication SLA and distribution; source rows 55-58. |
| DEC-15 | Supported listing schemas, category validations, pre-publication approval and observation deadline | Catalog owner | R11 manual/bulk execution; source rows 67-71 and 88-93. |
| DEC-16 | GMS/sales measure, target owner, equivalent periods, pacing and material-change threshold | Analytics/reporting owner | R12 analysis and R13 GMS reports; source rows 72-74 and 81-87. |
| DEC-17 | Reporting completeness lag, wallet threshold, approved recipients and report-delivery requirement | Ads/reporting owner | R13 Ads/wallet report; source rows 75-80. |
| DEC-18 | Retention, archive access, open-work disposition and compatible rollback | Product owner, operations and engineering | R15 final migration and legacy deletion. |

These decisions can be resolved progressively in the owning phase. They do not prevent completing the plan or building inactive drafts and infrastructure.

## 5. Rollout, rollback and completion

Use the proposed sequence R0 through R15, with one phase per PR. R14 hardening establishes the release evidence; R15 performs controlled cutover and legacy deletion. Deployment is not proof of activation or certification. Record deployed commit, migration state, exact enabled templates and adapters, responsible operator and observed results.

Before activation, capture a restore-tested backup and read-only baseline, reconcile current active work, rehearse migration, and prepare a compatible rollback release. Enable a small explicitly scoped pilot only after its profile and source gates pass. Monitor admission duplicates, overdue jobs, failed authorizations, unresolved routing, notification errors, source freshness and outcome discrepancies. Expand only from observed evidence.

Stop rollout for cross-seller disclosure, false recovery, missing or duplicated occurrences, lost evidence/history, unauthorized decisions, uncontrolled notifications, unreconciled migration counts or a failed rollback rehearsal. Pause the affected admissions and fence workers while preserving evidence for diagnosis. Define the operator and incident route before the pilot rather than leaving a failed task silently unowned.

Rollback first stops new admissions and fences active workers and deliveries. Preserve committed submissions and receipts. Resume old work only where identity mappings and old schema compatibility are proven; never replay newly completed work blindly into the old engine. Additive migrations remain in place unless a separately tested recovery procedure requires otherwise. Restore from backup only through an authorized recovery operation with an explicit reconciliation of writes since backup.

The module is complete when all 14 profiles have their approved operating mode, all 42 requirements have recorded evidence, required system-first Buy Box verification passes live-source acceptance, the active application exposes one task system, shared integrations pass regression, history reconciles, and no obsolete writer or scheduler remains reachable. Manual operating modes are acceptable for profiles whose approved policy permits them and must be labeled as such. Missing required automatic provider capability remains an open release requirement.
