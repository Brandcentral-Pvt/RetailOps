# Tasks rebuild: complete product and delivery plan

Date: 2 December 2026.

Status: R0 planning deliverable. Proposed implementation contract; no runtime, schema, schedule, permission or production change.

Source baseline: `main` at `f25503d2494d45921540d722ea9c3293a74a05f7`, after PR #357.

Audience: product owner, operations, frontend/backend engineers, QA and deployment owner.

## 1. Decision and scope

Rebuild the Tasks frontend and its application boundaries around the actual operational workflows in the supplied trainer workbook. The finished module must provide one Template Studio, one assigned-work experience, independent review, operational oversight and consistent reporting. Each workflow gets an appropriate workspace, typed actions and completion rules. A collection of generic checklists with different titles does not meet the requirement.

The rebuild retains existing task identities, immutable submissions, evidence, reviews and audit history. It also retains proven authorization and transaction invariants. Clean implementation does not require deleting business records or numbered migrations. There must be one authoritative writer for each task and occurrence throughout migration, and one task authority at the end.

This plan covers all 14 workbook workflow variants, including the first complete Buy Box workflow, and incorporates the supplied neutral dashboard reference. It does not claim that all required external integrations already exist.

### Availability decision

The user has requested a clean rebuild but has not selected whether deployed Tasks should be unavailable during construction. The recommended working assumption is to keep the current deployment usable while developing the replacement, then perform a controlled cutover. This assumption allows planning and implementation to proceed without a removal-only production release.

If the user selects removal first, R1 must additionally retire visible Tasks entry points, block all retired task writers and fence queued work. Task-dependent OOS access needs a retained compatibility path or an explicitly accepted outage. Historical records remain intact under either approach. Hiding the sidebar alone is not retirement.

### Relationship to prior work

The earlier replacement phases and PR #357 are an implementation baseline, not work to erase blindly. This proposed R0-R15 sequence replaces the next delivery sequence once adopted. Existing preservation, authorization, evidence and OOS constraints continue to apply. Earlier phase documents remain records of what was implemented; this plan does not retrospectively mark new requirements complete.

Read the three documents as one contract:

1. **This master plan:** product structure, architecture, sources, design and delivery sequence.
2. [Template catalog](TASKS_REBUILD_TEMPLATE_CATALOG.md): all 14 workflow designs, source rows, actions, evidence and outcome rules.
3. [Acceptance and rollout](TASKS_REBUILD_ACCEPTANCE_AND_ROLLOUT.md): measurable acceptance cases, unresolved policy decisions, retirement and rollback.

The [source register](TASKS_REBUILD_SOURCE_REGISTER.json) records workbook provenance, field completeness and the exact profile-to-row mapping.

## 2. What the workbook actually contains

Source: `BC_Daily_Ops_14_Master(Trainer).xlsx`, worksheet `Daily Operations Master`. SHA-256: `fbf1dd7f5e74fc07c158912da1dfde91325eaf0ce7e4031d675bcd2ff441a444`.

The workbook has one visible sheet, 26 columns and 92 populated data rows, from row 2 through row 93. The used-range metadata extends to row 94, but that row has no populated data. There are 14 distinct task-title variants under 13 distinct source task IDs because `DLY-0012` has two Daily Business Report variants. `DLY-0010A` and `DLY-0010B` are separate source IDs. There are no spreadsheet formulas or embedded media in this input.

| Source ID / profile | Priority | Source rows | Recommended workspace |
| --- | --- | --- | --- |
| DLY-001 | P1 | 2-20 | Top ASIN portfolio monitoring and linked exceptions |
| DLY-002 | P1 | 21-26 | Buy Box investigation, corrective action and recovery |
| DLY-003 | P2 | 27-32 | Approved-price reconciliation and dispute approvals |
| DLY-004 | P1 | 33-37 | OOS issues, seller commitments and replenishment |
| DLY-005 | P1 | 38-44 | DF order preparation and dispatch board |
| DLY-006 | P3 | 45-48 | PO lines, acceptance, disputes and invoice handoffs |
| DLY-007 | P1 | 49-54 | Shared support cases and follow-ups |
| DLY-008 | P2 | 55-58 | Seller queries, response clocks and commitments |
| DLY-009 | P1 | 59-66 | Structured management assignments |
| DLY-0010A | P4 | 67-71 | Manual listing content comparison and verification |
| DLY-0010B | P2 | 88-93 | Bulk listing file validation and processing |
| DLY-0011 | P3 | 72-74 | GMS analysis and evidence-backed action planning |
| DLY-0012 / ADS_WALLET_REPORT | P2 | 75-80 | Advertising, sales and wallet report composer |
| DLY-0012 / GMS_DAILY_REPORT | P2 | 81-87 | GMS performance and action report composer |

