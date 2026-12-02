# Tasks rebuild: complete workflow and workspace catalog

Date: 2 December 2026. Status: proposed implementation specification.

This catalog covers every populated task group in the supplied trainer workbook. Read it with the [master plan](TASKS_REBUILD_MASTER_PLAN.md), [acceptance and rollout contract](TASKS_REBUILD_ACCEPTANCE_AND_ROLLOUT.md), and [source register](TASKS_REBUILD_SOURCE_REGISTER.json). Source ranges refer to the worksheet `Daily Operations Master` in `BC_Daily_Ops_14_Master(Trainer).xlsx`.

There are 14 workflow profiles under 13 source task IDs. Profile identities, renderers, typed fields and acceptance controls below are proposed product decisions unless explicitly attributed to the workbook. Portal instructions are supplied SOP content, not independently verified current platform rules. Preserve source priority and code spelling, including `DLY-0010A`, `DLY-0010B` and the two distinct `DLY-0012` variants.

All profiles share current seller/marketplace authorization, immutable published definitions, attributed evidence, exact submission revisions, independent review where required and explicit source freshness. Shared incidents, cases, communications and PO records prevent duplicate corrective work across profiles. External actions are recorded manually until a separately approved adapter is proven; a manually attested outcome is never labeled as system verification.

## 1. DLY-001: Top ASIN Performance Monitoring

**Source:** `Daily Operations Master!rows 2-20`. **Source priority:** P1. **Recorded owner:** blank. The owner must be configured before scheduling. The screen and workflow below are proposed implementation choices derived from the source requirements.

### Purpose and workspace

The workbook combines inventory, sales reports, listing quality, ratings, advertising, ASP, purchase orders, fulfillment, forecasting, suppression, targets and ASIN remarks. Build a portfolio monitoring workspace that helps an employee identify material exceptions across assigned sellers and brands. Its default view is an ASIN grid with source freshness, priority cohort, inventory/availability, Buy Box, price exceptions, listing status, rating, sales/advertising signals and linked unresolved work. Filters distinguish overdue actions, critical issues, missing coverage and ordinary monitoring.

DLY-001 should coordinate these workflows rather than repeat their execution. Its inventory instructions duplicate DLY-004, while ASP, PO, ticket and communication work belongs to the focused templates. Opening a flagged condition should open or reference the same underlying incident. It must not create another corrective assignment simply because the issue appeared in both screens. Keep every eligible active product in the monitoring universe, with top-contribution products prioritized separately.

### Typed inputs and actions

Capture the selected seller portfolio, catalog identities, reporting period, source and observation times, coverage state, linked incident, attributed remarks, proposed next action, owner and follow-up time. Employees review exceptions, record a reasoned no-action disposition, link a specialist workflow, or raise an authorized escalation. The portfolio review submission seals the examined observations and decisions.

### Cadence and acceptance

The workbook includes twice-weekly sales reports, daily ASP review, weekly PO monitoring and monthly target review. These become scheduled activities rather than nineteen mandatory daily boxes. Monitoring is accepted when required coverage is accounted for and every exception has a disposition and next owner. The daily review can finish while corrective incidents remain open. Unknown or stale source data remains visibly incomplete coverage.

### Source decisions still required

Define the lookback period and ranking metric for the approximate 80% revenue/sales cohort. Revenue and unit rankings may select different ASINs. Define LQS source and scale; do not invent a score. The rating threshold below 4.0 is a workbook criterion, not a claim about marketplace policy. The FC/RC examples are training context and must not become seeded live incidents. Blacklisted-ASIN handling requires an approved remediation decision; do not turn replacement-ASIN creation into an automatic action. Select the days for twice-weekly work, the review time and the authorized owner.

## 2. DLY-002: Buy Box Monitoring & Suppression Check

**Source:** `Daily Operations Master!rows 21-26`. **Source priority:** P1. **Recorded owner:** BM. Map the earlier proposed BBX-001 workflow to this source identity instead of creating an unrelated duplicate template.

### Purpose and workspace

