# Tasks R5: DLY-002 Buy Box Monitoring and Recovery

## Source scope and identity

Source task: `DLY-002`, workbook `BC_Daily_Ops_14_Master(Trainer).xlsx`, `Daily Operations Master` rows 21 through 26. Priority P1. The recorded `BM` is a role hint, never an account ID or permission grant. This profile maps to the earlier `BBX-001` specification through the audited canonical registry. No duplicated second Buy Box template is created.

The workbook calls for identifying in-stock ASINs missing Buy Box, prioritizing important revenue contributors, investigating causes, raising Vendor Central cases and following recovery. It does **not** specify a verified provider timestamp, merchant ID mapping, observation count, verification delay, retry interval, deadline or escalation policy. R5 requires each through explicit, reviewed Template Studio and versioned verification configuration.

## New task implementation

R5 uses the existing `PemsTaskTemplates`, `PemsTaskTemplateVersions`, `PemsTaskInstances`, `PemsTaskBrands`, `PemsTaskCatalogItems`, `PemsTaskIncidents`, `PemsTaskOccurrenceIdentities`, `PemsBbxObservations`, R1 runtime controls, immutable R2 receipts and the shared outbox. Existing DLY-009 and historical workflows stay unchanged.

A new published `BUY_BOX_RECOVERY` version requires:

- An inactive, bound canonical template with `SYSTEM_FIRST` review and `VERIFIED_RECOVERY` completion mode.
- Explicit assignee/reviewer and valid seller access; independent reviewer.
- Reviewed exact seller ID to uppercase merchant-ID allowlist and the fixed Amazon India offer context `CREATORS_DEFAULT_IN`.
- Maximum trusted observation age, minimum delay after submission, retry interval, deadline, maximum attempts, consecutive qualified wins and named fallback queue.
- An explicitly completed source and evidence policy, calendar/time zone and escalation routing. The `DLY` prefix is not permission to create a daily schedule automatically.

Version publication seals the verification policy and hash. Manager assignment creates a one-time pinned occurrence with 1 to 20 selected active Amazon India sellers and a bounded snapshot of their active, unpaused catalog ASINs. Seller names and product brand labels never create authorization. Snapshotting excludes archived/paused catalog entries without treating excluded catalog items as a recovered offer. A failed or empty catalog cannot become a completed check.

The employee can accept, start, investigate and record a cause and action per item. Root-cause labels are hypotheses unless supported by a direct external case reference and matching source evidence. Actions never mutate Seller Central prices or inventory. Submission requires a meaningful action for every unresolved ASIN and no unresolved accountable handoffs, then seals exact ASIN/seller/merchant identities, baseline candidate observation references and actions.

## System-first verifier

Migration `125_tasks_r5_buy_box_recovery.js` adds additive R5 policy, item, action, sealed submission, verification job, proof, attempt, human review and escalation tables. It extends canonical publication and task-admission SQL guards only for the approved `BUY_BOX_RECOVERY_V1` renderer and an active authorized transaction. Older migrations 115 to 124 continue to apply. Migration125 runs automatically during the normal server restart, with no separate migration command.

The verification queue is admitted in the same database transaction as the sealed submission. Each item receives one durable job keyed by submission and item, with pinned policy hash, runtime epoch, initial due time, deadline, attempts and lease token. The PM2 primary runs the worker after numbered migrations and task-readiness verification; all durable work is protected by SQL leases and the R1 epoch. A provider call occurs outside SQL transactions. At commit, results must still match the leased job, latest submission, pinned profile, current seller portfolio, task lifecycle and runtime epoch. Rework cancels old queued work.

The worker distinguishes:

- `RECOVERED`: only after the configured count of consecutive independent, fresh, explicitly marked Featured Offer observations for the intended pinned merchant, seller, ASIN, marketplace and context, from a trusted provider adapter.
- `RETRY`: another observation is required or the provider cannot establish a reliable winner; no recovery is claimed.
- `ESCALATED`: deadline or attempt limit is reached and the item is still lost, has no Featured Offer or cannot be verified. It creates one linked escalation with current reviewer if authorized and a configured fallback queue.
- `CANCELLED`: job became superseded, the task was returned for rework or its runtime control identity became stale.