The profile keys for the two reports are proposed internal identities. Preserve the source code and title separately. Existing `DLY-0012-1` / `DLY-0012-2` records require an audited mapping; title order in a spreadsheet cannot decide persistent identity. The earlier `BBX-001` proposal maps to `DLY-002` through an explicit identity crosswalk, avoiding two unrelated Buy Box templates.

### Gaps and interpretation rules

Eighteen columns have no populated data: Function, Team, Expected Output, Support Person, Support Document, Frequency, Trigger, Target, TAT, SLA, Completion Evidence, Reporting Method, Reviewer, Review Status, Achievement, Variance, KRI and KPI. Some corresponding instructions appear in SOP prose. Blank runtime fields such as Achievement or Review Status are normal for a training master; blank publication policies still need resolution before activation.

The Owner column has `BM` on 57 rows and is blank on 35. This is a role hint, not a user assignment or access grant. All eight DLY-009 rows lack SOP text. The Sub-Task No column contains only one nonempty value, a descriptive sentence in E59. Generate stable activity keys during reviewed normalization instead of treating that column as reliable numbering. F42:F43 is merged; row 43 continues the backup order-processing instructions.

The sheet mixes alternatives, instructions, expected outputs, examples, independent activities and multi-party processes. Import must classify these deliberately:

- Inventory sources are alternative capture paths. Do not require employees to repeat the same check in three portals.
- DLY-001 overlaps OOS, pricing, cases, communications and analysis. The proposed portfolio hub also links Buy Box work. It should aggregate shared work and admit new issues only when no matching active issue exists.
- The DLY prefix does not establish daily recurrence. The SOP includes twice-weekly, weekly, monthly, Monday/Thursday, event-based and on-demand activity.
- The source's illustrative ASIN counts, revenue losses and dollar sales figures remain training examples. They never seed operational dashboards.
- Portal menu paths and stated processing limits are source instructions, not independently verified current external-platform contracts.
- Unclear statements, including the MRP/ASP percentage, RC terminology and DRR quantity calculation, cannot become automatic decisions until defined.

### Why the current import path must change

The current [daily operations importer](../../backend/services/pems/dailyOpsImporter.js) supplies durations, due times, Monday-Saturday run days and eight-hour TAT/SLA defaults. It collapses P3 and P4 into LOW, infers owners and derives duplicate reporting suffixes from encounter order. [Routine import](../../backend/services/pems/routineService.js) can generate today's work as part of import.

These are implementation assumptions, not complete requirements from this workbook. The replacement importer must create drafts only, retain source provenance, show suggested values separately, preserve P1-P4 distinctions and require explicit validated policy before publication or scheduling. Re-import should produce an idempotent source diff and a new draft, never overwrite a published version or start work.

## 3. Product structure and navigation

Keep the five existing top-level Tasks destinations so the rebuild does not introduce another competing menu. Add focused subordinate routes only where an actual workflow requires them.

| Destination | Main user | Required contents |
| --- | --- | --- |
| My Day | Assigned employee | Due work, returned work, waiting dependencies, verification progress, priority and next action; only currently authorized assignments |
| Templates | Admin / authorized operations manager | Fourteen profile definitions, drafts, versions, renderer preview, assignments, policies, schedules and retirement |
| Operations | Authorized manager | Workload, overdue work, open business incidents, source failures, handoffs and escalation routing |
| Reviews | Assigned independent reviewer | Human-review submissions and system-verification exceptions; exact submitted revision, evidence and decisions |
| Reports | Authorized manager / scoped reader | Completion, business outcomes, SLA performance, source coverage, reviewed business reports and historical access |

Within My Day, open a task-specific full-page workspace for wide data, content editors, PO pipelines and bulk processing. Use a drawer for quick inspection or a small decision, not an entire complex workflow forced into a narrow panel. Preserve browser back/forward, deep links, filters and unsaved-input protection.

Within Operations and Reviews, cases and escalations are filtered subviews backed by shared business objects. They do not need separate top-level applications. A report-generation task opens its composer from My Day; the approved report artifact appears in Reports.

Historical records have an explicit archive/read-compatibility surface. The finished product should not require users to choose between an "existing" and a "versioned" task engine. Legacy links resolve the correct historical identity without routing an old ID into a new handler accidentally.

## 4. Visual and interaction design

Use the supplied Modulix reference for the visual direction: light neutral canvas, white surfaces, thin borders, restrained shadows, rounded cards, dark typography, outline icons, compact summaries and quiet tables. Retain RetailOps branding and meaningful task data.

### Proposed design rules