The workbook identifies in-stock ASINs without the expected Buy Box, prioritizes major revenue contributors, prepares Vendor Central cases and follows resolution. Use a Buy Box recovery table grouped by authorized seller, with ASIN/SKU, marketplace, intended merchant, observed offer status, inventory state, source timestamp, suspected cause, action, support case, verification deadline and escalation owner. An item opens into a diagnosis and evidence panel with its action and observation history.

Separate another merchant winning, a confirmed absence of a Featured Offer, unknown data and stale data. An empty merchant field cannot prove loss. Inventory availability and offer ownership require their own evidence. The screen must show which prerequisites are missing rather than assign a reassuring result from an incomplete capture.

### Typed inputs and actions

Inputs include exact catalog identity, intended merchant, inventory evidence, selected cause, explanation, DF code, warehouse code, affected items, case ID, corrective action and expected follow-up. A suspected cause remains a hypothesis until supported. Cases and communications link to DLY-007 and DLY-008 so the same work is not entered twice. Source selection supports validated internal observations and approved manual/imported evidence, with a recorded fallback reason.

### Cadence and acceptance

The proposed occurrence is a configurable daily monitoring window, with persistent incidents and event-driven follow-ups. System verification evaluates fresh qualifying observations after the action. The intended merchant must be confirmed for the correct seller, marketplace and catalog identity. Partial recovery closes only the verified items. Unresolved items reaching the configured deadline escalate to an eligible manager or supervisor. Human acceptance records the employee's work separately from business recovery.

### Source decisions still required

The workbook provides no verification interval, freshness window, deadline or observation-count rule. Existing provider limitations must remain explicit: unavailable verified observation timestamps or merchant identity prevent automatic recovery claims. Validate the meaning of "Higher MRP (more than 70% of ASP)" and CRA/PRA before defining a rule. Source-listed causes are not authoritative platform policy. The scraper fallback becomes an approved ingestion workflow, not arbitrary extension installation or executable scripts inside a template.

## 3. DLY-003: ASP Monitoring & Mismatch Check

**Source:** `Daily Operations Master!rows 27-32`. **Source priority:** P2. **Recorded owner:** BM. This profile is a reconciliation and approval workflow, with external correction followed by revalidation.

### Purpose and workspace

Compare observed ASP with seller-specific approved ASP from Accounting Central. Present both source values, their effective dates, currency and unit/tax basis, signed variance, absolute variance, proposed correction, dispute status, reviewer and revalidation result. Show the approved-price snapshot alongside the observation so reviewers can inspect the actual comparison rather than a computed difference alone.

The source rule is precise for INR: `abs(observed ASP - approved ASP) <= 5` is within tolerance; `abs(observed ASP - approved ASP) > 5` is an exception. Exactly plus or minus five rupees is within tolerance. A missing baseline or observation must remain unavailable, not become zero. Do not apply the rupee threshold to another currency without an approved policy.

### Typed inputs and actions

Record seller/catalog identity, source period, approved-price version, observed price, currency, effective date, proposed correction, reason and supporting documents. Employees validate/import the baseline, reconcile rows, prepare a dispute sheet and submit it to the assigned line manager. The authorized reviewer approves or returns specific rows; the approved sheet is handed to the vendor manager; the BM records the external correction and requests a fresh recheck.

The submitted comparison and approved changes are immutable. A later price-list update must not rewrite an earlier approval. Generate exports from the sealed rows, retaining source identities and review decisions.

### Cadence and acceptance

Daily monitoring is proposed, with emphasis on the first ten days of a month derived from DLY-001. Correction cases remain open across occurrences. Employee preparation, line-manager approval, vendor-manager action and observed correction are separate milestones. A discrepancy is resolved only when the configured revalidation criterion is evidenced; sheet approval or an upload acknowledgment alone is insufficient. The task module does not automatically change marketplace prices in the initial implementation.

### Source decisions still required

Confirm the authoritative ASP field, approved-price import schema, tax/unit treatment, effective-date selection, correction target and deadline. Determine whether revalidation requires an exact approved price or the same tolerance. Reviewer routing and the vendor-manager integration are undefined. Preserve manual handoff and evidence capture until a supported integration is verified.

## 4. DLY-004: OOS Data Monitoring

