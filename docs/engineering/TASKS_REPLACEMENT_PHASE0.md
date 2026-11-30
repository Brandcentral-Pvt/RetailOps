# Tasks replacement: Phase 0 architecture and delivery contract

Date: 2026-11-30
Status: source baseline and proposed implementation contract; no runtime certification.
Audited main: f82ff9344cb6af6f28152a5d67008418bfe23b02

This contract replaces the earlier Tasks 2.0 delivery roadmap for new development. Historical documents remain evidence of earlier work, not instructions to merge obsolete branches. The product is a template-driven operational system, not a generic checklist or a second task application. The first complete vertical workflow is Buy Box Monitoring and Recovery (proposed key BBX-001). Preserve existing historical task IDs, evidence, reviews, comments, audit records and legacy links. No destructive cleanup, new active schedules, production feature activation, OOS reseeding or provider calls are in Phase 0.

## Product decisions

1. Authorized admins and operations managers create, validate, preview, publish, schedule, assign, retire and version task templates. A template defines activities, relevant data sources, task-specific layout, typed actions, evidence, completion, review, verification and escalation policy. Different templates must produce genuinely different workspaces, not just different titles.
2. Employees get a dedicated assigned-work queue and My Day. Each instance displays its pinned template's workflow and the actual eligible portfolio. Employee execution and marketplace outcome are different dimensions. Submission is not resolution.
3. The independent Review Center is restricted to explicit reviewer capability plus current scope and reviewer assignment or authorized operational oversight. Employee-facing results update automatically after committed decisions. A reviewer cannot approve their own task.
4. System verification comes first for BBX-001. A fresh, valid observation of the intended merchant winning the Featured Offer resolves the affected item automatically. Unresolved items at the policy deadline escalate to their authorized manager or supervisor. Human acceptance or waiver is not evidence of Buy Box recovery.
5. Keep one PEMS lifecycle and one task persistence authority. Replace reachable frontend and unsafe backend execution paths incrementally, retaining compatible read access to historical records. Extend existing PEMS entities and share durable infrastructure patterns; do not run a second independently writable task engine.

## Logical boundaries

| Boundary | Responsibility |
| --- | --- |
| Template Studio | Draft/edit/preview, trusted view selection and layout settings, typed activities, allowed action adapters, assignment, policy and version publication |
| Assignment and recurrence | Explicit user/role selection, portfolio snapshot, durable occurrence deduplication, due dates, ownership transfer |
| Execution workspace | Pinned view and typed activity outputs, issue actions, evidence, optimistic revision, submission |
| Outcome and verification | Durable observations, per-item incident lifecycle, provider admission, verification jobs and evidence-based decisions |
| Review Center | Assigned/scoped review queue, immutable submissions, per-item decisions, return for rework, supervisor exceptions |
| Operations Center | Workload, SLA, unresolved business issues, assignments and escalations with current authorization |
| Notification/outbox | Committed events, authorized invalidation, persisted notification and replay; no business success from a socket message |

Server owns transition, permission, scope, calculation, identity and action decisions. Templates are data-only and versioned: no administrator-provided JavaScript, SQL, HTML execution, external code, secrets, arbitrary URL or executable expressions. A first-party view/action/data adapter registry is deployed code. Template Studio selects a supported view key, configures permitted sections, fields and actions and previews the exact renderer. A new unsupported specialized workflow requires a reviewed adapter implementation. Example view keys proposed: BUY_BOX_V1, OOS_V1, LISTING_SUPPRESSION_V1, plus a constrained guided renderer. Only BBX-001 is in the initial vertical slice.

## Assignment and scope

Current source maps users to Sellers via UserSellers, and treats seller portfolios as brands for routines. Product Brand is a separate catalog attribute and must not be used as ownership by itself. The product requirement is multiple brands per user and multiple ASINs per brand. First release uses assigned active seller portfolios, with optional validated catalog brand narrowing where a seller has several brands. If the business needs independent brand-level assignments not represented by seller ownership, approve an explicit seller-plus-brand mapping before enabling that use case. Never infer access by matching display names.

Default proposed grouping: one work instance per published template identity, scheduled occurrence and employee, with one pinned portfolio row per eligible seller/marketplace and child catalog work items keyed by immutable internal catalog ID plus seller/marketplace. Multiple brands remain visible as grouped sections; not dozens of independent daily tasks. Eligibility: active assignment, active seller, supported marketplace, eligible catalog lifecycle, explicit template scope. No missing assignment falls back to all sellers. Existing seller/marketplace grants and documented legacy no-explicit-marketplace compatibility must be reconciled with accessProfileService and sellerSecurity.

