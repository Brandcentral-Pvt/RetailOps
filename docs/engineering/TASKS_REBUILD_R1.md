# Tasks rebuild R1: dependency boundaries and runtime controls

Date: 2 December 2026.

Plan: [R0 master plan](TASKS_REBUILD_MASTER_PLAN.md), [acceptance and rollout](TASKS_REBUILD_ACCEPTANCE_AND_ROLLOUT.md).

Implementation baseline: `main` at `68e6e3afcb699762017475a39db1b40946c05030`, the merge of PR #358.

## Scope and availability

R1 separates shared catalog and task-access dependencies, adds a durable module-wide admission/retirement control, and records the existing writer, queue and historical-link inventory. Current Tasks pages and authorized history remain available. No template is automatically imported, published, activated, transferred or removed by this phase.

Migration `120_tasks_runtime_control.js` initializes an existing compatible database to `OPEN`, epoch `0`. This migration does not change any existing task status or delete historical rows. The replacement feature flags retain their existing defaults and production restrictions.

The R1 control applies to both existing and replacement task lifecycle writes. It is deliberately module-wide. Per-profile, per-seller or per-engine cutover is not implemented by this control; those policies belong to the later contracts and rollout work. In particular, `RETIRED` is an operational stop, not a switch that enables the replacement engine.

## Shared dependency extraction

| Shared capability | Authoritative location after R1 | Compatibility retained |
| --- | --- | --- |
| Raw Buy Box candidate capture and normalization | `backend/services/catalog/buyBoxObservation.js` | `replacementBuyBoxContract.js` re-exports the shared functions and retains task-specific policy/outcome contracts. Live catalog sync imports the shared service directly. |
| Task relationship authorization | `backend/services/taskAccess/policy.js` | `services/pems/pemsPolicy.js` re-exports the same policy. OOS middleware imports the shared location directly. |
| Seller scope resolution and SQL scope clauses | `backend/services/taskAccess/sellerScope.js` | `services/pems/sellerScope.js` remains a compatibility re-export. |
| Live catalog data endpoints | `backend/routes/catalog/liveDataRoutes.js`, `backend/controllers/catalog/liveDataController.js` | Existing `/api/live-data` URLs, permissions and behavior are retained; old PEMS import paths re-export the shared modules. |
| Live sync tracker endpoints | `backend/routes/catalog/liveSyncTrackerRoutes.js`, `backend/controllers/catalog/liveSyncTrackerController.js` | Existing `/api/live-sync-tracker` URLs are retained. The trigger's previously broken service import is repaired, with current actor/seller/capability checks before an atomic seller-setting update. |

The tracker authorizes the full selected seller set using the existing current-database execution-access and credential-write policy. It validates bounded input, then passes authenticated identity into the existing sync service. Repairing the import does not grant a caller extra seller access.

`PemsBbxObservations` remains a shared source table and is excluded from task retirement. Capture retains its existing non-production feature gates. A provider receipt time still does not establish a trustworthy observation time, fresh Buy Box ownership or recovery. R1 does not satisfy R5 live-source acceptance.

## Durable control contract

| Operation | `OPEN` | `DRAINING` | `RETIRED` |
| --- | --- | --- | --- |
| Create a task or standalone task Action | Allowed under existing authorization | Rejected | Rejected |
| Release a task draft into assigned/accepted/in-progress work | Allowed | Rejected | Rejected |
| Advance recurrence, insert a recurrence receipt, record generation | Allowed | Rejected | Rejected |
| Clear a PEMS template's next scheduled date | Allowed | Allowed | Rejected |
| Update existing task work, evidence, review or task configuration | Allowed | Allowed | Rejected |
| Deliver task notifications | Allowed for the current epoch | Allowed for the current epoch | Rejected |
| Read authorized history, evidence and reports | Existing access rules | Existing access rules | Existing access rules |
| Mark an existing PEMS notification read | Allowed | Allowed | Allowed |
| Shared catalog/source operations and Objective-owned Actions | Existing independent rules | Existing independent rules | Existing independent rules |

