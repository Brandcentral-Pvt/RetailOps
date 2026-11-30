# Tasks replacement: acceptance, migration and cutover gates

Phase 0 source baseline: f82ff9344cb6af6f28152a5d67008418bfe23b02. These are required future tests, not reported passing tests. No production database, credentials, signed-in browser or provider calls were used for this assessment.

## Acceptance matrix

| ID | Phase | Acceptance evidence |
| --- | --- | --- |
| F01 | 1 | Retiring a template preserves instances, submissions, reviews, evidence, comments, audit, historical links and prior published versions; cannot start new instances from retired template. |
| F02 | 1 | Additive migrations run twice on disposable SQL Server without destructive changes, preserve historical counts and foreign keys, and fail closed if prerequisites are missing. |
| F03 | 1 | Assigned user with no sellers sees no seller-owned work. Two sellers share an ASIN code and brand display name; catalog IDs and observations remain distinct. Duplicate occurrences and open incidents are prevented in concurrent transactions. |
| F04 | 1 | Revoked marketplace/assignment/role, disabled account, forged child ID, foreign evidence/export and mixed-portfolio revocation deny before disclosure or mutation; explicit authorized transfer retains history. |
| T01 | 2 | Admin creates two distinct template drafts with different view/action contracts, previews both without writes, publishes valid version, invalid action/condition/unknown adapter is blocked, old instance remains pinned after new version. |
| T02 | 2 | Unauthorized publisher denied, concurrent publish conflict, invalid time zone/interval/hierarchy, missing merchant mapping, inactive assigned seller and empty scope produce actionable validation. No active schedules created in preview. |
| E01 | 3 | Real employee queue shows only assigned permitted work; detail displays pinned renderer; history remains readable, mobile/desktop actions reachable; loading/error/empty are distinct. |
| E02 | 3 | Typed output save never marks complete; required evidence/conditions enforced at completion; concurrent revision conflicts preserve drafts; hidden activities are skipped not falsely completed, reopened if dependency changes; phase and submission progress reconciles. |
| B01 | 4 | Provider test fixture with explicit winner + intended merchant, competitor winner, missing winner, unknown merchant, no offer, ambiguous seller alias, zero price, wrong market, stale result and provider error produces correct distinct states. |
| B02 | 4 | General scraper success updates LastScrapedAt but no fresh ownership observation: verification remains unavailable. Competitor availability does not become own stock. Same-currency and context checks protect price comparisons. |
| B03 | 4 | Two sellers share ASIN; opening and verification observations remain independent; all eligible portfolio counts reconcile past one page; case details and evidence remain scope-safe. |
| B04 | 4 | Valid per-item actions/notes and evidence persist with actual actor; invalid/foreign IDs rejected; repeated submit creates one receipt, submission immutable and no fabricated recovery. |
| R01 | 5 | Executor cannot access review queue or approve own work, even with admin role; authorized manager sees only permitted assigned submissions/cases; unauthorized deep link/download rejected. |
| R02 | 5 | Concurrent decisions on same revision allow one commit; rejection requires feedback, resubmission creates new revision; outdated reviewer decision fails without changing state. |
| R03 | 5 | Committed approval/rework reaches employee without reload via scoped invalidation; missed event and reconnect refetch same durable revision; no stale private cache after revocation. |
| V01 | 6 | Submission and scheduled job atomic; two workers claim once; restart recovers pending work; expired/cancelled owner cannot commit late; DB failure rolls back observation/decision/event/receipt. |
| V02 | 6 | A fresh valid post-action/submit winner recovers exact item; wrong merchant or stale pre-submit timestamp does not. Consecutive observation rule, deadline boundaries and UTC schedule tested. |
| V03 | 6 | Provider quota/throttle/timeout/credentials absent defer or retry within budget, and deadline escalates inability to verify. Partial recovery 28/40 does not falsely complete remaining 12. |
| V04 | 6 | Escalations deduplicate by incident/level; current supervisor is authorized, self/disabled/ambiguous route falls back to authorized queue, no duplicate notification. Repeated occurrence links open incident. |
| V05 | 6 | Permission revoked, seller paused, catalog archived, ownership moved or submission superseded during provider call: commit denied, no stale decision or success. |
| P01 | 7 | Run existing PEMS, OOS, dashboard, Sellers, Ads and GMS regressions where affected. Verify 390, 768, 1024, 1366 and 1920px real app shell; inspect screenshots, focus, sticky columns, tables, scroll and dialogs. |
| P02 | 7 | Disposable and staging load tests with 100k and 250k catalog records, duplicate IDs across sellers, concurrent scheduling/verification/reviews, browser memory, query plans and logical reads; define release SLO from measured staging baseline and approved infrastructure capacity. |
| P03 | 7 | Staging real-provider smoke with approved sample sellers, exact merchant/context and time, quota/retry validation; reconcile database/exports, rollback rehearsal and signed operational acceptance. |
| P04 | 7 | Import graph and route audit shows no reachable superseded task UI or parallel writable lifecycle for migrated templates; historical read compatibility and redirects pass; no orphan evidence or data loss. |