**Source:** `Daily Operations Master!rows 33-37`. **Source priority:** P1. **Recorded owner:** BM. This is the focused inventory workflow referenced by DLY-001.

### Purpose and workspace

Build an inventory exceptions and replenishment tracker grouped by seller. Each row contains ASIN/SKU, quantity when actually known, offer availability, source and observation time, priority cohort, seller acknowledgment, replenishment ETA, next follow-up, owner and verification state. A detail view shows observation history, replenishment commitments, linked communications and related cases.

Brand Central, Retail Ops and Vendor Central are alternative capture methods. They are not three activities every employee must complete. The workbook makes Vendor Central the backup when Brand Central and Retail Ops are unavailable. Record the chosen path, fallback reason, completeness and conflicts between sources. Manual inspection and bulk report ingestion should produce the same normalized evidence structure.

### Typed inputs and actions

Capture the actual inventory quantity separately from the site's availability remark. "Currently Unavailable" can open an availability issue but does not establish a physical stock quantity of zero. Employees validate the affected list, assign priority, notify the seller through a recorded authorized action, obtain a replenishment timeline, schedule follow-up and attach subsequent stock evidence. Communication records should be shared with DLY-008.

The required report includes affected ASIN/SKU details, current status, high-priority products, seller communication state and replenishment follow-up. It should be generated from the work records instead of maintained as a separate inconsistent checklist.

### Cadence and acceptance

Propose daily monitoring of active products plus persistent follow-up until resolution. Top contributors receive priority without hiding the remaining eligible portfolio. The monitoring report can be accepted while replenishment incidents remain open. A promise, acknowledgment, submitted report or manager approval cannot prove stock restoration. Close each issue only after fresh evidence meets the configured inventory or sellability criterion. Waivers remain distinguishable from recovery.

### Source decisions still required

Define source precedence when observations conflict, permitted observation age, quantity-versus-sellability recovery criteria, follow-up cadence and critical-escalation thresholds. The source describes regular/immediate follow-up but provides no numeric deadlines. Existing task-bound OOS records, permissions and evidence require a compatibility or migration plan before retiring the old module. The workbook does not authorize activating or reseeding another OOS template.

## 5. DLY-005: Order Management (DF)

**Source:** `Daily Operations Master!rows 38-44`. **Source priority:** P1. **Recorded owner:** BM. `F42:F43` is one merged fallback heading; row 43 continues that workflow.

### Purpose and workspace

Use an orders-due board identified by seller/account, order and shipment, with warehouse, carrier, processing deadline and manifest association. It needs per-order stages for invoice generation, label generation, printing confirmation, packing, RTD, manifest creation, manifest closure and pickup readiness. Dispatch or carrier handover should be separate observed events where available. Batch actions must retain individual results and expose partial failures.

Brand Central is the normal source path. Vendor Central is the conditional fallback, including printer/QZ Tray prerequisites. Do not render both paths as mandatory completion sequences. The source's manual scan and bulk-selection manifest methods are alternatives as well.

### Typed inputs and actions

Capture source order IDs, shipment and warehouse references, due window, invoice/label references, batch IDs, printing acknowledgment, packing confirmation, manifest ID, actor and timestamps. Downloading a label must not automatically mark it printed or an order packed. A closed manifest does not establish delivery.

The BM coordinates the work, but physical printing, packing and dispatch may belong to warehouse or seller staff. Configure the responsible actor for each handoff and retain attribution. Initial portal actions can be performed externally and evidenced within the workspace. Any later write integration requires explicit authorization, idempotency and validated external receipts.

### Cadence and acceptance

The SOP calls for frequent checks and all labels/orders to be downloaded before **13:30**. This is a download cutoff, not an established dispatch deadline. It also records a maximum of fifty labels per batch. Store these as visible configurable SOP parameters pending operational validation, including timezone and workday policy. Acceptance requires every admitted order to reach the approved terminal stage or have a recorded exception with an owner and next action.

### Source decisions still required

Row 41 places manifest closure after dispatch; row 44 describes ready-for-pickup output. Define the actual terminal condition before implementing completion. Also decide how late-arriving orders and partially failed batches are handled. The suggested external ZPL conversion website involves customer shipping labels: use an approved conversion method rather than automatically uploading personal shipping data to an unrelated service. Confirm required carrier, marketplace and printer configurations.