`dbo.TasksRuntimeControl` contains one row (`ControlId=1`), with mode, integer epoch, operator, reason and update time. A successful change to a different mode increments the epoch. Repeating the current mode with the current expected epoch is a no-op. `TasksRuntimeControlAudit` records actual transitions, and a trigger rejects updates/deletions of that history.

The operator uses compare-and-set semantics: a transition must supply the expected epoch, actor and reason. Concurrent or obsolete requests fail instead of overwriting another operator's transition. Reopening increments the epoch, so it cannot revive queued work from before a pause or retirement.

### Database enforcement

SQL triggers enforce the durable mode independently of the application flag. Each guarded write holds a shared lock on the control row through the business transaction. A control transition waits for admitted database transactions to finish, then fences subsequent writes. This covers direct SQL and paths that omit an application preflight.

The migration guards these present task-owned tables:

| Group | Tables |
| --- | --- |
| Primary task records and schedules | `Tasks`, `PemsTaskInstances`, `PemsTaskTemplates`, `PemsRecurrenceLog` |
| Legacy configuration and execution | `TaskTemplates`, `PemsSubTasks`, `PemsActivities`, `PemsTaskBrands`, `PemsTaskAsins`, `PemsAssignmentRules`, `PemsEscalationRules`, `PemsScorecards`, `PemsConditionalDecisions`, `PemsTemplateViewDefinitions` |
| History and notifications | `PemsEvidence`, `PemsTaskReviews`, `PemsTaskAuditLogs`, `PemsTaskEvents`, `PemsNotifications` |
| Replacement task records | `PemsTaskTemplateVersions`, `PemsTaskCatalogItems`, `PemsTaskIncidents`, `PemsReplacementCommandReceipts`, `PemsReplacementSubmissions`, `PemsReplacementEvidenceBlobs`, `PemsReplacementOutbox`, `PemsBbxItemActions`, `PemsBbxSubmissionItems` |
| Shared Action storage | Only standalone `Actions`, with the ownership rules below |

The existing core PEMS schema is required. Migration 120 creates a missing runtime-owned `PemsTaskEvents` table and its guard in the same transaction. Optional legacy tables are guarded when present. Explicitly reapplying the migration's `up()` function updates the guards without resetting the control state; the normal runner skips an already-recorded migration. Adding a task-owned table later requires extending the migration/control inventory and readiness checks in that phase.

An Action with a non-null `GoalId`, `ObjectiveId` or `KeyResultId` is Objective-owned. Its shared workflow remains available. Both inserted and deleted row ownership are examined, so relinking a standalone task to an Objective cannot bypass retirement. Recurrence preserves all ownership columns actually present in the deployment. OOS source/import/reconciliation tables and transient replacement transaction grants are excluded from task lifecycle guards.

The `PemsNotifications` exception permits an `IsRead`-only update. It does not permit rewriting content, creating a new notification or deleting history after retirement.

### Application behavior and errors

`TASKS_RUNTIME_CONTROL_ENABLED=false` remains the default. Setting it to `true` enables earlier application rejection on ordinary task service entry points. It cannot disable SQL enforcement. Startup, queue consumption, recurrence, transition provenance and provider delivery explicitly read durable state even when the optional flag is false. Missing schema/control state fails closed on these required checks.

| Code | HTTP status | Meaning |
| --- | --- | --- |
| `TASKS_ADMISSION_PAUSED` | 409 | New work or recurrence advancement is paused. |
| `TASKS_RETIRED` | 410 | Task lifecycle writes/delivery are retired. |
| `TASKS_JOB_STALE` | 409 | Work or an operator request belongs to an obsolete epoch. |
| `TASKS_CONTROL_UNAVAILABLE` | 503 | Durable state could not be verified. |

SQL errors are normalized at the HTTP boundary, including races where the preflight was admitted but the eventual write was denied. Existing role, seller, assignment, reviewer and evidence checks still apply; a control token grants no business authorization.