- Use the app's shared UI primitives, Tailwind foundation and Lucide icons for the rebuilt module. Avoid introducing another component framework. Scope Tasks tokens so the rest of RetailOps is unaffected.
- Suggested starting tokens are a `#F7F8FA` canvas, white cards, `#E5E7EB` borders and near-black primary text. These are design proposals, not colors measured from the reference image. Validate actual contrast at implementation.
- Use a consistent spacing scale, clear page title, one main action and a compact filter row. Put three to five meaningful metrics above the working area when those metrics help the task.
- Separate status from severity. An amber warning may mean stale evidence; it must not look identical to an overdue P1 incident. Pair color with text and icons.
- Long tables use server pagination, pinned business identity, controlled horizontal scrolling, visible selection counts and responsive detail views. Keep primary actions reachable at narrow widths.
- Show "No eligible work", "No issues found with complete coverage", "Data unavailable", "Loading" and "Access removed" as different states.
- Display source and observation time beside monitoring values. Display reporting period and completeness beside financial figures. Do not fill cards with invented trends or placeholder zeroes.
- Use conditional sections. Healthy ASINs need a monitoring result, not irrelevant correction forms. A backup source asks for its reason and provenance only when selected.
- Autosave drafts where supported, but keep save, mark an activity complete, submit, approve and verify as distinct actions. An uncertain network response must offer retry of the same command.
- Keyboard navigation, focus return, readable text, input labels, error association and status announcements are acceptance criteria. Verify 390, 768, 1024, 1366 and 1920-pixel layouts in the real application shell.

### Shared workspace frame

Every workspace provides task identity and pinned template version, authorized seller/brand context, assignee, due time, current work state, review state and business outcome. Below that frame, the body changes by profile: portfolio grid, price reconciliation, order board, PO line pipeline, communication inbox, content editor, import wizard or report composer. Activity instructions are available beside the action they explain instead of dominating the page with an entire SOP document.

A detail timeline connects source observations, employee actions, handoffs, external receipts, submissions, decisions and verification attempts. Sensitive records remain subject to current authorization even when their parent task was created earlier.

## 5. Template Studio and source normalization

Template Studio needs a guided editor with eight sections: identity and workspace, activities and branches, data sources, assignments and handoffs, cadence and deadlines, evidence and completion, review/verification/escalation, and preview/publish history.

### Required definition

Each published version specifies:

1. Stable template identity, explicit profile key, source-code aliases, display name, priority and schema version.
2. A trusted workspace renderer and allowed activity/action adapters. Configuration is data-only; no arbitrary JavaScript, SQL, HTML execution, shell commands or administrator-supplied fetch URLs.
3. Typed entities and outputs: catalog items, price rows, order shipments, PO lines, cases, communication records, content changes, report sections and attachments.
4. Required, optional and conditional activities, alternative-source groups, dependencies and permitted handoffs.
5. Current assignment resolver, seller/marketplace scope, optional validated brand narrowing and accountable owner.
6. Schedule or event trigger, timezone, business calendar, due-time policy, missed-run handling and separate activity checkpoints.
7. Evidence requirements, source freshness, coverage denominator and the exact submission/completion predicate.
8. Human-review policy, system-verification policy where applicable, authorized escalation route and fallback queue.

### Workbook field mapping

| Workbook fields | Product treatment |
| --- | --- |
| Seq, Task ID, Main Task | Source identity and provenance; not the database primary key |
| Priority | Preserve P1-P4; map visibly to scheduling/urgency rules |
| Sub-Task No, Sub Task, SOP | Reviewed activity keys, instructional content, alternatives and outcome definitions |
| Function, Team, Owner | Assignment hints requiring explicit current account/role and scope mapping |
| Expected Output | Typed result schema and acceptance criteria, including outputs found in SOP text |
| Support Person, Support Document | Authorized handoff roles and approved supporting documents |
| Frequency, Trigger | Recurrence/event policy; never inferred solely from DLY in the ID |
| Target | Named metric, units, reporting basis and versioned target reference |
| TAT, SLA | Separate expected working time, response deadline and outcome deadline where relevant |
| Completion Evidence | Allowed evidence types, required fields, source identity and freshness |
| Reporting Method | Artifact format and authorized distribution workflow |
| Reviewer | Explicit independent reviewer policy and current authorized routing |
| Review Status | Runtime decision projection, not a seeded approval |
| Achievement, Variance | Calculated results from defined metrics and source snapshots |
| KRI, KPI | Explicit metric definitions; no invented score when the source is blank |

Import shows source values, extracted prose rules, proposed suggestions and unresolved fields separately. Validation identifies the source row and a human-readable correction. Preserve source-file hash, sheet and row spans. Do not store credentials found in uploaded operational files or accept unsupported executable spreadsheet content.

Preview renders the exact selected profile with clearly labeled sample data and permits no task creation, external call or schedule activation. Publishing is immutable and separately authorized. Editing a published template creates a new version. Existing work remains pinned to its original definition and policy.

R3 represents all 14 profiles as drafts, but executable preview and publication are available only for implemented, supported renderers and action contracts. Profiles awaiting their owning implementation phase remain visibly unavailable for execution. A placeholder or static mockup cannot pass the preview/publication gate.

## 6. Assignment, scheduling and coordination