## 6. DLY-006: PO Related Activities

**Source:** `Daily Operations Master!rows 45-48`. **Source priority:** P3. **Recorded owner:** BM. The source describes multiple participants, not work one BM can truthfully complete alone.

### Purpose and workspace

Build a PO processing pipeline with an exception queue. Identify records by account/seller, PO and line, catalog item and FC. Display ordered quantity, accepted quantity, approved unit price, source dates, close date, import result, seller acceptance and invoice state. Existing unresolved POs persist across weekly occurrences rather than being copied into new business records.

The normal path receives and confirms POs, filters eligible brands and FC, merges files, validates mappings, prepares the Accounting Central upload, repairs errors, records submission, obtains seller acceptance and hands accepted quantities to Accounts for invoicing. Separate exception forms cover manual PO requests, reopening, deadline extension, price correction, quantity reinstatement and closure.

### Typed inputs and actions

Store source-file/batch identity, immutable PO-line keys, seller/FC mapping, quantities, currency, approved-price references, validation errors and per-line results. Imports need duplicate detection and safe retry. The source specifies initializing accepted quantity to zero for the prepared upload. Apply this only to new upload preparation; retries and reimports must not erase quantities already accepted by sellers.

The source explicitly filters to `ISK3`. Preserve it as a configurable, versioned FC restriction rather than a universal code assumption. A purchase-price dispute blocks invoice handoff for affected lines. Partial processing of valid lines requires a defined business rule.

### Cadence and acceptance

The source receives POs on Monday and confirms them on Thursday. Configure the missing cutoff times and work calendar. Exceptions are event-driven and persist until their external outcomes are confirmed. Record handoff requests and acceptance for the uploader, respective BM, seller, Accounts and vendor manager. Sending a message is not evidence that a PO has been reopened, changed or closed. Invoices must be reconciled with accepted quantities and approved prices before the relevant stage finishes.

### Source decisions still required

DRR is named without a measurement window or quantity formula. Forecast coverage, existing stock, lead time and approval policy must be defined before calculating automatic PO recommendations. Accounting Central's import schema is absent. Row 45 ends in an incomplete sentence, so do not invent its missing instructions. Confirm the central uploader, seller acceptance interface, invoice validation rules and authorized closure process.

## 7. DLY-007: Ticket Raise & Follow-up

**Source:** `Daily Operations Master!rows 49-54`. **Source priority:** P1. **Recorded owner:** BM. This profile provides a shared case workflow for all applicable templates.

### Purpose and workspace

Create a support case queue with provider/account, case ID, authorized seller, affected items, category, status, last reply, next follow-up, case age and escalation owner. The detail workspace shows the issue summary, linked business incidents, communication timeline, attachments, promised actions and current disposition. A case may cover multiple affected items within its authorized scope.

Buy Box, OOS, pricing and other templates should reference the same registered case instead of storing separate ticket histories. Before a new case is recorded, show existing cases linked to the issue. External case IDs must be qualified by the relevant provider account so coincident identifiers cannot merge unrelated sellers' information.

### Typed inputs and actions

Employees prepare the category, subject, description and evidence; record an externally submitted case; add replies; set follow-up dates; request reopening; escalate with justification; or record a final disposition. Maintain append-only response and action history. Capture external receipt/reference and event time separately from the time the employee entered it into RetailOps.

The initial implementation can support guided external actions and evidence capture. Do not promise automatic case submission, replies or escalation without a verified supported integration and appropriate authorization. Message attempts, confirmed delivery and provider responses should remain distinct when an integration is introduced.

### Cadence and acceptance

The workbook specifies a daily review of pending cases. Each unresolved case also needs a next action, owner and follow-up time. Completing the daily follow-up review does not close every underlying case. Likewise, a provider marking a case closed does not prove the linked business issue is fixed. Route a closed-but-unverified case to verification, a reasoned follow-up or reopening. Record the business outcome from its own evidence.

### Source decisions still required