## Release sequence and stop conditions

Phase 1 begins by re-auditing current main and open task PRs; do not merge obsolete branches. Check live schema/flags only with authorized read-only staging access. Inventory tables, counts by lifecycle, template/version references, null/invalid snapshots, task membership, evidence and review counts, scheduler owners and open incidents. Capture aggregate counts only in approved private storage. Keep production credentials and uploads out of the repository. Fix unsafe template deletion first and preserve existing active templates; require explicit scope before any destructive action. The 19 tracked potential OOS uploads must be triaged in a separate authorized security response; no content copied in this audit.

Introduce additive schema and API compatibility, default replacement/BBX schedule disabled. Use feature gates per template and rollout cohort on server, not localStorage as authority. Phase 1 must specify real flag names and migration IDs against current repository. Preserve old records by reference, not copy into an independently writable system. Historical unmappable definitions remain read-only compatibility views with clear unavailable state; never replace their original snapshot with today's template. Existing active legacy tasks finish through their authorized compatible path or are explicitly migrated with reviewed mapping, reconciliation and idempotent receipt. Do not run old/new scheduler for same template concurrently. Keep old links, notifications and task IDs functional during cutover.

At each phase: single PR, targeted native tests, disposable SQL and browser tests as appropriate, existing workflow CI, documented source changes and limitations. Validate permission access on both UI and API; CI success does not certify production. Use real app shell screenshots, not only an isolated component. No production database mutation by tests. For Phase 0 the only gate is reviewed design/source evidence and commit/diff verification, not runtime checks.

Before staged release, verify migrations and compatible worker versions, pause old schedulers for migrating templates, back up and reconcile approved staging data, publish eligible templates only, enable limited cohort, compare business outcome counts with observations and review receipts. Observe job backlog, duplicate rate, invalid observations, unknown routing, provider quotas, latency and errors. Stop rollout for cross-seller disclosure, incorrect recovery, missed/duplicate occurrences, failed migration, lost history, unauthorized decisions or uncontrolled escalation. Rollback disables new admissions/schedules, fences/drains workers and restores prior compatible frontend/API without dropping additive tables or losing newly recorded data; preserve incident/outbox history and reconcile unfinished jobs before restart. Do not claim legacy retirement until historical access and all active templates have parity.

## Phase 0 review items

The user specified template-specific task execution and system-first verification followed by supervisor escalation. Design defaults requiring owner review before live enablement: seller-portfolio grouping with optional explicit brand narrowing; exact authorized merchant-ID policy; Amazon India first; one task per employee/occurrence; no mass backfill; distinct employee approval and marketplace outcome; no automated marketplace writes; configurable cadence, freshness, verification and escalation intervals. Exact operational policy values, brand mappings, reviewer hierarchy and real provider capabilities remain unverified.

Phase 0 is documentation-only. It makes no changes to PEMS runtime, schema, flags, assignments, provider settings, OOS records or production data.