Seller identity is the authorization boundary. Product brand is a catalog dimension and cannot grant access by display-name matching. A user with no eligible sellers receives no seller-owned work. A mixed-portfolio task requires current access to the full aggregate; operational reassignment must be audited rather than silently shrink the historical submission.

Default proposed grouping is one monitoring occurrence per template/profile, occurrence and employee, with grouped authorized sellers and child business items. Shared PO processing and external cases instead use their own business identity, with role-specific handoffs. One shared PO upload must not be duplicated for every BM. Exact grouping is part of the published profile policy.

Scheduling must support daily, selected weekdays, twice-weekly, monthly, event-based and on-demand work. Composite processes need activity checkpoints, such as Monday PO receipt and Thursday confirmation, without creating independent copies of the same PO. Persist UTC instants and display the configured business timezone. Initial proposed local timezone is Asia/Kolkata, consistent with the user's operating context; individual calendars and hours still require configuration.

Use a unique occurrence identity independent of template version so republishing cannot create a duplicate daily task. Do not silently backfill every missed day after an outage. Persist missed/deferred outcomes and require an authorized replay policy. Repeated monitoring links existing open incidents, cases and POs.

Handoffs record the requested action, current sender and recipient, scope, due time, acceptance, result and return reason. "Waiting for seller", "Waiting for Accounts" and "Waiting for external support" need an owner and next follow-up. External actors can be recorded without granting them a RetailOps account or internal permissions.

The workbook's 13:30 requirement applies to order-label download, not delivery. Its channel response targets are not universal task-resolution SLAs. The two selected days for twice-weekly work, holiday behavior, clock start events and pause rules belong in approved policy. Until resolved, affected schedules remain drafts.

## 7. Execution, review and business outcome

Keep three independent projections visible:

- **Employee execution:** assigned, in progress, blocked/waiting, submitted, returned for rework or cancelled.
- **Acceptance:** not required, pending review, accepted, correction requested or rejected.
- **Business outcome:** unknown, open, awaiting verification, partially resolved, verified resolved, verification unavailable, escalated or completed with approved exceptions.

These are product concepts to map to the single canonical lifecycle, not instructions to introduce another independently writable status engine. Preserve existing historical statuses and attribution. Human acceptance must not rewrite an observation or mark an unverified business condition healthy.

### Policy-driven submission

```mermaid
flowchart TD
  S["Sealed submission"] --> P{"Outcome policy"}
  P -->|"System verification"| V["Fresh evidence check"]
  P -->|"Human review"| R["Authorized review"]
  V -->|"All required criteria met"| C["Verified outcome"]
  V -->|"Unresolved or unavailable"| R
  R -->|"Corrections required"| W["Rework and resubmit"]
  W --> S
  R -->|"Work accepted or exception allowed"| D["Recorded disposition"]
```

For DLY-002, preserve the user's system-first requirement: after the configured delay, verify the exact affected items using admissible fresh observations; escalate unresolved or unverifiable items to a currently authorized manager/supervisor or fallback queue. The shared review page can inspect history earlier, but an ordinary human approval cannot bypass the required recovery policy.

For a report or analysis task, an authorized human review may be the primary acceptance path. For a listing update, successful submission to the external platform and observed publication remain separate checkpoints. For a support case, external closure does not automatically resolve the linked inventory or Buy Box incident.

A monitoring review such as DLY-001 can finish its review activity while linked incidents remain open, with both facts visible. A recovery-required task cannot show all resolved while required issues remain open. A policy-approved waiver is an explicit exception, with reason and authority, never a fabricated recovery.

### Integrity and automatic employee updates

Commands carry request identity, expected revision and exact task/submission/item identity. Task changes, audit, receipts, review decisions and required downstream job/outbox admission commit atomically. Retried commands return the same receipt after current authorization is rechecked. Concurrent conflicting decisions allow one valid transition.

Submissions are immutable snapshots of outputs, source references, evidence, scope and policy. Rework creates a new revision, preserves history, requires fresh evidence where the policy demands it and invalidates older pending verification or review decisions. A late result cannot overwrite corrected work.

Committed invalidations update employee and reviewer views through canonical refetch, with polling/reconnect recovery. Protect unsaved inputs and uncertain mutation identities. Clear private cached data and fence delayed responses after observed authorization loss. Do not display success based solely on a socket message or optimistic UI state.

### Reviewer and escalation authority

Assignment, effective capability and current seller/marketplace access are all required. Self-review is denied, including for an administrator. Supervisor hierarchy alone does not grant access to a portfolio. Resolve named reviewers against current active accounts; ambiguous or missing routing enters a visible authorized fallback queue. Workbook names in report titles are cohort hints, not hardcoded accounts.

System jobs use explicit service identity, bounded scope, durable leases and current checks at admission and commit. They must survive restart, respect rate limits and deadlines, and stop accepting results after cancellation, reassignment, revocation or superseding submission. Never hold database locks across provider calls.