The workbook does not define category-specific deadlines, follow-up intervals, escalation levels or authorized recipients. These require configuration rather than an invented universal 24-hour SLA. Define when a case is considered duplicate, how a reopened case retains its history, and what evidence supports each closure reason. Avoid repeated notifications or follow-up submissions when a job retries.

## 8. DLY-008: Seller Communication & Query Resolution

**Source:** `Daily Operations Master!rows 55-58`. **Source priority:** P2. **Recorded owner:** BM. The workbook covers WhatsApp, phone, scheduled meetings and email with different response expectations.

### Purpose and workspace

Build a seller communication inbox ordered by unanswered requests and promised next actions. Each item includes verified seller/contact, channel, responsible employee, query category, related incident or PO, received time, response due, last contact, commitment, next follow-up and outcome. A shared timeline can show several channels without merging unrelated sellers' conversations.

Inventory, Buy Box, PO, payment and advertising discussions should link to existing records. Recording a seller message must not create another independent stock or Buy Box incident. Display the business issue's current state alongside the communication state, especially when the employee has replied but external work remains pending.

### Typed inputs and actions

Capture an incoming request, assign ownership, prepare or record a response, record seller acknowledgment, log a call summary, record commitments, schedule a meeting, track follow-up actions, escalate urgency and close with a reason. Manual logs should be labeled separately from integrated delivery receipts. Channels unavailable through verified integrations remain usable through deliberate external action and documented evidence.

Payment documents may require narrower permissions than ordinary seller coordination. External contacts do not receive RetailOps access merely because they are referenced in a conversation. Remote assistance mentioned by the workbook can be recorded as a manually conducted support session; it does not require building automatic remote computer control.

### Cadence and acceptance

The workbook states WhatsApp response within one to two hours, phone immediate or same day, meetings as scheduled and email within twenty-four hours. Preserve these channel-specific expectations. Response and resolution are different measures: a timely acknowledgment can satisfy a response requirement while the underlying issue stays open. Every unresolved query needs a next action and owner after the initial response.

### Source decisions still required

Specify the clock start, business versus elapsed hours, holidays, permitted pauses and escalation recipients. For WhatsApp, selecting a one-hour target and two-hour breach threshold would be a proposed interpretation requiring confirmation. Define which phone situations require immediate action and what that means numerically. Set the closure evidence and resolution deadline by query category rather than reusing the channel response SLA.

## 9. DLY-009: Priority Based Tasks

**Source:** `Daily Operations Master`, rows 59–66. **Source priority:** P1. **Proposed renderer:** `MANAGEMENT_REQUEST_V1`.

### Confirmed requirement

The workbook lists new RC for a new brand, RC inventory updates, Vendor Central cost checks, deal submissions, pickup-address confirmation, LMS training completion, sharing completion status and miscellaneous management assignments. All eight SOP cells are empty. `E59`, under Sub-Task No, contains an instruction rather than a numeric identifier. The meaning of RC is not defined.

### Workspace and execution

Provide a structured assignment workspace with a brief, required outcome, scoped seller/brand, relevant business objects, accountable employee, due date, dependencies, reviewer and acceptance criteria. Show deliverables beside an activity and decision timeline. Priority remains separate from due time and escalation policy.

The eight labels are selectable assignment categories. They must not become eight mandatory daily checkboxes. A management request concerning an existing pricing, inventory or listing issue should link to that workflow and incident. Sharing completion status is a delivery step, not automatically an additional recurring task.

Typed inputs include request category, objective, scope identifiers, required output fields, evidence requirements, dependency references, due instant and success criteria. Actions include accept, record a blocker, request clarification, attach a deliverable, submit, review and resubmit. Templates can expose different forms for different request categories while retaining the same task lifecycle and permission checks.

For LMS work, the configured output can include course identifier and version, completion date and completion evidence. Address confirmation should record the specific seller address and confirmation. These are proposed output contracts; the workbook does not supply them.

### Cadence, completion and review

Use management assignment or a defined business event as the initial trigger. There is no source basis for applying a blanket daily recurrence or fixed SLA to every category. Review routing must resolve a currently authorized person independently of the executor.

