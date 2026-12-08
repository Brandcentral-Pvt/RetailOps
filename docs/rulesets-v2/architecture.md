# Rulesets 2.0

## RS01: isolated foundation
The new engine starts with an allowlisted source contract, typed condition tree, explicit seller IDs, current identity and permissions, and read-only preview. No legacy evaluator reuse, SQL expression input or write actions. The first preview source is Amazon catalog data, not fresh recovery evidence. Preview is bounded to 10,000 catalog rows and a 100-row result sample. Initial preview access is restricted to unrestricted global roles with rules_view and asinmanager_view.

## Replacement sequence
1. RS01: secure typed source and preview foundation.
2. RS02: durable rule identities, immutable revisions, draft/publish/pause lifecycle, scoped management and audit history.
3. RS03: source registry expansion for inventory reports, sales, pricing baselines, listing quality, ads and marketplace-specific data; explicit date windows, freshness and missing-data rules.
4. RS04: durable execution, exact run identity, per-item results, bounded retries and idempotent action registry; preview and execution share the evaluator.
5. RS05: canonical task admission with approved template, exact affected catalog scope, employee/supervisor routing and incident deduplication. Never use legacy Actions fallback.
6. RS06: scheduled and post-sync event dispatch, backpressure, missed-run handling and replay protection. Reuse canonical schedule authority where applicable.
7. RS07: unified Rulesets interface with source picker, nested conditions, action builder, preview, execution details and generated task links. Use existing design system; desktop/mobile browser and accessibility gates.
8. RS08: inventory legacy rules, translate supported definitions, review each mapping and compare dry-run outputs. Disable old writer and scheduler before enabling new write execution. Preserve historical records. No automatic replay or destructive migration.

## Release gates
Unit, SQL Server, authorization isolation, concurrent execution, scheduler replay, browser, accessibility and realistic portfolio performance tests. Source-level permission checks and stable catalog identity are mandatory. Unknown inputs must not become zero, false, or confirmed recovery. Never claim live provider certification from stored catalog data.

RS01 does not replace the live legacy UI or disable existing rules. No database migration or production rule changes in this phase. Legacy security issues remain until containment/cutover is explicitly implemented.

## RS02 lifecycle
Migration 149 adds separate rule, immutable version, audit and command receipt tables. Every write requires current global rules management and catalog access, exact seller portfolio and optimistic revision. Create at revision zero; save appends a new immutable draft; publish pauses the rule; activate explicitly approves the latest published version; pause stops future eligibility. Saving an active rule leaves the previously published version intact. At the RS02 release, lifecycle responses returned executionEnabled=false. RS04 enables manual runs on active rules. No legacy data is changed. The new list, detail, version and audit endpoints are administrator-only; delegated seller-scoped management is deferred until explicit scoped listing and ownership policies are implemented.

Deployment: the existing startup migration runner applies 149. Verify the dedicated Rulesets v2 regression workflow against SQL Server, then inspect the schema receipt and API responses. No new environment flags required.

## RS03 source registry and preview

Rules select one source and an explicit portfolio of active Amazon.in sellers. `GET /api/rulesets-v2/schema` provides field names, types, available operators and date options. Preview and saved versions use the same configuration contract. The existing catalog configuration keeps its original serialization, hash, and Buy Box classification. Each preview still evaluates up to 10,000 eligible catalog items and returns at most 100 matches ordered by seller and catalog ID.