## Writer, producer and consumer inventory

| Surface | Current implementation | R1 control or preservation decision |
| --- | --- | --- |
| `/api/tasks` | `taskRoutes.js`, `taskController.js` | Generation is fenced before expensive analysis when preflight is enabled; paired `Tasks`/`Actions` writes are one guarded transaction. Assignment, status and deletion are fenced. Reads remain available. |
| Seller tracker task creation | `sellerAsinTrackerController.createSellerTask` | Paired legacy task/action writes commit atomically. Catalog inventory/discovery endpoints remain shared. |
| AI task creation and image audit | `aiTaskController.js`, `nvidiaAiService.js`; `aiRoutes.js` is mounted under both `/api/ai` and `/api/strategy` | Standalone task creation is fenced. Objective-linked actions retain their owner. A task admission denial does not discard a successful catalog image audit. |
| Existing PEMS templates, instances and child APIs | `pemsRoutes.js`, `pemsController.js`, `pemsService.js` | Guard task admission, transitions, child updates, evidence, reviews, configuration, progress and SLA writes. Preserve authorized reads and notification acknowledgements. |
| Routine import, manual generation and demo seed | `dailyOpsImporter.js`, `routineService.js`, `seedDemo.js` | Persisted task writes are guarded, including lower-level direct writes. Import dry runs remain read-only. Import policy redesign/draft-only workbook import belongs to R3. |
| View publication and V2 execution | `taskViewDefinitionService.js`, `taskWorkflowV2Execution.js`, `taskExecutionGates.js` | Publication/execution writes are fenced; existing strict execution and publication gates remain in force. |
| Replacement Studio, employee commands and oversight | `replacementFoundation.js`, execution/review persistence, `replacementOversightService.js` | Check the mode inside existing transactions; admission uses the admission operation. Child/outbox writes are also guarded in SQL. Existing replacement feature gates remain closed by default. |
| Individual/grouped ruleset task actions | `/api/rulesets/:id/execute`, `/api/rulesets/execute-for-asins`, `rulesetEngineService.js` | Fence both paths. A control denial is returned as blocked and cannot fall back to creating a legacy Action. Non-task rule actions retain their behavior. |
| PEMS recurring routine generation | `pems/recurrenceService.js` | Per-template guarded transaction includes task creation, receipt and schedule advancement. A denied admission leaves the schedule unchanged, including off-day and no-assignee paths. |
| Standalone and Objective Action recurrence | `recurringTaskScheduler.js` | Re-read/lock the source Action and commit clone plus next-occurrence update together. Force durable admission for standalone work; preserve Objective ownership and unrelated password/Keepa schedules. |
| PEMS recurrence/SLA producers | `schedulerService.js` | Register task schedules only after readiness. Stamp SLA work with the durable epoch and suppress blocked production. Shared catalog/scraper schedules start independently. |
| PEMS SLA queue consumer | `jobs/processors.js`, `pemsService.checkEscalations` | Recheck durable epoch; apply each task's SLA/event/notification updates atomically. A stale/retired job receives a terminal blocked result; unavailable controls propagate for retry. |
| Task transition handler and notification queue | `jobs/eventHandlers.js`, `jobs/processors.js` | Preserve the originating epoch; never bless an old event with a freshly read epoch. Commit in-app notification first, then check delivery at the provider boundary outside SQL locks. |
| Direct task email and standalone overdue mail | `pems/emailNotificationService.js`, `recurringTaskScheduler.js` | Force current delivery/epoch checks and await provider attempts. Do not hold SQL transactions over provider calls. |
| Legacy Actions API and template routes | `actionRoutes.js`, `actionController.js` | `/api/actions` remains unmounted. Database guards still protect standalone writes and `TaskTemplates` if these modules are invoked directly. |
| Objective APIs and overview | `ObjectiveService.js`, `objectiveRoutes.js`, `tasksPageController.js`, `aiGoalController.js`, `growthService.js` | Retain shared Objective behavior and generated Goal/Key Result links. Linkage changes cannot evade a task guard, and the growth helper propagates control denials. A task-named controller is not a reason to remove the Objectives overview. |
| Old OOS task assignment helper | `pems/oosTaskAssignmentService.js` | Guard admission. The helper is not mounted; R1 does not claim to repair or activate its legacy assignment workflow. |
| Task-bound OOS routes | `taskViewRoutes.js`, `oosTaskAccess.js`, `services/oos` | Preserve existing task/seller authorization and OOS source/history operations. Final PEMS lifecycle writes obey the task mode. Full OOS cutover compatibility remains R6/R15 work. |
| Seller/global dashboard reads | `sellerIntelligenceService.js`, `dashboardTaskIntelligence.js`, `dashboardOperationalIntelligence.js` | Preserve authorized reads/counts and existing task links during construction. Reconciliation and final archive presentation remain cutover gates. |
| Shared email registry and historical schemas | `backend/emails/index.js`, `backend/emails/templates/pems`, numbered migrations | The shared registry still eagerly imports PEMS mail templates. Retain these files until consumers are extracted in a later phase. Preserve migration history and existing grants needed by OOS/tracking. |