An assignment becomes reviewable when its configured deliverable and acceptance checks are satisfied. A completion checkbox alone is insufficient. A blocking dependency remains visible until resolved or given an explicit authorized disposition.

### Release acceptance and open decisions

- Publishing requires a complete brief, output schema, assignee policy, review policy and acceptance criteria.
- Rework preserves the original brief, submission and reviewer feedback.
- Linked corrective work does not create a second incident for the same issue.
- Scope revocation clears access to the brief and private attachments.
- RC terminology, category-specific SOPs, ownership and timing remain unresolved. They require definition before those categories are enabled.

## 10. DLY-0010A: Catalogue and Listing Optimization, Manual Process

**Source:** `Daily Operations Master`, rows 67–71. **Source priority:** P4. **Proposed renderer:** `LISTING_CHANGE_V1`, manual variant.

### Confirmed requirement

The source covers product details, title, highlights, brand/model, browse nodes, bullets, description, search terms and images. It then requests checking the listing after a 15–30 minute wait, including the applicable parent listing. It describes external Seller Central steps, not an existing integration contract.

### Workspace and execution

Use a content comparison workspace with the current listing beside proposed changes. Separate product details, written content, keywords, images and variation-family context. A persistent change summary identifies exactly which fields will change and which checks remain incomplete. The user should be able to inspect an image or field without losing draft text.

Typed inputs include internal catalog identity, seller, marketplace, SKU, source snapshot/version, proposed field values, image references, change rationale and evidence. Preserve the source Task ID as written. The five-bullet instruction can inform this template's initial definition, but must not be represented as a universal marketplace policy.

Actions distinguish saving a draft, submitting content for approval where configured, recording the external update, requesting verification and correcting a discrepancy. A template may require pre-publication approval for sensitive changes. The app should initially support recorded manual execution unless an independently validated and authorized write adapter exists.

### Cadence, completion and review

Start work from an approved optimization assignment or linked listing issue. The source supplies no mandatory recurring schedule. Treat 15–30 minutes as guidance for a first recheck, with the actual retry interval and deadline configurable. It is not a guaranteed propagation time.

Retain the before snapshot, exact approved revision, external submission evidence and a subsequent observation. Verification compares the intended fields for the same seller/catalog/marketplace identity. An external save receipt proves submission, not a changed public listing. When reliable automated observations are unavailable, require explicit manual verification evidence and identify it as human verification.

### Release acceptance and open decisions

- Editing proposed content after approval invalidates approval for the changed revision.
- An observation predating the update cannot prove its effect.
- Unchanged or partly changed listings remain pending or partly unresolved.
- Parent checks apply when the selected change affects an applicable parent.
- Missing observations remain unknown rather than successful.
- Category validation, required evidence, reviewer routing and verification deadlines need approved configuration. External menu instructions must be validated before encoding an automated action.

## 11. DLY-0010B: Catalogue and Listing Optimization, Bulk Process

**Source:** `Daily Operations Master`, rows 88–93. **Source priority:** P2. **Proposed renderer:** `LISTING_BATCH_V1`.

### Confirmed requirement

The source calls for obtaining a variation template, changing selected content, preserving variation fields, selecting `PartialUpdate`, uploading the file, checking its processing report, correcting errors and verifying the live listing. It names `parent_sku`, `parentage`, `relationship_type` and `update_delete` as relevant fields.

### Workspace and execution

Provide a batch workspace with scope selection, file import, schema/mapping checks, row-level change preview, approval, submission tracking, processing results and verification. The table shows SKU, parent relationship, changed fields, validation errors, external processing result and observed listing outcome. Users can filter failed rows and download an actionable correction file.

Typed records include source file hash, recognized template/schema version, batch identity, immutable row identity, seller/marketplace, field-change mask and parent-child relationships. Validate the supplied file against a supported schema instead of assuming every external template has identical fields or semantics.

Copying common content across children must be an explicit field selection and preview. Product-specific attributes cannot be overwritten simply because products share a parent. Blank fields need an intentional meaning under the validated schema; the application must not guess whether a blank means retain or clear.