| Source | Data and grain | Time and evidence |
| --- | --- | --- |
| `AMAZON_CATALOG` | Stored catalog row, including Buy Box ownership | Current row. Unknown ownership stays unknown for comparisons with WON or LOST. |
| `PUBLISHED_INVENTORY` | Published Brand Central and Vendor Central quantities and reconciliation status by seller, ASIN and case-sensitive SKU | Choose the latest report date and revision available by the cutoff. Missing items in that revision cannot fall back to an older report. Each side retains its own quantity, including zero. |
| `GMS_SALES` | India sales at seller and ASIN, including ordered and shipped revenue, units, shipped cost of goods and returns | Current and preceding windows use corrected stored facts. GMS import policy maps blank numeric spreadsheet cells to zero. The stored record cannot distinguish these from an entered zero. |
| `ACCOUNTING_PRICING` | Approved integer INR paise, currency, unit and tax basis for an exact R7 template version and catalog identity | Require a matching policy, an effective price and an import available by the cutoff. Freshness is measured from the effective date. |
| `AMAZON_ADS` | Canonical Amazon.in INR daily product facts at seller and ASIN | Current and preceding periods expose totals and ratios. Ratios use period totals and require a positive denominator. Missing daily values remain unknown. |
| `LISTING_QUALITY` | Current 100-point overall score, grade and four component scores | Only rows consistent with the component-based analysis qualify. The application also has a 10-point writer. It does not store a dedicated analysis timestamp. |

Windowed rules require `window.days` from 1 to 90. By default the window ends yesterday in India. Optional `window.endDate` pins the last complete business date. The comparison period has the same length and ends just before the current period. Each metric needs exactly one populated daily record per day. A missing or duplicate day makes its total unknown. A percentage change additionally needs a usable previous total different from zero. Observed-day counts and the most recent current report date describe coverage. Different SKUs under the same seller and ASIN can share a measure. A preview counts catalog rows, so the sample is unsuitable for summing seller sales across SKUs.

Snapshot rules require `snapshot.maxAgeDays` from 0 to 365. Zero means the evidence must be dated on the selected India business date. Optional `snapshot.asOfDate` pins that date, otherwise the rule uses today in India. Inventory and pricing both check when evidence was actually available. Pricing additionally requires `baselineVersionId`, the exact R7 ASP template version ID. Historical dates always evaluate against the currently eligible catalog portfolio.

For example, this preview finds products with complete weekly ad-spend totals in both windows and an increase of more than 25 percent.

```json
{
  "name": "Weekly ad spend increase",
  "source": "AMAZON_ADS",
  "sellerIds": ["seller-1"],
  "window": { "days": 7 },
  "condition": { "field": "adsSpendChangePct", "operator": "gt", "value": 25 },
  "action": "REPORT"
}
```

Source capabilities apply to previews and rule lifecycle access. In addition to the existing Rulesets and catalog grants, inventory requires `inventoryreport_view`, sales requires `gms_tracker_view`, ads requires `adsreport_view`, and accounting pricing requires both `tasks_view` and `tasks_manage`. A rule appears in the paginated list only if the caller may access both its draft and its published source. Access to a historical version is checked against that version's source as well. The current-only catalog and listing-quality sources accept no historical date or freshness settings.

RS03 adds backend capabilities through the existing schema, preview and lifecycle endpoints. It needs no migration or new configuration. RS04 adds manual runs. The Rulesets interface is scheduled for RS07.

## RS04 manual rule execution

An authorized manager can run an active published rule and inspect the saved result for each catalog item. An unsaved change or a newer draft cannot change the publication chosen by a run. Manual execution uses the same source adapters, typed conditions and three-valued evaluator as preview. Preview still samples up to 100 matches. A completed run stores every evaluated item in a portfolio of up to 10,000. Larger portfolios are rejected as a whole.

### API

All paths below are under `/api/rulesets-v2/rules/:id`.

| Method and path | Result |
| --- | --- |
| `POST /runs` | Starts a run or recovers the same request. Returns the run ID, state, attempt count and item totals. |
| `GET /runs?page=1&limit=25` | Returns authorized runs for this rule, newest first. |
| `GET /runs/:runId` | Returns the pinned publication, config hash, actor, timestamps, execution status, data source metadata and totals. |
| `GET /runs/:runId/items?page=1&limit=25` | Returns catalog ID, seller ID, ASIN, SKU, verdict, condition values, and the action recorded for the item. |

Use the version and revision from the rule detail. An active first publication commonly has revision 3 and published version 1. Generate a new request ID for each intentional run, and preserve the full body until its outcome is known.

