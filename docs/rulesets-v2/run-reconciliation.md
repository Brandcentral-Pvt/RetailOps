# Phase 0: reconcile one failed Rulesets run

Use this before retrying a run or changing SQL settings. A successful workspace GET, an `ASSIGN_TASKS` log entry, or an HTTP 200 from run history does not establish that any tasks committed.

## 1. Establish the outcome

On the primary database, use a dedicated connection with SELECT access and a short client timeout (e.g. 8 seconds). In SSMS, prepend the declarations below to [reconcile-run.sql](reconcile-run.sql) and execute as one batch, then close the connection. The SQL sets session-local isolation and a two-second lock timeout. If the read times out, the outcome is unknown; repeat the read later.

```sql
DECLARE @ruleId varchar(50) = '<rule ID from the incident>',
        @runId  varchar(50) = '<run ID from the incident>';
```

- **No row:** check the database and both IDs. Do not interpret this as zero committed tasks.
- **Commit evidence:** `savedItems` are stored verdicts; `actionReceipts` are matched-item actions. `createdTasks` counts distinct task instances linked by incidents opened by this run. `reusedTasks` counts distinct earlier tasks referenced by this run's receipts. A batch can contain many items. Evidence, task writes and receipts share the execution transaction.
- **Manual:** `Retryable=1` on a failed run means the original actor may be eligible to retry the same request; it does not schedule a retry. `RUNNING` is a claim, not a successful result. See [stalled execution recovery](stalled-execution-recovery.md).
- **Automatic:** inspect the linked occurrence as well as the run. `PENDING` means queued; `RUNNING` means claimed. A terminal `FAILED` occurrence has no further dispatch retry for that occurrence. A past availability timestamp does not override its status. An automatic identity with no matching occurrence needs investigation. A future scheduled occurrence is separate.

## 2. Identify the failure window

Group `Rulesets execution stage` and `Rulesets execution failed` entries by run ID and attempt. Convert application log times to UTC before comparing to `CreatedAtUtc` / `CompletedAtUtc`. Record the last stage and failure time for **each** attempt: two attempts on the same run can fail in different operations.

For a terminal run, a DBA with Query Store visibility can bind the same two IDs to [reconcile-run-history.sql](reconcile-run-history.sql). It returns aggregate measurements, IDs and statement families, without returning SQL text or parameter values. Compare captured abort timestamps, elapsed time and query family with the application stages. Inspect wait categories for the same plan, execution type and interval. Counts and CPU/waits can span executions or parallel workers. Neither an empty result nor absence of captured lock waits rules out contention. These views do not carry an application run ID.

## Phase 0 finding and handoff

The investigated scheduled occurrence exhausted its run's three attempts. Both durable states were `FAILED`; the run was not retryable. No verdicts, action receipts or opened incidents committed, and no tasks were created or reused. On two attempts the application logged matches before assignment; those counts were in memory and never became durable results.

Query Store recorded two aborts of the R5 pinned-catalog selection (`backend/services/tasks/r5BuyBoxService.js`, `assign`) and one of the Buy Box candidate selection (`backend/services/rulesV2/buyBoxPortfolio.js`, `selectCandidates`). Their timestamps match the three warnings; last durations for both plans were approximately 25 seconds, the execution pool's SQL request timeout. Both plans showed high CPU and logical reads. This supports a **request timeout during catalog work**; the normalized error alone does not identify the driver cause. The per-attempt driver code and exact plan operator responsible remain unverified.

**Next phase:** measure those two reads separately, preserving the driver code and request duration on failure. Keep the exact incident identifiers and database-local plan IDs in the operator handoff.
