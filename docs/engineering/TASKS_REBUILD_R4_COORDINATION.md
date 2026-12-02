# Tasks R4.1: Accountable Handoffs and Business Calendars

## Release purpose and baseline

Base: merged Tasks R4 PR #366, with the existing production-safe Studio, DLY-009 Management Request vertical and Task runtime controls. No historical task or review table is removed and no previously disabled workbook profile is activated. The code for this increment is in one PR.

This is R4 shared coordination, not the R5 Buy Box vertical. The R4 system still executes only an explicitly published and manually assigned DLY-009 profile. New calendar forecasts do **not** create future task instances, run background jobs, send marketplace requests or silently backfill missed days. Recurring admission is reserved for a subsequently implemented renderer-specific scheduler.

## Handoffs

R4.1 reuses the R2 `PemsTaskHandoffs` and `PemsTaskHandoffEvents` tables, their approved transition graph and command receipts, and the single `PemsTaskInstances` parent revision.

A handoff has a requested action, an internal person or recorded external contact, explicit accountable internal owner, reason, next action and exact UTC due time. Handoff recipients are selected from currently eligible internal accounts that can execute work and cover the pinned full seller portfolio. An external record does not grant RetailOps account access.

The assigned employee requests a handoff in the management task frame. The identified recipient or owner accepts, returns or completes a handoff; an authorized requester or manager can cancel when permitted by R2. Each action rechecks role activity, current grants and complete seller/marketplace scope, writes a revisioned receipt and immutable event, bumps the existing parent task revision and emits an outbox invalidation.

Employee submission now requires that every handoff has become `COMPLETED` or `CANCELLED` with its audit history preserved. An unresolved `REQUESTED`, `ACCEPTED` or `RETURNED` state cannot be misrepresented as a finished dependency. Managers and independent reviewers can inspect handoff states through the existing task frame, but only accountable actors can perform transitions. Recipients receive a scoped inbox that does not expose the parent request brief or its private evidence.

New endpoints (all authenticated and current-scope checked):

- `GET /api/pems/r4/handoffs/inbox`
- `GET /api/pems/r4/tasks/:taskId/handoffs`
- `POST /api/pems/r4/tasks/:taskId/handoffs`
- `POST /api/pems/r4/handoffs/:handoffId/transitions`
- `GET /api/pems/r4/tasks/:taskId/eligible-people`

The UI is inside existing My Day and Management Requests, with the recipient inbox as a subordinate view. Existing five top-level Tasks destinations remain unchanged.

## Business calendars

Migration `124_tasks_business_calendars.js` creates two additive tables with versioned definitions, immutable versions, R1 SQL runtime guards and revision constraints. It runs through the **normal backend restart migration gate**. No standalone SQL command or separate migration job is necessary.

An authorized global Tasks manager may create and revise a named calendar by explicitly specifying:

- IANA time zone and exact working weekdays
- Start and end local business times
- Closed dates, holidays and exceptions as actual YYYY-MM-DD dates

Every accepted change creates an immutable version and a committed audit/command receipt. Time zone cannot be changed in place, because it changes the meaning of an already referenced calendar. Stale expected revisions are rejected. The current database role and the R1 OPEN/DRAINING/RETIRED mode are checked for every mutation, including idempotent retries.

The separate gate `TASKS_R4_CALENDAR_ENABLED` is **false by default** and also requires `TASKS_R4_MANAGEMENT_ENABLED=true`. A manager may opt in after migration checks.

Calendar forecasts support `DAILY`, `WEEKLY`, `TWICE_WEEKLY`, and `MONTHLY` policies with explicit local time, selected ISO weekdays, due date, time zone, calendar ID and missed-run handling. Calendar-aware results distinguish `UPCOMING`, `DEFERRED` and `MISSED` with reasons. No skipped holiday is silently moved to another date. Invalid short-month dates and nonexistent or ambiguous daylight-saving times require a revised approved policy. `MANUAL` and `EVENT` yield no synthetic occurrences.

The identity `schedule:YYYY-MM-DD` is independent of template version. The forecast includes the pinned calendar revision and UTC instant to support later immutable occurrence recording. It does not create records in `PemsTaskOccurrenceIdentities` or business tasks; that admission requires the correct verified profile's adapter.

New endpoints (global `tasks_manage` with current DB authorization):

- `GET /api/pems/r4/calendars/status`
- `GET /api/pems/r4/calendars`
- `POST /api/pems/r4/calendars`
- `GET /api/pems/r4/calendars/:calendarId`
- `PUT /api/pems/r4/calendars/:calendarId`
- `GET /api/pems/r4/calendars/:calendarId/versions`
- `POST /api/pems/r4/calendars/preview`

The calendar authoring and preview UI is a manager-only subordinate view inside `/tasks/management`. The preview is labeled as forecast-only, never as confirmed task availability.

## Verification and release

The existing R4 SQL Server suite is extended to migrate 124 twice and check calendar receipt replay, immutable version history, stale revision denial, manager-only access, current authorization loss, real internal handoff lifecycle, employee inbox, recipient revocation and task submission blocked while a dependency is unresolved.

An independent Node test suite verifies Asia/Kolkata UTC conversion, New York DST gaps/folds, calendar closures, rejected month-day assumptions and explicit missed-run policies. Application-shell Playwright verifies manager calendar forecast, employee handoff, recipient inbox and responsive layouts, plus the existing R4 regression suite.

A green fixture proves its stated scope only; it is not proof that external accounts, operational holidays or scheduling policies have been configured in production. The feature gate must remain off until the deployment owner validates migration receipts and readiness.

After merge and normal server restart, check `Startup migrations complete`, API readiness, the enabled SQL guards and the new calendar status. Existing DLY-009 work continues under the R4 management gate independently of the calendar feature. When paused, set `TASKS_R4_CALENDAR_ENABLED=false`; no business records are deleted.

## Outstanding phases

Automatic recurring task admission is still gated on exact profile-specific renderer, scheduling and evidence policy and a durable writer/job. No inferred daily SLA or auto-recovery provider is introduced here. R5 is Buy Box recovery with exact fresh merchant evidence; it should not be marked verified using manual attestations alone.