```json
{
  "requestId": "cdb92fe2-e359-4539-b6fd-ae4579ba011e",
  "expectedRevision": 3,
  "expectedVersion": 1
}
```

A new request with a stale revision, a different publication, or a paused rule receives HTTP 409. Reusing an actor's request ID with different rule or version inputs also receives 409. HTTP 202 means another attempt owns an unfinished run. HTTP 200 returns the saved run state. A completed business operation can have status `FAILED`, so clients must inspect the state and `retryable`. Both listing endpoints accept page sizes from 1 to 100.

### What a result means

`MATCHED` records one internal `REPORT` receipt for the item. `UNMATCHED` and `UNKNOWN` each retain their own verdict and have no receipt. A completed run with no eligible items has four zero counts. Item evidence captures the fields used by the condition, with null and zero preserved. A rule's immutable version holds the condition and thresholds that explain those values. The successful transaction stores items, receipts and counts together. Later catalog edits or report imports cannot rewrite that result.

The run fixes the India business date at admission. If evaluation has to start again, it uses the same date windows and reads the source data available to the successful transaction. A new source correction between attempts may therefore appear in the final evidence. Stored source results have the same freshness limits as their corresponding previews.

### Retry, interruption and permissions

The request identity belongs to the current database user. Each run allows up to three durable attempts. An interrupted worker's claim becomes eligible for recovery after two minutes. To recover, submit the original POST body again. A read request only inspects history. For an expired third attempt, the original POST records a final failure. Exact replay of a successful request returns its original run and receipts. A client that loses a commit response should retry with the same request ID.

Admission and evaluation each check the operator, source grants, seller eligibility and approved version under database locks. Draft edits can proceed between attempts. A pause, reactivation or new publication ends the approval under which the pending run was admitted. Reading historical results requires access to the current rule and to the source and seller portfolio of the pinned version. Historical listing filters inaccessible runs before computing totals and page boundaries.

Migration `150_rules_v2_execution.js` is additive and is picked up by the existing startup migration runner. The migration creates run, item and report receipt tables with integrity guards. It does not dispatch runs during deployment. The only trigger in RS04 is an explicit API request. RS05 adds task creation to explicit runs. Scheduled and sync-triggered dispatch belong to RS06.

## RS05 tasks from rule matches

Choose `CREATE_TASK` to assign new matches through a published Tasks workflow. Discover reusable versions through `GET /api/tasks-workspace/r23/templates`. Select a seller-scoped `MANAGEMENT_REQUEST` or `BUY_BOX_RECOVERY` version and use its `id` as `task.templateVersionId`. The rule lifecycle validates that version when saving, publishing and activating the rule. The task workflow rechecks eligibility when the rule runs. Existing `REPORT` configurations keep their original format and hash.

For example, this rule assigns a seller's recorded zero-stock ASINs for investigation through an approved Management Request template. Replace the seller and template version IDs with the actual IDs from the workspace.

```json
{
  "name": "Investigate zero stock",
  "source": "AMAZON_CATALOG",
  "sellerIds": ["seller-1"],
  "condition": { "field": "stock", "operator": "eq", "value": 0 },
  "action": "CREATE_TASK",
  "task": { "templateVersionId": "published-management-version-id" }
}
```

Preview checks the configuration and returns matches without assigning work. After publication and activation, the ordinary RS04 run request creates tasks. Starting a run is an explicit API operation in this release.

### Assignment and employee view

New matches are grouped by seller into tasks with at most 200 catalog items each. Each batch uses the pinned workflow version, an eligible employee assigned to that seller and the employee's current authorized supervisor. The published business calendar and working-minute deadline determine the due time. If several employee and supervisor pairs qualify, the manager can choose an explicit pair in the template or correct seller ownership. Missing or ambiguous routing blocks the entire run. Tasks, ASINs, report results and task links commit in one transaction.

The management workflow uses its published instructions, completion criteria and evidence minimum. The employee supplies resolution notes for the assigned products. Buy Box Recovery additionally requires stored evidence that the selected ASIN lost the Buy Box. A known owned vendor or an unidentified merchant cannot be assigned as a confirmed loss. Starting the task preserves its assigned list, even when other ASINs for that seller have since lost the Buy Box.

