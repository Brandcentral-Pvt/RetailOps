# RS22: Automation failure management

All remaining RS22 implementation and acceptance cases are consolidated in PR #487. RS22.1 originated in merged PR #486; this release extends it.

## Manager workflow

- Rulesets > Automation overview: execution failures, missed deadlines, pending retries, partial seller coverage, original occurrence history, retry action, escalation delivery and immutable manager review.
- Automation overview > Product seller issues: searchable, server-paged seller omissions actually recorded in successful product-rule runs of the currently published version. Run-wide failures without seller evidence stay in occurrence history. No guessed seller attribution.
- Rulesets > Recurring workflows > Seller failure queue: server-paged native seller receipts for all fourteen registered workflow profiles. Filter by workflow, status, seller, rule name or diagnostic. Deferred outcomes are separate from failed work. Inspect the original occurrence and filtered seller history.

Counts represent recorded receipts, not unique sellers, current open incidents or completed work. Current source, seller and task permissions apply. Product issue reads also require the whole historical run seller scope to remain authorized. Native manager actions recheck exact run, seller, attempts, revision, current access and receipt identity.

## Recovery and resolution

- RETRY_NOW advances eligibility for an existing pending retry. It never resets attempt counters, extends the approved window, or starts a duplicate occurrence.
- RECOVER uses the original native workflow, current eligible seller owner and supervisor, canonical assignment adapter, original deadline and exact seller scope. It is permitted only within the current approved admission window and before a newer occurrence exists, with no open conflicting work. One successful recovery can be recorded per blocked seller receipt.
- LINK_TASK associates an authorized canonical task for the same seller and workflow, from the original or a later occurrence. It does not mark it completed or verified.
- REVIEWED records manager identity, timestamp and reason. It does not change the underlying failed execution or task status. Original seller and occurrence receipts are never reopened.
- Product terminal failures are reviewed and recovered by correcting the underlying issue and explicitly running or scheduling the current approved rule. Existing task incident idempotency continues to apply.

## Private escalation

Migration 161 captures newly blocked native seller receipts transactionally. The existing R18 worker checks the current approval, runtime, calendar, source permissions and unique eligible seller owner/supervisor route, then delivers a generic private notification. One delivery per supervisor/occurrence; additional seller receipts coalesce. Missing or ambiguous routing becomes manager review.

Migration 162 captures newly settled product automatic failures, missed deadlines and completed runs with recorded seller coverage exceptions. The existing product dispatch worker notifies the still-authorized original approving manager. A run-wide failure does not imply any particular seller or supervisor. If approval/access changed, it records manager review instead. No historical backfill or external notification channels.

Notification delivery and its immutable receipt commit together in a separate delivery transaction. Inbox dismissal does not permit another delivery. Migration 162 also records immutable seller recovery actions and product retry/review audit entries.

## Release and acceptance

Required: normal migration application for `161_tasks_r18_failure_escalations.js` and `162_automation_failure_resolution.js`, matching backend/frontend deployment, existing R18 and Rulesets automation flags, current runtime/permissions. No additional process, bootstrap or feature flag.

The new SQL integration cases exercise queue scope, revoked actors, retry identity, recovery/link/review, duplicate protection, private escalation and inbox dismissal. Browser acceptance covers both history paths, filtering, and manager review controls. R17 endpoint matrix includes the new native endpoints. The focused unit suite is included in the Rulesets regression glob.

Before merge, require current-head Rulesets V2 lifecycle and workspace, Tasks R17, R19, R20, R21 and main CI; resolve confirmed failures without disabling tests or broadening permissions. Then apply migrations in staging, verify both ledger readiness checks, use reviewed test sellers to confirm retry, native recovery and private notifications, confirm no duplicate tasks after replay, and inspect the actual production deployment after approval. Do not claim live provider recovery or production certification from mocked tests. No migration or production action has been run from this development session.

Safety boundary: terminal receipt identities and original approvals remain immutable. A late native failure is reviewed or linked to an authorized canonical assignment; it is never silently rescheduled. Product coverage exceptions are attributed only where evidence exists.
