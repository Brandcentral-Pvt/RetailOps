# Tasks rebuild R4: Management Request execution

## Scope and rollout boundary

R4 introduces the first explicitly supported canonical task renderer: `MANAGEMENT_REQUEST_V1` for source profile `MANAGEMENT_REQUEST` (DLY-009, P1). Unlike a daily recurring check, this is an **explicitly assigned, one-time management request**. The reviewed workbook's eight SOP lines describe possible categories; they do not imply eight mandatory steps, an hourly SLA, an owner identity, a default due date or automatic approval.

The production feature gate `TASKS_R4_MANAGEMENT_ENABLED` defaults to `false`. No automated publication, schedule, assignment, request creation, review or external integrations occur when the new migration is applied. The existing R2 core remains hard disabled in production, and other 13 profiles retain their R2 publication and admission blocks. The new R4 APIs have separate current-role and seller-scope checks.

Deployment uses the existing server restart migration runner, without a separate command. Additive migration `123_tasks_r4_management.js` must complete before `TASKS_R4_MANAGEMENT_ENABLED=true` is considered. On startup migration failure the API fails closed. If the R4 migration is absent, the flag on fails with a schema-not-ready response, not a partial task.

## Explicit manager actions

A currently authorized global `tasks_manage` actor publishes an individually reviewed canonical DLY-009 version only when its policy has explicitly selected the assignees, reviewer, calendar/time zone, required evidence, deliverable completion predicate, data source coverage and escalation. It must use manual cadence, explicitly selected deliverables and independent human review. No other profile can publish.

An authorized manager creates a request under a published version by choosing a named assignee who has `tasks_execute`, a different reviewer who has `tasks_approve`, a current active seller portfolio covered by all three identities, a future due instant, one source category, a concrete objective, written acceptance criteria, deliverable type and evidence count. The server validates the selections against current SQL roles, sellers and pinned version, then creates one `PemsTaskInstances` row and occurrence identity in a serializable transaction. The reused command receipt is the duplicate prevention boundary. The task gets assigned only after all associated records are durable.

The management request categories are `GENERAL`, `RC_NEW_BRAND`, `RC_INVENTORY`, `VENDOR_COST_CHECK`, `DEAL_SUBMISSION`, `PICKUP_ADDRESS`, `LMS_TRAINING`, `STATUS_SHARING` and `OTHER`. They are review labels, not independent automation adapters or completion predicates.

## Employee and independent reviewer actions

The employee sees only assigned, currently authorized seller-scoped work through the shared Tasks shell, with pinned request metadata. They accept and start work, save the typed deliverable, optionally record a blocker and attach signed MIME-validated PNG/JPEG/PDF evidence (512 KiB per file), then submit the exact outcome to the pinned reviewer. Submit requires the explicit requested type and all required new evidence. A recorded unresolved blocker prevents submission.

Submitting seals a snapshot of the deliverable and evidence IDs. The assigned reviewer, who must be independent of the executor and still have current `tasks_approve` and seller scope, approves or returns the sealed submission for rework. Rework requires written feedback. A subsequent submission must produce new evidence when the request calls for it. Approval accepts the submitted work, not an independent upstream marketplace signal. R4 always labels business outcome as `NOT_VERIFIED` until later profile-specific system verification is implemented.

Every mutating command requires an idempotency key and a compare-and-set revision, with current database access rechecked and an append-only event. Old versions, evidence and decisions are not deleted or silently rewritten.

## API and application routes

The existing five top-level Tasks destinations remain. Authorized links to `/tasks/management` appear inside My Day, Operations and Reviews only when R4 is available.

- `GET /api/pems/r4/status`
- `POST /api/pems/r4/templates/:templateId/versions/:versionId/publish`
- `POST /api/pems/r4/assignments`
- `GET /api/pems/r4/tasks?mode=employee|review|management`
- `GET /api/pems/r4/tasks/:taskId`
- `POST /api/pems/r4/tasks/:taskId/commands`
- `POST /api/pems/r4/tasks/:taskId/evidence`
- `POST /api/pems/r4/tasks/:taskId/reviews`
- `GET /api/pems/r4/tasks/:taskId/evidence/:evidenceId`

Exact current identity and permission checks occur on every operation. Evidence is returned as a private download after task-level authorization.

## Rollout validation and incomplete capabilities

Before enabling production R4, complete the disposable SQL Server suite, current-role revocation, cross-seller denial, concurrent request replay, current reviewer-only decision, R1 DRAINING/RETIRED rules, schema-repair failure, full browser and responsive screenshots, and retained R1-R3 regressions. Do not turn on the flag merely because migration123 exists.

This R4 PR presently focuses on manual DLY-009 execution and human review. A general recurrence/calendar engine for all profiles, automatic downstream handoff acceptance, and external provider adapters are **not** established by an imported workbook row. They require explicit policy and further implementation and are not claimed as available here. Earlier task history and the existing OOS module remain accessible.

After merge and deployment: verify `Startup migrations complete`, `Backend running on port 3001`, `/api/health/readiness` HTTP 200 and R4 status. With the flag off, verify that no new canonical instances are admitted. Enable the flag only after SQL and browser evidence is green and operators have supplied a complete approved management template. To pause R4 admission and commands, set `TASKS_R4_MANAGEMENT_ENABLED=false` and restart; existing sealed records remain in SQL.