For a rule with **Create employee tasks**, select **Preview matches** in the editor or on the saved version. A rule manager with task management access sees one assignment row per selected seller, including sellers with zero matching products. A single eligible pair shows the employee and supervisor. If no pair qualifies, check seller ownership, the supervisor relationship, permissions and availability. If several pairs qualify, correct the ownership or pin the intended pair in the published task template. If a seller has more than 200 possible pairs before eligibility checks, the preview flags that seller and continues checking the rest. Pin the intended pair in the task template and preview again.

Product matches and assignment eligibility answer different questions. A seller can have a valid assignment and zero matches. A new match that needs a task uses the current assignment at execution time. An existing open incident can reuse its earlier task. The preview creates no tasks, reserves no employee and does not approve a trigger. Buy Box Recovery still checks the matched ASIN against its published merchant policy when assigning work.

The existing task detail shows the matched ASINs and SKUs to the authorized task viewer. Each identity comes from the opening run, so a subsequent SKU change in the live catalog cannot rewrite an assignment. Source metrics remain under Rulesets permissions. Rule-side configuration, list totals, historical run items and task links for task-creating rules require both `tasks_view` and `tasks_manage` in addition to the existing Rulesets, source and portfolio checks.

### All assigned sellers, grouped by employee

For a new **Create employee tasks** rule, **All assigned sellers** covers the active Amazon.in seller accounts visible to the rule manager. Each account's assigned employee owns the work for every catalog brand under that account. Use a reusable task template set to seller owner with supervisor review to cover employees across the portfolio. A template with an explicit employee or reviewer limits eligibility to that assignment. Every preview and manual or scheduled run reads current seller ownership, authorized supervisor relationships, workflow permissions and availability. This also picks up sellers added after rule publication. Choose **Selected sellers** for a fixed list. Existing versions retain their saved seller selection and grouping.

The preview shows each employee and supervisor, the sellers assigned to them and the number of matching catalog rows. A repeated match can already belong to an existing task. The actual run groups only new incident items into tasks for the same employee and supervisor, with up to 20 sellers and 200 products per task. The employee sees the affected ASINs and SKUs under the relevant seller and product brand on grouped tasks. Sellers with no new items do not add an empty task.

A seller without a unique eligible assignment appears under skipped sellers. For Buy Box Recovery, the published workflow's seller-specific merchant policy applies to each product. A seller missing required merchant IDs is skipped. The other sellers can still receive work. Skipped sellers are excluded from the run totals, and their existing incidents are left for a future evaluation. Run history records the seller coverage at evaluation time. Reassigning a seller affects new work. If an existing incident matches again after its employee or supervisor changes, the run identifies the original task, seller and number of affected matches for management follow-up.

Store `"sellerScope": "ALL_ASSIGNED"` in a task rule definition and omit `sellerIds`. The two inputs are mutually exclusive. Report rules continue to use a fixed selection. Manual runs and calendar schedules support employee grouping. A post-sync trigger belongs to one explicitly selected seller. The existing 10,000 eligible catalog rows per run limit applies across the routed portfolio. An oversized run stops before creating tasks.

### Repeated observations

| Current observation | Behavior |
| --- | --- |
| First match for this rule, seller and catalog item | Assign the item and return its task ID with `taskDisposition: CREATED`. |
| Same item still matches | Return the original task ID with `taskDisposition: REUSED`. Task completion or a new rule publication alone does not open another incident. |
| Verdict is unknown or the item is absent from the evaluated portfolio | Keep the existing link. No recovery is inferred. |
| Item is evaluated and no longer matches | Close the rule incident. The employee's task retains its normal review and completion process. |
| Item matches after a confirmed nonmatch | Create a new assignment and retain both episodes in the run history. |

A run admitted before a later successful task run cannot overwrite that newer observation. Equal admission timestamps share a business instant and follow the serialized evaluation order. If an existing catalog identity now refers to a different ASIN, the run stops for investigation. Separate rules track their own conditions independently. Running a report-only version does not alter a task incident.

