# R27 Task performance and productivity analytics

## Product scope
A read-only Task performance tab in each canonical Tasks workspace. It uses the R14 authorization and portfolio materialization path, with an additional bounded occurrence date filter and current assignment checks. No separate task store, new permission grant, duplicated workflow, or new database table is introduced.

- IST inclusive date range, default 30 days, maximum 92 days; 5,000 unique task occurrence ceiling. Narrow range or workflow if exceeded. Cohort is canonical ReplacementOccurrenceUtc, evaluated with current scope and current status, not a historical as-of snapshot.
- Workload, assigned tasks, open, overdue, pending review, work returned, cancelled, sealed submissions, actual human approval, on-time latest submission, average matched review turnaround and first-pass approval. Missing or unmatched evidence stays unmeasured; approval status is not proof of independent acceptance or marketplace recovery.
- Breakdowns by workflow, current assignee, seller or explicit internal team; daily occurrence summary. Multi-seller groups are not additive. Seller-scoped work is not silently assigned to a team.
- Management-only server-authorized CSV; unique overall total and all grouped rows, with formula neutralization. No individual task titles, evidence, provider secrets, notes, report content or financial values are exported.
- Current employee sees only assigned, fully authorized tasks; reviewers only their own independently assigned review tasks with current direct supervision and current whole-portfolio ownership. Internal work requires the existing team binding and applicable membership. Global management requires tasks_manage and applies current seller/market access. No trust in browser-provided user identity.
- R4-R13 immutable submission and decision records supply timing. R7 uses its task-level immutable audit transition because it may review zero exception rows. Unmatched or absent receipts are visible as missing coverage, not invented dates.
- No feature flag beyond the existing TASKS_R14_OPERATIONS_ENABLED operational access gate. New canonical routes /api/tasks-workspace/r27/overview and /export are covered by the endpoint inventory.

## Acceptance and release
Run the R27 native policy tests, R17 route matrix, R14 SQL Server fixture and R21 clean workspace acceptance. This initial feature PR is not a certification of the live deployment. Main still has the independent R26.4 clean-install migration 020 foreign-key failure, lint backlog and live deployment configuration blockers. Do not bypass CI or enable production deployment until those release gates are resolved.

The panel clears prior filter results while reloading, revalidates on visibility and at a one-minute interval, and aborts stale export/read requests. The clean browser fixture exercises all three roles, date/group filters, manager export and access revocation. The SQL fixture also creates actual R5 and R7 sealed receipts, including a zero-exception ASP decision, and verifies measured review time without disclosing submission identifiers.