## 8. Source and integration readiness

The following is a source-code assessment, not certification of live data, credentials, production flags or external availability. Required source envelopes include value, source/account, exact business identity, reporting window, observed time, received time, coverage, freshness and an explicit unknown/error reason.

| Capability | Evidence at the audited baseline | Required implementation treatment |
| --- | --- | --- |
| Users, permissions and seller scope | Canonical access/profile services and current-scope replacement checks exist | Reuse and test on every read, write, export, job and evidence download |
| ASIN/catalog details and monitoring fields | Catalog data includes prices, rating, review count, LQS and availability-related fields | Build typed source projections; legacy display fallbacks are not verification evidence |
| Exact Buy Box identity | Merchant mapping and seller/catalog/marketplace observation structures exist | Reuse identity and immutable observations; validate delivery/offer context where required |
| Fresh authoritative Buy Box proof | Current capture explicitly leaves observation time unknown because the bundled adapter does not establish it | Automatic recovery stays blocked until an approved adapter provides the required provenance |
| GMS and sales | Canonical GMS daily facts and scoped analytics exist | Reuse metric definitions, periods, coverage and target links |
| Ads performance | Canonical Ads metrics and coverage-aware calculations exist | Reuse ACOS, ROAS, CTR and TACoS; do not create a second calculation engine |
| Targets | Existing GMS/dashboard target services distinguish target periods and availability | Pin target identity/version; distinguish achievement from expected pacing |
| OOS reconciliation | Source import, policy, reconciliation, incidents and export services exist | Extract an explicit compatibility adapter and validate before any old path is retired |
| Approved ASP | No dedicated authoritative Accounting Central price integration was identified in the inspected scope | Obtain a versioned schema and real sample; implement validated import/manual capture before optional connector automation |
| DF orders, invoices, labels and shipping manifests | No dedicated complete DF processing integration was identified | Define account/order/shipment contracts; provide evidence-backed manual/import mode until an approved connector exists |
| POs, seller acceptance and invoices | No dedicated complete PO handoff integration was identified | Introduce typed PO/line sources, approved file mappings and multi-role handoffs |
| Ads wallet balance | Spend and budgets exist, but they do not establish current wallet balance | Separate timestamped wallet observations, configured low-balance policy and recharge follow-up |
| External support cases and communications | No verified end-to-end Vendor Central case/WhatsApp/phone delivery contract was identified | Structured manual records first; enable specific integrations only after capability and recipient checks |
| Transaction-level total order count | GMS units and Ads order measures have different meanings | Establish the intended total-order source; never substitute units or attributed ad orders |

Repository evidence: [Buy Box contract](../../backend/services/pems/replacementBuyBoxContract.js), [GMS page analytics](../../backend/services/gmsAnalyticsPageService.js), [GMS analytics](../../backend/services/gmsAnalyticsService.js), [Ads canonical metrics](../../backend/services/adsCanonicalMetrics.js), [target definitions](../../backend/services/dashboardTargets.js), [OOS monitoring](../../backend/services/oos/oosMonitoringService.js).

### Three honest operating modes

Each profile declares which capabilities are available:

1. **Integrated:** a validated adapter reads or acts with approved scope and produces a durable receipt.
2. **Imported or manually recorded:** a user supplies an external report, receipt or observation with provenance, subject to validation and review.
3. **Unavailable:** the required evidence or integration is missing. The task shows the gap and permitted next step.

Imported or manual evidence can support a separately labeled human attestation when policy allows. It cannot silently become an automated provider-verification result. No read-only data adapter implies permission to change marketplace prices, inventory, listings, orders, POs, payments or support cases. Those actions need their own explicit capability and authorization boundary.

The workbook's portal instructions can guide a user to perform external work and record the result. This planning exercise performs none of those actions, sends no messages and connects to no external account.

System-first Buy Box recovery is a required final capability, not an optional enhancement. A manual fallback can make interim work usable, but cannot close that acceptance gate. Source integration or adapter improvements needed to establish fresh authoritative observations are part of R5's scope and must pass live-source acceptance before the completed module is released.

## 9. Backend and database work plan

### Reuse the durable foundation; replace the product boundaries

Retain the integrity rules already implemented in the replacement foundation, execution persistence, review persistence and outbox. Refactor them behind cohesive modules rather than extending the large legacy service indefinitely. Keep the existing access-profile service, database migration runner, shared queue infrastructure and Downloads infrastructure.

The proposed boundaries are template governance, assignment/scheduling, execution/handoffs, incidents/observations, verification jobs, human reviews, evidence, cases/communications and reporting. A boundary owns its state and transactional rules. UI renderers consume public contracts, not direct legacy service internals.

Preserve canonical PEMS identities where they already represent the correct business entity. Additional records for PO lines, orders, communications, report artifacts or job attempts should reference that authority and exact external identity. A new module folder does not justify a second task database or independently writable lifecycle.