Use `GET /api/rulesets-v2/rules/:id/runs/:runId/items` to see which task each matched product belongs to. An interrupted or retryable run can use the same RS04 request ID. Check the saved failure code before retrying.

| Failure code | Operator action |
| --- | --- |
| `RULES_TASK_ROUTE_UNAVAILABLE` | Check seller ownership, supervisor membership, permissions and availability. |
| `RULES_TASK_ROUTE_AMBIGUOUS` | Resolve the multiple eligible routes, then retry. |
| `RULES_TASK_TEMPLATE_UNAVAILABLE` | Check the published version, profile, calendar and enabled workflow. |
| `RULES_TASK_SCOPE_CHANGED` or `RULES_TASK_IDENTITY_CHANGED` | Verify the current seller, catalog ID, ASIN and Buy Box evidence for the assignment. |
| `RULES_TASK_SUPERSEDED` | Inspect the newer successful run. |
| `RULES_TASK_ADMISSION_BLOCKED` | Check the canonical Tasks workflow and its admission settings. |

Migration `151_rules_v2_tasks.js` extends the report receipt table and records the opening run, task and eventual clearing run. Deploying it creates no employee work by itself. The Rulesets builder and scheduled execution remain separate phases.

## RS06 automatic rule runs

An authorized manager can attach one trigger to an active published rule. On each occurrence, the worker runs that version under the approving manager's current permissions. Both REPORT and CREATE_TASK use the existing rule evaluator. A matching CREATE_TASK rule uses the employee, supervisor, calendar and incident deduplication from RS05. Saving a new draft leaves the approved publication eligible. Pausing and reactivating the rule or publishing another version requires fresh trigger approval.

### Enable and approve a trigger

Migration `152_rules_v2_dispatch.js` creates empty trigger, occurrence and seller sync event tables. The primary API worker starts polling after startup migrations when global automation and the rule dispatcher are enabled. The new backend setting defaults to `RULES_V2_DISPATCH_ENABLED=false`. Use `RULES_V2_DISPATCH_ENABLED=true` on the API processes for an intentional rollout and reload their environment. Check the existing `AUTOMATION_ENABLED` policy first. Changing that global setting also affects other RetailOps jobs.

The authenticated manager API is available at `/api/rulesets-v2/rules/:id`.

| Operation | Request | Result |
| --- | --- | --- |
| Inspect | `GET /trigger` | Current binding, dispatch switch and whether the binding still matches the rule's activation. |
| Approve or replace | `PUT /trigger` | Requires the current rule revision, published version and trigger generation. Use generation 0 for the first approval. |
| Stop | `POST /trigger/stop` with `{"expectedGeneration":1}` | Retires outstanding work for that generation. Use the actual current generation. |
| Inspect individual occurrences | `GET /trigger/occurrences?page=1&limit=25` | Current generation's scheduled dates or seller sync event IDs, status, failure reason, attempts and associated rule run ID. |

All four operations require global rule management plus the source, seller and action permissions on the rule. Reading an earlier binding also checks its pinned version. Each scheduled approval requires current Tasks calendar management access. Rule execution rechecks the approving account, published version and activation before admitting and performing work. A calendar revision change requires a new approval. The existing run and item endpoints retain completed run history across trigger changes.

For a rule at revision 3, published version 1, a first post-sync approval looks like this.

```json
{
  "expectedRevision": 3,
  "expectedVersion": 1,
  "expectedGeneration": 0,
  "trigger": { "kind": "POST_SYNC" }
}
```

Post-sync applies to an AMAZON_CATALOG rule for one Amazon India seller. A successful seller live sync records its event in the same transaction that marks the sync complete. Partial, failed, cancelled and empty syncs produce no event. The worker evaluates the rule's stored seller catalog. The sync may have refreshed a selected list of ASINs, so its completion time does not establish a live check time for every catalog item. Old events are excluded when a trigger is approved. Duplicate completions share an event identity. If several completions arrive before the worker can evaluate, it uses the latest catalog state once.

