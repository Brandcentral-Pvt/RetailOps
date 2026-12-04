# R18: Amazon specialist recurring assignments

R16 and R17 were merged into stacked branches, not the main ref. R18 includes those verified histories plus main as merge parents and targets main directly. No existing code is discarded.

## Operational design

All 14 profiles route into the existing ten specialist assignment engines, not a generic task writer. Recurrence is a separately approved overlay on a published explicit MANUAL execution contract. This preserves the original specialist template validation and immutable business rules. The manager selects the same published calendar ID and current revision, explicitly approved assignee/reviewer/seller scope, cadence, local time, missed-run policy, and grace. The published working-minute deadline is calculated against the pinned business calendar (including closure dates). Management and reports have their own required structured fields.

Plans have a bounded, explicit 1–90 local-day horizon; a manager must approve the next non-overlapping horizon. No guessed SLA, infinite schedule or automatic holiday replay. Past/missed/deferred occurrences are never silently backfilled. There is one durable slot per template/assignee/local day across versions and plans. Enrollment requires the exact reviewed preview hash. Stops preserve linked and terminal history and defer pending slots.

Migration 139 is additive. R18 creates no tasks until the deployment owner deliberately enables TASKS_R18_RECURRENCE_ENABLED=true and a currently authorized global manager enrolls a published workflow. PM2 primary then dispatches eligible slots after the existing startup migration gate. SQL serializable locking, the unique business identity, a reserved deterministic receipt and same-transaction specialist admission prevent duplicate tasks and half-committed links. The dispatcher rechecks runtime epoch, published definition, calendar revision, profile flag, permissions, entire seller portfolio and specialist policy; it never uses an unrestricted system actor as a substitute for manager permission. Failed admissions roll back, then record a bounded retry or blocked diagnostic. Stale/closed/expired slots are visible, not fake completions. R1 draining/retired state and migration/guard failure fail closed.

## New management APIs

GET /api/tasks-workspace/r18/schedules/status
GET /api/tasks-workspace/r18/schedules/plans
POST /api/tasks-workspace/r18/schedules/plans/preview
POST /api/tasks-workspace/r18/schedules/plans
GET /api/tasks-workspace/r18/schedules/plans/:planId
POST /api/tasks-workspace/r18/schedules/plans/:planId/stop

All require current tasks_view plus global tasks_manage. R17 inventory now covers 174 endpoint boundaries. Existing specialized source and independent review checks remain mandatory. CI adds pure tests and a disposable SQL Server R4 end-to-end schedule test, alongside existing specialist SQL tests. This does not certify scheduled admissions for every profile on production data.

## Release blockers

Live trusted Buy Box/stock providers remain unavailable until authorized source and intended-account observation provenance are validated. Existing R5/R6 workers do not claim recovery without approved provider proof. Actual Vendor Central/DF/PO/listing account acceptance, live report reconciliation, R6 shared legacy OOS incident reconciliation, and production rollback remain unverified. No automated price/listing/marketplace changes, messages or payment actions are introduced. Failed slot diagnostics require accountable manager follow-up; no automatic external escalation is claimed. Leave feature switch off until full latest-head CI and production acceptance.

## Manager workspace

In clean Tasks mode, Schedules appears only for users with task view and management grants. A manager selects a published workflow, current pinned calendar, employee, reviewer, explicit sellers, schedule and profile-specific fields. Preview is read-only. Approval requires the exact server preview, and uncertain approval/stop outcomes retain the original request command for retry. The schedule history displays pending, linked, missed, deferred and blocked states. Source/provider certification is separate.
