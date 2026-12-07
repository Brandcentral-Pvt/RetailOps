# R37: Rulesets connected to canonical task automation

## Operator flow

Open Rulesets and select **Automatic task rules** (or /rule-sets?view=task-automation).
This view reads the same approved schedules and occurrence history as Tasks > Schedules.
There is one task admission worker, one occurrence identity, and no second task writer.

1. Choose Create task rule.
2. Select the exact published reusable task template. Drafts and one-time custom versions are not offered.
3. Name the rule and select its supported condition.
4. Select the assigned seller portfolio (or the internal team for a team template). Current employee and supervisor candidates are loaded from the same routing API as Create Task. A unique pair is auto-selected; ambiguity requires selection. A portfolio must share an eligible worker and supervisor.
5. Review the run time, cadence and date range. The initial suggestion is 30 days from tomorrow in the approved calendar, daily except PO work (Monday/Thursday). Default missed-run policy is SKIP and admission grace is 60 minutes, bounded by the actual due time. These are proposed settings, not a commitment from the workbook. Listing/management recurring work should only be approved when there is an actual recurring responsibility.
6. Complete any genuine workflow-specific inputs (report accounts/destinations, management deliverables) and preview.
7. Activate task rule. Each approved future occurrence is evaluated by the existing R18 dispatcher and calls the actual specialist assignment service. Open rule history to inspect linked task IDs, deferred conditions, missed/blocked runs and the stop action.

## Supported conditions

- SCHEDULED: create work on the approved calendar occurrence. Specialist validation remains authoritative.
- NO_OPEN_TASK: create only when no open canonical task of this profile overlaps the selected seller/team scope. If any selected seller overlaps existing open work, defer the entire occurrence with OPEN_WORK_ALREADY_ASSIGNED; do not claim a completed task or verified recovery.
- OPEN_OOS: only available for the OOS recovery profile. Reuse R34's existing open/uncovered incident query and scoped narrowing; defer with NO_NEW_OPEN_OOS_INCIDENTS when there are no new incidents. Inventory data absence is not proof of recovery.

These are scheduled conditions, not immediate after-sync event triggers. Arbitrary ASIN predicates, arbitrary SQL, and automatic migration of existing ASIN rules are not supported. Buy Box monitoring can use its published scheduled workflow; this release does not assert a reliable new loss-detection predicate or use a hardcoded merchant as verified evidence. The legacy ASIN rules page and engine remain separate; existing legacy admission guards are not bypassed.

## Authorization and durable state

New named rules add optional taskRule.name and taskRule.trigger to the existing immutable schedule configuration and preview hash. Historical configurations without taskRule retain their existing hash and behavior. Creating and dispatching named rules require current global task administration and both rules_view and rules_manage. Current worker, supervisor, portfolio, runtime epoch and calendar/version integrity are checked at dispatch. The published specialist still owns completion and review. Existing schedule stop controls remain usable for authorized task administrators to stop future work without modifying history.

The existing unique template/employee/local-date slot identity prevents duplicate schedules across versions. A new scope/date overlap check also blocks overlapping named rule and ordinary plan enrollments across template IDs or assignees for the same workflow and seller/team. Previously stopped/closed slot dates remain reserved. The rule and schedule views are not separate enrollment stores. Renew by approving a non-overlapping date range after the original horizon ends (maximum 90 days). Do not stop and silently recreate overlapping dates. The rule creator's revocation blocks future named-rule dispatch; restoring permissions does not replay blocked historical slots.

ASP named rules require approved currently effective Accounting Central price baselines on the exact published version and the existing 200-item limit. Performance schedules check permissions from the pinned optional Ads/targets policy. Other specialist data remains subject to its own source contracts. External raw report import and trusted live provider verification are separate work.

## Deployment

No new tables, environment flags, or worker process are introduced. Verify the exact-head R18 policy tests, SQL R4 recurrence and scope tests, Rulesets and clean workspace browser tests. The existing task runtime must be OPEN and the R18 recurrence worker enabled; the old AUTOMATION_ENABLED switch is not the canonical scheduler control. Use the existing approved all-recurring readiness checks and PM2 primary worker. This change does not enroll rules or change production data. Existing schedules created by bootstrap are visible in the same view and need not be recreated.

Next phase: safe profile-specific rule conditions for fresh seller-qualified Buy Box signals, pricing discrepancies, sales/rating thresholds and uploaded external sources; explicit catalog/item filtering and duplicate incident handling; review and migrate legacy rules one by one without enabling legacy task writers.