For a daily run at 09:30 in the selected calendar's time zone, replace the trigger object with the following and supply the real calendar ID and revision. Newly approved Rulesets schedules have **no end date**.

```json
{
  "kind": "SCHEDULE",
  "calendarId": "calendar-id",
  "calendarRevision": 1,
  "startDate": "2026-12-08",
  "frequency": "DAILY",
  "localTime": "09:30",
  "graceMinutes": 30,
  "missedRun": "SKIP"
}
```

An ongoing approval continues until an authorized manager stops the trigger, the rule is paused or superseded, or a required security condition becomes invalid. The worker plans at most 45 local days ahead and refills the horizon when it becomes short. It never stores an infinite set of future runs. Existing previously approved finite schedules retain their original end date until a manager explicitly reapproves them without one. Weekly and twice-weekly schedules select ISO weekdays (Monday is 1). Ongoing monthly schedules use days 1 to 28. The canonical Tasks calendar determines local instants, nonworking days and holidays. Past dates at approval are recorded as missed or closed, and missed work is not silently replayed after downtime. If a 09:30 run has a 30-minute grace period and the worker recovers at 10:10, it records the missed run and creates no task for that occurrence. See [Ongoing automation](ongoing-automation.md) for migration and safety details.

### Worker recovery

The worker polls every minute and processes at most five occurrences per poll. SQL Server coordinates concurrent workers. One stable internal request ID links each occurrence to its rule run. The run claim and its link commit together. The run's results, any employee tasks and the successful occurrence also commit together. If a worker loses its connection at commit, a later worker uses the same request ID to determine what was saved. Unclaimed schedules outside their grace period become MISSED. In-progress work can recover under a time-limited lease, with at most six queue claims and three canonical execution attempts. The occurrence list shows the outcome, and the linked run's items show the employee task assigned to each matched product.

## RS07 Rulesets workspace

Open **Rulesets** at `/rule-sets`. The list shows the saved rules visible to the current user, their state, draft or published version and last update. Links to **Legacy ASIN rules** and **Automatic task rules** open their existing workspaces. Existing legacy rule IDs continue to use the path form `/rule-sets/:id`. A new rule uses a separate shareable URL, `/rule-sets?rule=<id>`.

1. Select **Create rule**, give the rule a name and choose its data source and sellers. The server supplies field types, comparisons and available actions. Combine conditions with **All** or **Any**. Windowed sources offer a reporting period. Snapshot sources accept a date and an age limit. Accounting pricing also requires an approved baseline version.
2. Choose a report or a published task template. **Preview matches** shows how many products were checked, matched, did not match or had insufficient evidence. The returned sample is bounded. Previewing does not create tasks.
3. **Save draft** records a version. From the rule detail page, review the draft, **Publish version**, then **Activate rule**. Publication pauses the rule. Editing an active rule leaves its existing publication in use until a manager deliberately publishes the draft.
4. **Run now** executes the active publication. **Runs** shows the execution status, per-product evidence and any generated task. **Open task** uses the same task detail view as Tasks. **Change history** shows who changed the rule and links to the saved versions.
5. Managers use **Automation** to approve a scheduled or qualifying post-sync trigger, review occurrences, open a linked run or stop a trigger. The screen reports the dispatcher switch from the API. Deployment and trigger approval do not enable the dispatcher.

The three editor option endpoints under `GET /api/rulesets-v2/options/{sellers,templates,baselines}` support a bounded page, a search string and exact selected IDs. They use the current server-side rule, source and task permissions. Saved rules retain their pinned identifiers when a name is unavailable. This phase adds no database migration or production environment setting. Legacy conversion and scheduler cutover belong to RS08.

## RS08 legacy ASIN rule migration

Managers open **Migrate legacy rules** from the Rulesets workspace. The inventory comes from the connected database. A legacy rule with an unsupported action or an open seller portfolio stays available in the existing ASIN workspace. A manager can inspect the reason and review the original rule and its execution history.

### Review one rule