Actions include validate file, review changes, approve where required, record submission, attach the processing report, prepare corrections and request verification. Corrections retain lineage to the earlier batch and attempt. Submission automation is a separately validated capability, not implied by this workbook.

### Cadence, completion and review

Trigger a batch from an authorized optimization assignment. The source specifies no daily recurrence. Its 15–30 minute wait is recheck guidance, not a completion guarantee.

Track accepted, rejected, pending and verified results per row. A successful file upload cannot complete failed rows, and a successful processing report cannot substitute for the required live-content check. Keep source files, approved diffs, submission references, processing reports and later observations as distinct evidence.

### Release acceptance and open decisions

- Reject foreign-seller SKUs, duplicate source rows and invalid variation relationships before execution.
- Preserve unselected fields and product-specific content.
- A processing report cannot be applied to another seller's batch.
- Mixed outcomes remain visible and prevent an all-complete claim.
- Retry handling preserves the original command or attempt identity.
- Error exports identify row, field, reason and corrective action.
- Supported upload schemas, approval policy, observation capability and correction deadlines require explicit configuration.

## 12. DLY-0011: GMS Analysis

**Source:** `Daily Operations Master`, rows 72–74; source title is `GMS Analyis`. **Source priority:** P3. **Proposed renderer:** `PERFORMANCE_ANALYSIS_V1`.

### Confirmed requirement

The workbook asks employees to review daily sales, compare against targets and identify gaps. It lists inventory OOS, suppression, Buy Box problems, pricing errors, listing removal and node changes as possible causes. These are investigation categories, not proven explanations for every sales movement.

### Workspace and execution

Build an analysis workbench over the existing authorized GMS data service. Reuse its reporting period control, source definitions and calculations. Tasks should not introduce a second GMS ingestion or financial metric engine.

Show brand and ASIN performance, selected actual and comparison periods, target version, variance, data coverage and freshness. An adjacent findings panel links observations to existing incidents and records recommendations, accountable owners and next actions. Employees need to distinguish an evidence-backed finding from a hypothesis awaiting investigation.

Typed inputs include seller/catalog scope, source dataset version, date range, time zone, currency, selected sales measure, comparison definition, target version, findings and linked issue identifiers. Actions include analyze, record a finding, attach supporting evidence, link or create eligible corrective work, submit and address review feedback.

A missing target remains missing. The application can permit a clearly scoped analysis without a target comparison where policy allows it, but cannot manufacture achievement percentages or silently claim the requested comparison was completed.

### Cadence, completion and review

Daily review is supported by the source. Exact due time, reporting cutoff, holiday behavior and escalation SLA are not defined. Those belong in the published template policy.

Submission seals the selected source data, target definition, calculations and analysis. Later corrected imports may support a new revision but cannot rewrite the submitted evidence. Review accepts the quality and completeness of the analysis. It does not certify that revenue recovered or that a linked operational issue is resolved.

### Release acceptance and open decisions

- Equivalent periods and currencies underpin comparisons.
- Missing or zero baselines cannot produce misleading growth results.
- Missing targets remain explicit and never become fabricated zero targets.
- Findings carry evidence or an explicit hypothesis label.
- OOS, Buy Box, pricing and support issues link to existing incidents instead of duplicating them.
- Full-portfolio authorization applies to submitted analysis and downloads.
- The source omits target ownership, comparison formulas, materiality thresholds, evidence requirements and reviewer policy. Define them before enabling automated conclusions.

## 13. DLY-0012 / ADS_WALLET_REPORT: Advertising and Wallet Daily Report

**Source:** `Daily Operations Master`, rows 75–80, Daily Business Report (1). **Source priority:** P2. **Proposed renderer:** `BUSINESS_REPORT_V1`, advertising and wallet variant.

### Confirmed requirement and identity

The source uses Adbrew performance exports, a reporting workbook, ads-wallet balances, validation and report sharing to brand communication groups. Performance data should cover a period one or two days before the current date. The title's named TL identifies a source cohort, not an authorization rule.

Retain `DLY-0012` as the source Task ID and give this variant its own internal template identity and `ADS_WALLET_REPORT` variant key. It must coexist with the GMS report variant without overwriting it.

### Workspace and execution