### Queue and external-effect boundaries

A queue item must carry the control epoch under which it originated. Unversioned pre-R1 items are accepted only in initial `OPEN` epoch `0`; after any mode change, they are stale. Work rejected as stale/retired at transactional admission terminates without business writes. If a later delivery check rejects an epoch after the in-app notification committed, that historical notification remains and external delivery is skipped. An unavailable control is retryable under the existing bounded queue retry policy; R1 does not add an unbounded recovery/replay mechanism.

Task status and its durable event now share a transaction. Event append failure rolls back the task. Notification-producing transition events are released only after the transaction owner confirms commit; rollback or a failed commit releases none. Current review flows use that owner. A future caller supplying its own transaction must arrange postcommit dispatch itself.

In-app notifications commit before email/socket delivery. Delivery rechecks the originating epoch immediately before the external call and does not hold a database lock during provider latency. An attempt admitted just before retirement can still finish afterward; an accepted email cannot be recalled. There is no claim of atomicity between SQL and the provider.

The postcommit event bus remains in-memory and best-effort. A process failure between commit and dispatch can leave a recorded event without a delivered notification. This phase does not add a durable notification outbox, replay worker or exactly-once guarantee. Later job/delivery phases must close that gap where the profile contract requires a delivery receipt.

## Startup sequencing

Shared queues, handlers and schedules initialize independently. `taskRuntimeStartup.js` sequences the event-store prerequisite, normal migrations and task-readiness verification. It checks the migration-120 receipt, required tables, valid singleton and enabled guard triggers bound to the expected tables. A receipt alone is insufficient.

Only after readiness succeeds are task queue consumers, task event handlers and primary-worker PEMS recurrence/SLA timers registered. On failure, those consumers remain dormant, avoiding exhaustion of existing queue retries during startup. API/shared services remain available, and a specific readiness failure is logged. Repair the schema, then restart the process to retry registration. A valid `DRAINING` or `RETIRED` schema is ready; consumers apply its mode and dispose of stale work without mutation.

Mixed Action recurrence stays with its shared scheduler because it also owns Objective work. Its standalone branch always requires durable task admission, so a missing control cannot admit a task before migrations finish. Catalog/password schedules remain independent.

`RUN_MIGRATIONS_ON_STARTUP=false` continues to suppress automatic migration. An operator may apply migrations through the existing deployment mechanism; task readiness still requires the recorded migration and live guards before consumption starts.

## Historical links and archive inventory

R1 keeps the existing navigation/identity adapters in `src/App.jsx` and `src/modules/tasks/utils`. It creates no new archive page and does not certify final history reconciliation.