### Data responsibilities

| Entity or record | Required invariant |
| --- | --- |
| Template identity and aliases | Stable identity; source ID and reporting variant preserved; audited legacy mapping |
| Published template version | Immutable full definition, source provenance, renderer/schema/policy versions and content hash |
| Schedule and occurrence | Explicit calendar and timezone; one occurrence per business identity; replay-safe admission |
| Task and portfolio | Canonical task ID; pinned version and membership; current authorization on access |
| Activity output / handoff | Typed result, actor, revision, dependency and acceptance; waiting retains next owner/action |
| Business work item | Exact seller/account/marketplace plus catalog, case, order/shipment or PO/line identity |
| Incident | One open incident per defined signal identity; linked across recurring tasks and specialist workspaces |
| Observation and source snapshot | Append-only evidence with source, observed/received timestamps, coverage and policy provenance |
| Submission | Immutable outputs, entity references, evidence and source/policy versions |
| Review decision | Exact submission/item revision, independent actor, feedback and idempotent request |
| Verification job / attempt | Atomic admission, due time, bounded retry/deadline, fenced lease and sanitized outcome |
| Escalation | Incident/submission/level identity, current authorized recipient, deduplicated notification and history |
| Evidence / report artifact | Private object, content hash, scope and retention; current authorization at download |
| Audit / outbox / receipt | Committed business event and replay identity; no sensitive payload in shared invalidations |

Use additive, idempotent SQL Server migrations with validated constraints and indexes. Preserve numbered historical migrations. Use parameterized queries and bounded pagination. Benchmark actual query plans before adding speculative indexes. Test migration reruns and historical count/identity reconciliation in disposable and staging databases.

### API behavior

Design resource contracts for templates/versions, schedules, assigned work, typed commands, items, handoffs, submissions, reviews, verification, cases, reports and private evidence. Exact endpoint names are an R2 implementation decision after compatibility review.

Reads expose bounded filters, cursor/page metadata, capability state, scope-safe totals and data-as-of information. Mutations require expected revisions and request receipts. Bulk commands explicitly define all-or-nothing versus per-item results and never interpret an empty selection as all items. Authorization failures, unavailable data and genuine empty results have distinct responses.

Legacy routes either delegate to this authority for an explicitly mapped entity or return a deliberate retired/archive response. They must not fall back to another writable engine. Current browser generation switches cannot be the server's authority for selecting a task handler.

## 10. Reporting, exports and operational control

Reuse GMS, Ads and Targets read models. Tasks stores report definitions, snapshots, commentary, decisions and artifacts; it does not become another financial fact store.

Separate operational metrics:

- Work assigned, started, submitted, returned and accepted.
- On-time execution and response performance against the pinned calendar and SLA.
- Covered, stale, unknown and excluded source populations.
- Business incidents opened, verified resolved, still open, escalated and waived.
- Verification attempts, backlog, source failures and unroutable escalation.
- Pending seller/Accounts/vendor/support handoffs and next-action age.

Do not combine accepted work with verified business recovery in one completion percentage. Every percentage needs a named denominator and reporting period. Zero or missing denominators produce an explicit unavailable result under the canonical metric contract, not a fabricated 0% or 100%.

Financial comparisons require matching currency, seller scope, measure and period. GMS, ordered revenue, shipped revenue, ad-attributed sales and total sales are distinct. Ratios derive from the relevant summed inputs with compatible coverage, not averages of percentages. Preserve legitimate negative source adjustments. Show incomplete periods and missing targets explicitly. MTD achievement against a full-month target is different from pacing against an expected elapsed-period target.

Exports include the full authorized selected dataset, filters, period, metric definitions, source freshness and human-readable error rows where relevant. Large exports run as durable jobs in the shared Downloads experience with progress, retry, history and current access checks. Preserve report revision and artifact hash. A generated report, approved report and delivered report have different states; delivery needs a receipt or clearly labeled manual evidence.

Operations also needs source-health and job-health views: last valid observation, stale coverage, pending/failed imports, lease timeouts, retries, unknown routing and queue age. Logs and traces identify task/attempt/request IDs without exposing credentials or private evidence content. Set alert thresholds and performance SLOs from measured staging capacity before release.

## 11. One phase per pull request

The prefix R distinguishes this complete rebuild plan from the earlier implementation phases. Each phase is one reviewable PR with its own exit evidence. A later phase can prepare independent adapters in parallel, but activation follows the dependency gates. Phase boundaries do not excuse leaving hidden prerequisites unfinished.

