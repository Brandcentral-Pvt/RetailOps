# RS13: Rulesets automation runs until explicitly stopped

## Operator behavior

A **Rulesets → Automation → On a schedule** approval now has a **start date but no end date**. The manager chooses a business calendar, daily/weekly/twice-weekly/monthly frequency, local run time, and late-start allowance. After approval it keeps repeating under the same authorized rule version until a person with the existing Rulesets management permission uses **Stop trigger**, or a rule is paused, superseded, or its authorization becomes invalid.

A stopped or replaced generation can never schedule new work. Existing completed runs and their assigned tasks remain visible. One-time **Run now** and after-sync triggers are unchanged. Global `AUTOMATION_ENABLED` and `RULES_V2_DISPATCH_ENABLED` are still separate production deployment gates.

## How ongoing work stays bounded

The scheduler **never writes infinitely many future occurrences**. Approval plans 45 local days at a time. When fewer than about 21 days remain, the trusted primary worker fills another rolling 45-day horizon. Existing dates retain their occurrence identities; the uniqueness constraint, application planning lock, generation fencing, and protected insert make repeated ticks and multiple server instances safe. Unavailable workers or restarts do not expire approvals. After an outage the worker plans from the current business date rather than creating months of stale work.

Each planning attempt is timestamped. An invalid calendar revision or revoked approval access is recorded as an actionable planning error for the manager; the worker never silently chooses a different person, unpauses a rule, or overrides the rule's RBAC checks.

Monthly schedules use day 1 through 28 so every calendar month has the requested date. For day 29 through 31, choose a different cadence or an explicitly designed short-month rule rather than silently shifting the scheduled day.

## Compatibility and release

* Existing finite trigger approvals retain their **original end date** and are clearly marked in the UI. They are **not silently extended**. To make one ongoing, select **Change trigger**, review the unchanged calendar/cadence, and explicitly approve. The new payload omits `endDate`.
* Migration `155_rules_v2_ongoing_dispatch.js` adds two nullable planning status fields to `RulesV2Bindings`. It does not delete or migrate prior runs, tasks, or approvals.
* Verify `node scripts/checkRulesetsReadiness.js` confirms migration 155 after deploying all API instances. Check current automation switches and the actual worker.
* Create or reapprove one test rule, check **Automation → Upcoming runs**, and verify that a valid rule continues to receive new dates as its planned horizon runs down. Stop it and verify no new occurrence is created.
* If the global dispatch flags are off, approval remains saved but nothing executes until the authorized deployment operator enables dispatch. Do not confuse "no end date" with a promise to run while automation or required permissions are disabled.

## Safety checks

The SQL Server regression covers rolling top-up, date uniqueness, idempotent polling, and the existing manager-authorized stop path. Policy tests cover date boundaries, DST-calculated occurrences, and the lack of an end-date field. Browser tests verify the approved payload and the explicit stop action. Existing finite approvals remain supported for backward compatibility.