The source catalog adapter currently available in the repository leaves `ObservedAtUtc` unknown and only stores a receipt timestamp. That data is **not** qualified recovery proof. The R5 worker ships without a live trusted Featured Offer provider, and `TASKS_R5_TRUSTED_PROVIDER_ENABLED=false` by default. A future separately reviewed provider integration must supply genuine timestamped merchant and offer evidence with a verifiable request boundary. There is intentionally no public HTTP endpoint that can label a manual observation as trusted proof. When verification is unavailable, the worker retries and escalates as unverifiable rather than inventing a win.

Human work review is recorded separately in `PemsR5WorkReviews`. A manager may accept investigation quality or return for rework but cannot overwrite `VerifiedProofId` or increase recovered counts. Partial item recovery is shown independently of human acceptance.

## App integration

The route `/tasks/buy-box` lives inside the existing Tasks application shell. Conditional R5 links appear in My Day, Operations and Reviews only if `TASKS_R5_BUY_BOX_ENABLED=true`. Existing five top-level task destinations are unchanged.

The manager view permits explicit version publication and mapped seller assignment. The employee view displays per-seller ASINs, suspected causes, action dispositions, item verification jobs and deadlines. The detail panel separates unverified opening observations, human actions and system attempts. The reviewer view shows sealed investigation history and escalating items without fabricating a recovery outcome. Server pagination and horizontal scrolling protect wide tables.

New APIs under `/api/pems/r5/buy-box` include status, version policy/publication, assignments, scoped task lists, task/item detail, employee actions, submit commands and independent work review. Every request checks current database actor and full seller scope, including idempotent receipt retries.

## Release and rollback

Flag `TASKS_R5_BUY_BOX_ENABLED=false` defaults off. That is separate from R4 management and calendar flags. `TASKS_R5_TRUSTED_PROVIDER_ENABLED=false` is also off. Enabling R5 before live provider certification allows human monitoring and durable unverifiable escalation, but **not automated verified recovery**.

Release gates: SQL Server migration replay, guard integrity, staged seller and ASIN scope, role/permission revocation, receipt replay, stale/rework lease fencing, no-provider and wrong-merchant cases, consecutive independently qualified proof, partial and total outcomes, escalation deduplication, full browser and responsive tests, existing R1 through R4 contracts, server readiness and production rollback rehearsal.

The current worker does not implement live Seller Central case creation or marketplace price/inventory changes. It also does not infer a daily scheduled occurrence from the workbook. Those integrations must be separately approved and tested. The R4 calendar planner remains forecast-only until an authenticated profile-specific recurrence writer is introduced.

## R31: Business-facing Buy Box setup

The normal manager UI now publishes the saved DLY-002 version without asking for a merchant mapping or six provider timing values. Assignment uses the shared Create Task modal, including current seller ownership and supervisor permission checks. The existing saved canonical work settings (calendar, due-time policy, current assignment route, activities and completion/review settings) remain required. Previously published exact-merchant versions remain readable and executable under their original policies; existing historical data is not rewritten.

For a newly published managed catalog-monitoring version the server pins these engineering defaults: verification delay 15 minutes, retry interval 30 minutes, deadline 240 minutes, up to eight attempts and two independent qualified wins. Source age comes from the approved saved draft and the escalation queue comes from its policy (or OPERATIONS_ESCALATION). These values are not inferred from blank workbook SLA cells. They remain immutable with the published policy. No internal RetailOps seller ID may be supplied as its own merchant ID on new explicit publications.

New managed assignments have no merchant requirement or preloaded item list. At Start, the server checks the authorized active seller catalog and pins only active, unpaused ASINs whose stored BuyBoxWin flag is false or unknown. True flags are screened out of the work list; they are not certified wins. Missing eligible seller catalogs fail closed. A zero-candidate scan is reported as no issues in the stored catalog, never verified recovery. Each item retains its seller/catalog identity; no cross-seller lookup or browser-supplied item list is used. The start command receipt prevents duplicate item creation. Stored BuyBoxWin is a monitoring indicator only: the existing source can be stale or based on seller-name matching. It cannot establish marketplace ownership or verified recovery.

Managed items deliberately have empty merchant allowlists. The existing proof classifier and SQL guards continue to prohibit marking any of them verified based on incomplete identity or stale data. The live provider remains unconnected; submission uses the existing durable review/retry/escalation path, not fake completion. A separate approved provider and reusable account-level identity source are still required for automatic recovery of managed tasks. R31 does not infer root causes from missing data, change marketplace prices or enable production flags.