Persist portfolio membership as creation-time evidence; authorization is always current. For a mixed-seller task with partial access revocation, deny the complete aggregate and content to that former executor rather than leak counts or silently rewrite scope. An authorized operations manager can transfer remaining work via an audited, atomic reassignment, with historical actor attribution retained. For review, an actor must have access to every seller in the submission; partial reviewers receive separate explicitly scoped escalation cases, never the whole mixed-seller payload. A supervisor relationship alone does not grant seller or review permission. Resolve hierarchy from current UserSupervisors and effective access, choose an explicitly configured eligible reviewer or deterministic authorized supervisor, with a named authorized operations fallback queue. Missing/ambiguous routing remains visible as unroutable; never send sensitive details to a guessed user. Revalidate access in reads, writes, downloads, exports, jobs and at commit; use an explicit service actor for approved schedules, not a missing user bypass.

Proposed occurrence identity: unique (template identity, UTC scheduled occurrence, assignee), independent of template version so a publish cannot create a duplicate. Pin version in same transaction as occurrence and portfolio. Advance schedule only after durable occurrence outcome; no silent lost schedule. Default missed-run policy is no mass backfill; persist a missed/deferred outcome and require explicit authorized replay. Template defines IANA time zone (initial default Asia/Kolkata), recurrence and local due time; store UTC instants, handle DST deterministically and show local times. Work remains open across days if unresolved; new occurrences reference existing open incidents for same seller/catalog/signal and do not duplicate corrective work or escalations.

## Proposed persistence model (design, not migration)

Use the existing SQL Server migration runner. Table/column names below are logical candidates; Phase 1 must check actual constraints and choose additive, idempotent migration numbers after current main. Existing primary identities remain stable. No cascade deletion of history.

| Entity | Key / invariant |
| --- | --- |
| PemsTaskTemplates | Stable template identity/code; DRAFT/PUBLISHED/RETIRED lifecycle via version metadata; retire prevents new admissions |
| Published template version | Existing PemsTemplateViewDefinitions extension or equivalent single version table; unique template + version; immutable complete definition and hash after publish; execution/review policy and trusted registry versions pinned |
| PemsTaskInstances | Canonical task record; immutable published version/occurrence reference, assignee and revision; separate execution and business outcome projections; no mutable latest-template lookup for new instances |
| PemsSubTasks, PemsActivities | Stable workflow keys and validated typed outputs; explicit visibility state, revision and dependency evaluation |
| PemsTaskBrands | Reuse seller membership with marketplace and ownership snapshot; no display-name identity |
| Task catalog work item | Extend PemsTaskAsins or use a canonical replacement with migration mapping; unique task + immutable catalog identity + signal; seller/marketplace included in all lookups; no ASIN-code-only joins |
| Business incident | Stable owner/catalog/signal identity; at most one open incident per identity; separate occurrences reference it; immutable opening observation, resolution observation and reason history |
| Observation | Append-only seller/catalog/marketplace-specific offer observation, provider/run/item identity, observed and recorded UTC times, capability/coverage, merchant identity, normalized state, relevant price/currency, availability provenance, policy version; idempotent source receipt |
| Corrective action / submission revision | Append-only item-specific action, actor, reason, evidence reference; immutable submitted snapshot of work items, observations, outputs and policy with revision; retries return existing receipt |
| Verification job/attempt | Unique submission/item/policy checkpoint, due time, bounded retry/backoff/deadline, persisted lease token/expiry, attempts and sanitized outcome; recovery and cancellation fenced |
| Review decision | Extend PemsTaskReviews with submission revision and optional item scope; unique idempotency key, expected revision, actor/decision/reason; no self approval; atomic task projection |
| Escalation case | Linked incident/submission, level, recipient, due time, status and history; unique open escalation per incident/level; separately scoped review |
| Task audit/outbox | Append-only transactionally committed event and delivery status; per-task sequence/revision; no raw credentials or sensitive provider payloads in audit/socket events |

FKs or equivalent integrity guards prevent cross-task/cross-seller evidence, action, observation and review associations. Use parameterized SQL, bounded paging, indexes on scope/status/due/owner and unique indexes on occurrence, open incident, job and idempotency keys. Never count an attempted write as committed. Keep retained evidence metadata separate from blob storage authorization. No arbitrary file paths; validated file types, size and content, private access, short-lived authenticated downloads, retention policy and no tracked user uploads.

## State and review contract

Execution state (mapped to existing canonical PEMS lifecycle, no duplicate writable lifecycle):
DRAFT -> ASSIGNED -> ACCEPTED/IN_PROGRESS -> SUBMITTED -> UNDER_REVIEW -> APPROVED or REWORK/REJECTED -> RESUBMITTED. Cancellation and authorized reassignment use guarded transitions; completed submissions are immutable. The new UI can combine display labels but must preserve the durable state and audit.