Provide a report composer with assigned-brand coverage, reporting-period selection, data-as-of labels, advertising metrics, sales metrics, wallet observations, exceptions, report preview and distribution history. Each required brand has a visible ready, missing or blocked state.

Typed inputs include performance dataset/version, period, currency, brand scope, metric definitions, wallet balance, wallet observation time, evidence and follow-up references. Performance data may describe an earlier closed day while wallet balance describes today. These timestamps must remain separate.

Actions include import or select approved data, record wallet evidence, investigate an exception, prepare a report, submit for review, export/share an approved artifact and record delivery. Use a validated connector only when its capability is available; otherwise retain an explicit manual workflow.

### Cadence, completion and review

Use daily reporting with a configurable completeness cutoff. The workbook does not resolve whether a particular source requires one or two days of lag. It also does not define a low-wallet threshold. Missing wallet data is not a zero balance.

Wallet replenishment follow-up links to seller communication. A receipt can document a claimed recharge, while a later balance observation documents the resulting balance. This workflow does not itself authorize payments.

Keep report acceptance, artifact generation and delivery separate. An export or queued message is not confirmed delivery. Without a supported messaging integration, provide a share package and retain manual delivery evidence.

### Release acceptance and open decisions

- Every required brand is accounted for, including missing data.
- Source snapshots and report revisions remain traceable.
- Performance periods and wallet observation times are correctly labeled.
- Low-balance automation stays unavailable until its threshold is configured.
- Failed delivery remains visible and retryable.
- Current recipient scope is checked before any automated distribution.
- Reporting lag, wallet thresholds, review routing, distribution recipients and delivery evidence remain policy decisions. No named person from the source title receives implicit access.

## 14. DLY-0012 / GMS_DAILY_REPORT: GMS Daily Business Report

**Source:** `Daily Operations Master`, rows 81–87, Daily Business Report (2). **Source priority:** P2. **Proposed renderer:** `BUSINESS_REPORT_V1`, GMS variant.

### Confirmed requirement and identity

The source requests today where available, yesterday, last seven days and month-to-date, with comparisons, ASIN investigation, target achievement, key issues and actions. Row 82 contains illustrative dollar figures. They are training examples and must never populate live reports.

Retain source Task ID `DLY-0012` with a separate internal identity and `GMS_DAILY_REPORT` variant key. The named TLs in the source title are cohort references, not fixed reviewer accounts or permission grants.

### Workspace and execution

Use a performance-report composer containing period comparisons, target progress, top and declining ASINs, issue evidence, commentary and action ownership. Reuse report infrastructure from the advertising variant while configuring different sections and validation rules.

Typed inputs include source dataset/version, measurement dates, time zone, currency, sales measure, target version, comparison periods, completeness status, findings and linked actions. Keep GMS, ordered revenue and shipped revenue distinct according to their actual source definitions. Do not sum them or assume they are interchangeable.

Actions include select a complete dataset, inspect changes, document findings, link corrective work, compile, review, export and record distribution. The task should display optional today data as partial whenever its source period is incomplete.

### Cadence, completion and review

Morning review is stated in row 87. Exact due time and a complete reporting cutoff remain configurable. Define yesterday and seven-day periods in the approved time zone and compare equivalent windows.

MTD divided by a full-month target measures target achievement. A separate pacing expectation is needed before labeling that result behind schedule. Specify whether MTD year-over-year uses the same elapsed calendar period. Growth with a zero or missing baseline requires an explicit not-comparable result rather than fabricated zero growth.

Seal calculations, source snapshots, target definitions, evidence and the report artifact on submission. Later data corrections produce a new report revision. Approval accepts the report, while individual corrective incidents retain their independent outcomes.

### Release acceptance and open decisions

- Source examples never become actual figures.
- Partial-day data cannot masquerade as a closed-day comparison.
- Missing targets, undefined growth and mixed currencies remain explicit.
- Source and target versions are reproducible for each report.
- Findings distinguish observed evidence from proposed causes.
- Action owners and due dates survive report updates.
- Define significant-change thresholds, metric semantics, period alignment, target ownership, reviewer routing and distribution requirements. The workbook supplies none of these as complete executable policies.