| Existing entry | Retained destination |
| --- | --- |
| `/tasks` | Existing role-aware Tasks landing |
| `/tasks/my-day`, `/tasks/templates`, `/tasks/operations`, `/tasks/reviews`, `/tasks/reports` | Current permitted page |
| `/tasks/workspace` | `/tasks/my-day`, with the existing versioned-system default |
| `/tasks/dashboard`, `/pems/dashboard` | `/tasks/reports`, existing-system overview default |
| `/tasks/analytics`, `/pems/analytics` | `/tasks/reports`, existing-system analytics default |
| `/pems/tasks` | `/tasks/operations`, existing-system default |
| `/pems/reviews` | `/tasks/reviews`, existing-system default |
| `/pems/templates`, `/pems/templates/:id` | Existing template navigation and legacy-ID resolver |

The redirect helper retains query parameters and anchors. Existing task IDs, evidence references, reviews, migration history and task-bound OOS identity stay in place. An operational `RETIRED` mode rejects writes but does not conceal historical rows. Final archive-only UX, migrated identity reconciliation and removal of obsolete links remain R15 acceptance work.

Dashboard `TasksOverviewCard`, `CriticalActionCenter`, `CommandPalette`, `ModuleStatusGrid` and `LiveOperations` retain their `/tasks` or `/tasks/dashboard` links. Notifications retain `/pems/tasks?id=...` links. These entry points must be included in the final cutover/link audit, along with sidebar navigation from `useNavigationItems.js`.

## Operator procedure for a later controlled change

These commands are a runbook, not actions executed by this PR. Use the established environment-specific database credentials and the normal deployment/migration process. Never place credentials in the command text or commit an `.env` file.

1. Apply/rehearse migration 120 on a disposable or staging database and verify startup readiness. Keep the existing replacement gates unchanged.
2. Read current mode and epoch from `backend`:

   ```sh
   node scripts/tasksRuntimeControl.js status
   ```

3. For an approved admission pause, use the returned epoch and an accountable operator identity:

   ```sh
   node scripts/tasksRuntimeControl.js set DRAINING --expected-epoch 0 --actor operator-id --reason 'Approved task admission pause'
   ```

4. Reconcile active work, queues, source compatibility and historical reads. Obtain the applicable cutover decision before retirement. Use the actual returned epoch for any further transition.
5. Reopening also requires the current epoch, actor and reason. Old queued work remains stale. Inspect/re-admit only appropriate work under the new state; do not rewrite old payload epochs to bypass the fence.

The CLI is an explicit database-operator tool and is not mounted as a public application endpoint. Application role permissions are not an authorization substitute for protecting database/operator credentials. Removing migration 120 is not a rollback procedure; retain its schema, historical records and transition audit.

## Verification and remaining gates

The `Tasks Rebuild R1` GitHub Actions workflow runs:

* Native control/CLI, transaction-boundary, extraction and startup tests.
* Existing replacement task contracts and OOS upload/security contracts.
* Focused task route, seller/child authorization, review, recurrence, global sync and producer tests.
* A disposable SQL Server 2022 test for migration replay, direct-write bypass attempts, admission/draft/schedule denial, retirement, shared Objective/source compatibility, notification acknowledgement, immutable audit, stale epochs and concurrent transition ordering.
* The existing replacement execution/review SQL integration harness with migration 120 applied and replayed.

The SQL service uses disposable CI credentials and databases. Unit/native fixtures do not replace SQL compilation and concurrency evidence. The frontend production build is also checked for the R1 branch. Existing build chunk/dynamic-import warnings are not new UI changes.

Review fixtures in `reviewFlow.test.js` were aligned with the already-enforced reviewer assignment and self-review rules. The prior baseline had three failures because it assumed unassigned reviewers and self-reviewing administrators were allowed. Production authorization was not relaxed; explicit unassigned-reviewer and administrator self-review rejection remain tested.

Before merging, inspect the checks for the PR's actual head revision. Passing this phase does not prove production migration, live provider behavior, full role/device acceptance or R15 cutover readiness. R2 next introduces canonical profile/source/item/policy/occurrence/handoff contracts under the approved plan.