Business outcome per item: UNKNOWN/NOT_OBSERVED, HEALTHY_AT_CHECK, OPEN, AWAITING_VERIFICATION, VERIFIED_RECOVERED, STILL_LOST, VERIFICATION_UNAVAILABLE, ESCALATED, WAIVED/EXCLUDED (reasoned, not recovered). A lost incident may reopen or create a linked new incident after verified recurrence. Employee action progress, monitoring coverage and resolution rate are separate counters. No lost item or unknown coverage is silently counted healthy. A successful no-issue task requires full fresh eligible coverage; an empty eligible portfolio displays no eligible work, not a recovery claim. A task is automatically completed only when all required work and fresh verification criteria are met and every applicable issue is verified resolved or an explicit policy-approved non-recovery disposition is recorded. Waivers/overrides show completed with exceptions, never all recovered. Partial recovery remains pending/escalated even if employee work was accepted. Human approval updates the employee immediately but cannot manufacture a provider observation. Generic activity completion is not outcome verification.

A submission seals an immutable revision and enqueues due verification in the same transaction. For templates without automatic business verification, route straight to authorized review according to the pinned policy. BBX-001 first uses system verification, then review/escalation for exceptions. Rework creates a new submission revision and invalidates older pending jobs and stale review decisions. Resolve conflicts with expected revisions and idempotency receipts. Revoke stale review access and verify state again transactionally. Committed events update employee and reviewer views through scoped invalidation plus canonical refetch, polling fallback and reconnect reconciliation. Never emit other sellers' data to shared sockets.

## Proposed endpoint contract

Prefer existing /api/pems routes where contracts are compatible; version new payloads or use a namespaced adapter during staged cutover. These are design names, not implemented endpoints.

- Template list/detail, draft create/update with revision, validate (read-only), preview (no side effects), publish, retire and version list.
- Employee worklist/summary and instance detail, scoped portfolio and paginated items; activity output save and completion are distinct; actions, evidence, submission and rework.
- Review queue/summary, submission detail, authorized item evidence and decision with expected revision and idempotency key.
- Verification status/attempt history, scoped authorized retry/cancel; system-only worker admission and commit; escalation queue, assignment and acknowledgment.
- Manager aggregates and export use the same scoped predicates as detail; access revocation invalidates all cached projections; no unscoped fallback.

Responses carry stable IDs, revisions, server-computed counts, explicit availability/errors and pagination. Never return raw provider credentials, lease tokens, SQL errors or another user's private evidence. Use private/no-store for sensitive reads until a tested scope-aware cache is proven.

## Phased delivery (one implementation PR per phase)

| Phase | Scope | Exit gate |
| --- | --- | --- |
| 0 | Architecture, source audit, BBX vertical specification, migration/cutover and acceptance matrix | Reviewed contract; no production writes |
| 1 | Foundation: data protection, current authorization, immutable template versions, scoped canonical instance/portfolio/item identities, transaction/idempotency, history compatibility | Additive SQL and native/SQL security tests; archive not delete; existing workflow regressions |
| 2 | Task Template Studio and canonical definition validation, publication, assignment and schedule configuration; trusted distinct views/actions | Publish/preview distinct templates, rollback on invalid definitions, no unsupported executable templates |
| 3 | Employee My Day, worklist, canonical execution shell and conditional activity engine | Real app shell responsive, guarded typed save/complete/submit, dependency skip/reopen, correct progress |
| 4 | BBX-001 dedicated task UI and fresh observation adapter, issue investigation/actions and submission | Seller-qualified data, evidence classification, per-item history; no automatic approval yet |
| 5 | Independent Review Center, scoped exception cases, decision, rework, notification and employee synchronization | No self approval, forged ID, cross-portfolio or duplicate decision; browser end-to-end review |
| 6 | Durable system verification, recovery, retry/cancel, recurrence and manager escalation | SQL lease fencing, restart, quota/deferred behavior, stale data and partial recovery tests |
| 7 | Staging E2E, operations workspace readiness, load/security/visual regression, phased rollout and legacy cutover | Production approval after real-provider smoke and data reconciliation; preserve history and rollback |

Use separate PRs and review gates. Do not activate BBX scheduling before Phase 6 and staging approval. Existing OOS behavior is a protected compatibility path, not the first new template; DLY-004 and OOS-RECON-001 must not be changed or activated by this project without explicit authorization. After BBX end-to-end acceptance, implement other templates as separate approved increments with dedicated views and verifiers. No automatic marketplace price/inventory/listing writes are approved by this design.

See [source baseline](TASKS_REPLACEMENT_PHASE0_AUDIT.md), [Buy Box vertical specification](TASKS_REPLACEMENT_BBX001.md), and [acceptance and cutover](TASKS_REPLACEMENT_ACCEPTANCE.md).
