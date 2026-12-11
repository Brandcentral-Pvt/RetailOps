# R33: one-time workflow bootstrap

Run this only as the authorized production deployment operator, after the R33 commit is deployed. The script calls the same database-backed template, publication and recurring-admission services as the application. It does not write business tables directly, change permissions, replace seller assignments, enable provider certification, send messages or make marketplace changes.

## 1. Prerequisites

Use the existing backend environment and a real global Tasks administrator ID for audit attribution. Apply pending migrations normally. Check and enable the reviewed recurring configuration using the existing R30 utility.

```bash
cd /var/www/retail-ops/backend
node scripts/tasksWorkspaceConfig.js inspect all-recurring
node scripts/tasksWorkspaceConfig.js enable all-recurring
```

Run the exact PM2 reload command printed by that utility and verify readiness. Review pending jobs/schedules rather than bypassing any activation blockers. Evidence scanning, runtime OPEN, the canonical schema and all specialist flags must be available. If the company has no approved calendar, create one with the actual working days, hours and holidays in Tasks before bootstrap.

## 2. Generate the reviewed configuration

```bash
node scripts/bootstrapTasks.js init /tmp/retailops-tasks.json ADMIN_USER_ID
```

If there is exactly one existing approved calendar it is selected. If multiple exist, the command prints their IDs; repeat with the selected calendar ID as the fourth argument.

The config contains all 14 profiles, the actual active authorized Amazon India seller IDs for report configuration, suggested work windows derived from the approved calendar, and a proposed 30-day enrollment starting the next local day. Existing unique historical report-account and destination references are proposed for review, never treated as verified marketplace proof. The config file is private and is not overwritten if it already exists.

Review the file. The suggested durations, schedules, response targets, source ages and escalation settings are operational choices, not values inferred from the workbook's blank TAT/SLA columns. ASP tax basis (INCLUSIVE or EXCLUSIVE) and unit basis (EACH or PACK), PO tax/unit basis and partial acceptance/invoice policy, and actual advertising account references/destinations must be approved. Existing published templates use their saved specialist policies instead. PO ISK3 and Monday/Thursday checkpoints, DF 13:30 download cutoff and 50-label limit, ASP INR 5 tolerance, and the approximate top-ASIN 80% cohort come from the bundled source SOP. No price, wallet balance, seller ownership, proof or actual marketplace event is fabricated.

The default cadence is daily monitoring/reporting, twice-weekly PO work on Monday and Thursday, and on-demand management and manual/bulk listing work. Managers may explicitly approve a recurring cadence for these last three profiles when appropriate. Change the scope to selected sellers rather than all Amazon India sellers if necessary. The scheduler supports up to 90 local days and at most 20 sellers per employee/template occurrence. Overlapping work windows and ambiguous owner/supervisor pairs block the affected plans.

## 3. Dry run and apply

```bash
node scripts/bootstrapTasks.js plan /tmp/retailops-tasks.json
node scripts/bootstrapTasks.js apply /tmp/retailops-tasks.json PLAN_HASH
```

The first command is read-only. Review its template proposals, policy choices, seller groupings, dates, existing plans and blockers. Copy the exact reported planHash into the second command. A changed plan must be reviewed again. A plan with blockers returns exit code 2 and cannot be applied unless the operator deliberately supplies `--allow-partial`. Partial mode saves only validated draft settings and publishes/enrolls only independently valid profiles and schedules; results report skipped/failed steps. A failure after a successful service commit does not roll that prior commit back. Re-plan before retrying.

Master import is invoked only when a canonical profile is missing; the existing import service may prepare additional source-linked draft versions for profiles that have not been reconciled to the master. Existing source records and earlier/published versions are preserved. Existing latest reusable published versions are used when no master import is needed; existing configured draft values are retained and incompatible settings are surfaced. If master activities are all optional, a system-authored final work-result activity is added rather than requiring every alternate SOP method. The original source activities remain intact.

The existing scheduler creates future tasks at each approved working occurrence and rechecks current manager authorization, seller ownership, independent supervisor permissions, seller scope, version, runtime epoch and calendar revision. The script does not start an additional worker. Confirm the primary PM2 dispatcher is healthy, inspect the Schedules page and verify generated My Tasks and Review Queue records. For a longer horizon create a new approved plan after the prior horizon ends; do not replay missed dates.

Deterministic receipts, the script's application lock, existing SQL guards and schedule slot uniqueness protect repeat applications. An existing overlapping schedule is reported instead of being replaced. The application lock serializes copies of this script, not all interactive schedule commands; canonical database constraints remain the final enforcement.

## Release limitations

This is an initialization and scheduling tool, not an integration installer. Buy Box and OOS live recovery require approved provider adapters; other external actions and evidence still depend on real data and permissions. The script never claims automatic external recovery, actual source coverage, successful task execution, or production certification merely because a template was published. CI and authenticated production smoke tests are required before general enrollment.