| Phase | Deliverable | Depends on | Exit evidence / main ownership |
| --- | --- | --- | --- |
| R0 | Workbook audit, 14-profile catalog, design, source readiness, decisions and complete acceptance/cutover plan | Supplied workbook and current main | All 92 rows traced; scope and unresolved decisions explicit. Product + engineering. This PR. |
| R1 | Isolate shared dependencies and establish central retirement/admission controls; inventory old APIs, producers, workers and archive links | R0 | Startup and shared catalog/OOS behavior intact; all writers and queued paths identified and controllable. Backend + QA. |
| R2 | Canonical contracts and additive core changes for profiles, source aliases, typed items, policies, occurrence identity and handoffs | R1 | Disposable SQL integrity, concurrency, current scope, idempotency and migration reruns. Backend. |
| R3 | Fresh Template Studio, exact preview for installed renderers and draft-only workbook import | R2 | All 14 draft profiles coexist; missing policy or unsupported renderer blocks publication; import/re-import never starts work. Frontend + backend + operations. |
| R4 | New My Day and task frame, assignment/calendar scheduling, typed execution, evidence, handoffs, human review/rework and employee updates; usable DLY-009 profile | R2-R3 | End-to-end assigned work and independent review; conflict/revocation/reconnect tests; no guessed DLY-009 success criteria. Full stack + QA. |
| R5 | DLY-002 Buy Box vertical plus durable verification, retry/recovery, partial outcomes and authorized escalation | R4 and approved source contract | Exact-merchant fresh-evidence cases, restart/cancel fencing and deadline handling. Live auto-verification remains gated by actual provider proof. Backend + frontend + integration owner. |
| R6 | DLY-004 OOS workspace, source alternatives, commitments and recovery; deliberate old-OOS compatibility | R4-R5 shared jobs/incident contracts | Quantity versus availability, stale/conflicting evidence, safe binding/history and replenishment verification. Operations + full stack. |
| R7 | DLY-003 approved-ASP comparison, dispute sheet, line-manager/vendor handoff and correction recheck | R4-R5 and approved-price samples | Inclusive INR 5 boundary, effective-date/basis validation, immutable approvals and partial corrections. Pricing owner + full stack. |
| R8 | DLY-007 case workspace and DLY-008 communication inbox, response clocks, linked issues and delivery evidence | R4 and shared incident/case contracts | Response versus resolution, deduplicated cases, current recipients and visible failed delivery. Operations + full stack. |
| R9 | DLY-005 DF order board, fallback processing, invoice/label/manifest records and cutoff handling | R4, R8 and real order samples | Per-order partial results, distinct printing/packing/pickup/dispatch states, approved private-label handling. Fulfillment owner + full stack. |
| R10 | DLY-006 PO imports, line-level validation, weekly checkpoints, seller acceptance, price disputes and Accounts handoff | R4, R8 and PO/Accounting schemas | Replay-safe imports, zero initialization only where allowed, quantity/price controls and accepted handoffs. PO/Accounts owners + full stack. |
| R11 | DLY-0010A/B manual content workspace and bulk listing pipeline | R4-R5 and supported listing/import contracts | Approved field diffs, correct parent/child scope, per-row failures, processing receipts and post-change verification. Catalog owner + full stack. |
| R12 | DLY-0011 GMS analysis and DLY-001 Top ASIN portfolio hub | R5-R11 and canonical GMS/Ads/Targets reads | Comparable metrics, traceable findings, correct priority cohort and shared issue links without duplicate corrective work. Analytics owner + frontend/backend. |
| R13 | Both DLY-0012 report composers, wallet observations, review, export and distribution tracking | R8, R12 and wallet/report policies | Stable variant identity, separate performance/wallet timestamps, complete brand coverage and versioned artifacts. Reporting owners + full stack. |
| R14 | Complete Operations and Reports, performance/security hardening and full workflow acceptance | R4-R13 | Fourteen-profile role/device matrix, representative large-data/concurrency tests, source health and operational runbooks. QA + engineering + operations. |
| R15 | Staged production cutover, identity/history reconciliation and final legacy code/write-path removal | R14 plus rollout decision and operational acceptance | One active writer/scheduler, no reachable superseded UI, working archive links, backup/recovery and rollback evidence. Deployment owner + operations. |

### Scope control inside these phases

R4 includes the shared case/communication record primitives needed to log an external receipt or seller handoff. R5 can therefore complete its first vertical workflow without waiting for the richer case and inbox screens in R8. Likewise, R12 consumes established specialist issue identities rather than duplicating their business logic.

R5 provides the durable verification mechanism reused by later profiles, but each profile must prove its own source and outcome predicate. A working Buy Box fixture does not certify stock, price, listing or shipping evidence.

An implementation PR may merge with its feature inactive while an external source prerequisite is still being resolved. Its production acceptance gate stays open, and the work must remain visible in the release register. Merged code and a completed business capability are different milestones.

R14 is not where basic behavior is tested for the first time. Every implementation PR needs targeted unit/contract tests, SQL integration when persistence changes, and browser cases when workflow behavior changes. R14 adds combined workloads, full role/device coverage and release rehearsal. Tests should prove business behavior and meaningful failure modes rather than mirror implementation details.