1. Open the legacy rule in the migration inventory. Check the seller, enabled conditions, legacy action and automation settings. An explicit seller on the rule, or a mandatory equality condition that fixes the same seller for every enabled branch, can establish a bounded portfolio.
2. For supported standard task rules, choose a published task template version. Review the template's assignment, deadline and repeat-match behavior. Notification delivery, tag changes, grouped work and custom action settings require a separate decision.
3. Compare both engines against the same committed catalog data. The comparison checks each seller and catalog row, all eligible products and every matched identity. The page can display a bounded sample of differences. The decision uses the complete sets. Matching counts alone cannot authorize a move. A portfolio exceeding the comparison limit is blocked.
4. Review the results and explicitly confirm the move. The server checks current access, the original settings, the selected template and the complete comparison again. A change affecting the review requires a new comparison. The handoff stops both legacy flags, records which manager approved which review, and creates one V2 draft in a single database transaction.
5. Open the new draft to preview, publish and activate it. A scheduled or seller-sync trigger needs its own approval. Historical runs stay attached to the original ASIN rule. The handoff issues no run, recreates no historic task and transfers no previous trigger.

A successful comparison describes the products present at review and handoff. Later catalog records and missing data are evaluated under the published V2 definition. Review the selected template and supported condition semantics alongside the comparison result.

### Deployment and interrupted executions

Migration `153_rules_v2_legacy_cutover.js` installs the review, active-run and cutover records. Installing it leaves existing rules operating. Complete the application rollout and drain older API and scheduling processes before the first handoff. Processes running earlier builds do not participate in the RS08 writer check.

Every current write-capable legacy run reserves its rule before acting and releases its reservation after its actions and log updates finish. Managers can compare the rule while a run is active. A handoff must wait for outstanding runs. The database also rejects changes to a retired definition. Historical read-only evaluation remains available for existing task verification.

An interrupted process can leave a reservation behind. Its age alone cannot prove that its side effects have finished. Inspect the rule ID, run ID and start time in `dbo.RulesV2LegacyActiveRuns`. If the runner has stopped, reconcile its last execution log and any affected tasks or notifications. An administrator can clear the specific orphaned run ID after all processes capable of continuing it have drained. Perform a fresh comparison before confirming the handoff. Repeated confirmation of a completed handoff returns the recorded replacement.

## Post-deployment acceptance

From the deployed backend directory, run the following command using the SQL Server settings for that installation.

```bash
cd /var/www/retail-ops/backend
node scripts/checkRulesetsReadiness.js
```

The command opens a dedicated connection to the configured primary database. Use a SQL identity with `VIEW DEFINITION` on the database or the `dbo` schema and `SELECT` on the inspected tables. The JSON report includes migration receipts 149 through 153, schema findings, counts of legacy rules and writers, and the enabled schedule and post-sync counts. A null count means that the prerequisite checks prevented counting.

| Exit code | Meaning | Operator action |
| --- | --- | --- |
| `0` | The inspected schema and rule records passed the checks. | Confirm the updated API and scheduler processes are serving the deployed build before the first legacy handoff. |
| `2` | The inspection found a missing migration receipt, an invalid schema protection, or inconsistent rule records. | Review the named finding and the startup migration log before approving a migration. |
| `1` | The command could not complete the inspection. | Check the invocation, primary database connection, permissions and any reported timeout, then rerun. |

Dispatch settings describe the environment of the command. To verify that a live scheduled rule actually ran, open that rule's **Automation** history and inspect its occurrence and linked run. A site with dispatch intentionally disabled can still use manual rules. A normal outstanding legacy execution can block migration of its own rule until it finishes. A writer associated with an already retired rule is a separate integrity finding and requires investigation.

For the user-facing check, open **Rulesets → Legacy ASIN rules**. Change the row density and reload to confirm the preference persists. Open a migrated rule through its history link. For an existing rule-created Buy Box task, the assigned employee can export selected affected products and upload a completed resolution sheet through the task workspace. Use a disposable acceptance task for write-path testing. The release workflow exercises this path against an isolated SQL Server.