No delivery date is promised from the workbook alone. The critical path includes authoritative source samples/access, policy decisions, staffing and staging readiness. Record estimates and owners after R1 discovery; do not disguise unknown provider work as a frontend estimate.

## 12. Final removal and cutover definition

The current module is only fully retired when old pages, editors, experience switches, write APIs, scheduled producers, queued consumers and ruleset fallbacks cannot create or mutate retired work. Import reachability and direct endpoint tests must prove this. Delete dead UI, CSS and services after extracting shared consumers and passing the history/OOS acceptance gates.

Do not delete files solely because their name contains task or PEMS. The current live-data sync imports a Buy Box contract from that directory. OOS access uses task identity and policy. Seller/global dashboards query task records. The legacy `/api/tasks` path writes a separate task model and can also write Actions. The Objectives overview uses a task-named controller for other product behavior. These require explicit boundary decisions in R1.

Keep task IDs, source aliases, evidence references, immutable decisions, historical links and migrations. Reconcile active and historical counts before and after migration. Do not mark old unresolved work complete merely to empty the queue. Finish it through a compatible path, explicitly transfer/migrate it with a receipt, or retire it with an authorized reason and historical record.

Release uses reviewed migrations, tested compatible workers, paused old admissions for the migrating cohort, a limited authorized pilot, verification of source/outcome counts and explicit operational acceptance. Do not run both schedulers for the same occurrence. Expand only after defined stop conditions remain clear.

Rollback disables new admissions, fences active jobs and restores a compatible prior UI/API or controlled maintenance state. It must preserve newly committed work and keep it inspectable or resumable. Reverting code that cannot read new records is not a sufficient rollback. Never drop additive tables to roll back a release. Full steps and stop conditions are in the acceptance/rollout document.

## 13. Decisions and artifacts needed before activation

Planning is complete enough to start dependency isolation without asking the user to answer every policy question now. Each decision blocks only its affected publication, adapter or release gate.

The priority decisions are: deployed availability during rebuild; seller/brand ownership and authorized reviewer routing; activity schedules/business hours; Top ASIN revenue/volume basis and lookback; authoritative Buy Box freshness and merchant mappings; approved ASP schema and tax/unit basis; intended MRP/ASP rule; DF task terminal condition; PO/Accounting formats and DRR definition; communication clocks and approved channels; wallet low-balance policy; report definitions, lag and recipients. The detailed register assigns an owner and blocking phase.

Obtain representative, appropriately redacted source files for approved prices, DF orders/labels/manifests, POs/acceptance/invoices, listing uploads/processing reports, wallet observations and support-case history. Use them to validate schema and failure cases before claiming a live connector works. Do not publish customer addresses, credentials or raw sensitive evidence in the repository.

Required release artifacts are the 14 published profile definitions, reviewed policy values, source capability records, identity crosswalk, migration/reconciliation evidence, real-app screenshots, automated regression results, staging provider evidence, operational runbook and rollback rehearsal. These are future deliverables; this R0 PR supplies the plan, source register and acceptance contract only.

## 14. Definition of complete

The Tasks rebuild is complete when every workbook profile has an appropriate executable workspace, valid assignment/cadence policy, required source/evidence path, correct review/outcome behavior and passing acceptance evidence; when existing records remain accessible under current permissions; and when obsolete UI and writers are retired without breaking shared workflows.

It is not complete merely because the menu looks like the reference image, the workbook imports, all activities can be ticked, CI fixtures pass, or an administrator can approve a task. The finished product must make the actual next action clear, preserve accountable evidence and represent unresolved business work honestly.

## 15. Evidence and review boundary for this document

Workbook facts were extracted from the supplied XLSX, including shared strings, merge metadata, all populated cells and formula presence. Source counts and all 14 row ranges were checked. The source file was not modified. Three parallel reviews covered operational workflows, later listing/reporting profiles and technical dependencies.

Repository facts were inspected against the content tree of merged main `f25503d2494d45921540d722ea9c3293a74a05f7`. No production row counts, pending queue counts, credentials, live deployment state or external portal behavior were inspected. No runtime tests are claimed for this documentation-only change. Future acceptance requirements are listed separately from completed analysis.

Additional implementation references: [current access profiles](../../backend/services/accessProfileService.js), [replacement foundation](../../backend/services/pems/replacementFoundation.js), [execution persistence](../../backend/services/pems/replacementExecutionPersistence.js), [review persistence](../../backend/services/pems/replacementReviewPersistence.js), [committed invalidations](../../backend/services/pems/replacementOutbox.js), [existing replacement contract](TASKS_REPLACEMENT_PHASE0.md), [prior consolidation](TASKS_MODULE_CONSOLIDATION.md), [prior Phase 5 delivery](TASKS_REPLACEMENT_PHASE5.md).
