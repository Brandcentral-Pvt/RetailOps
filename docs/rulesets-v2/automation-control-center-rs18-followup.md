# RS18 follow-up: Automation Control Center

This builds on the existing RS18 operational closure and unified workspace, without a second scheduler, rule engine, page route or legacy writer.

## Operator functionality

- The existing Automation overview is now an Automation Control Center inside the same Rulesets canvas. The directory remains visible.
- Portfolio counts and paginated search are calculated after the existing server-side authorization predicate. Active and paused describe rule lifecycle; scheduled/post-sync describe approved current trigger kinds; running and failed describe the latest visible run of the current publication; due means an approved rule has a pending attempt whose eligibility time has arrived. Counts overlap. Search filters rows, not portfolio totals. No metric claims lifetime totals or provider recovery.
- The table shows the effective next pending attempt (including persisted backoff), cadence, calendar-local configured time, any historical finite end date, latest run status and created/reused task impact.
- Pause and activate use the existing revision-checked lifecycle commands with an explicit confirmation and stable request ID for uncertain outcomes. Stop uses the current authorized trigger generation; the existing server reauthorizes and fences old workers. No automatic retry of an uncertain stop. Activating a rule does not reapprove automatic execution; operators review the trigger in the existing rule detail. No blind bulk mutations.
- Inspect latest run opens its exact saved run via the existing authorized detail/read endpoints. Inspect and retry continue to use the original run/occurrence contracts, not a newly generated run. No automatic replay, assignment override or permission expansion.
- Continuous schedules remain unchanged; no end date is added. Historical finite schedules must be explicitly reviewed/reapproved to remove their end date.

## Release gates

Run the Rulesets V2 regression (real SQL and browser), main CI and the previous Phase 6 release canary. New acceptance tests exercise scoped search, invalid search, schedule/post-sync/stopped/due counts, historic finite versus continuous schedules, failure filtering, confirmed controls, original run navigation and management permission denial.

Verify the live approved cohort, queue lag and workspace p95 under representative traffic before broader activation. Do not enable dispatch or run fixtures on production. Existing source, template, current seller employee, supervisor, receipt, lease and approval protections remain unchanged. This PR adds no schema migration or environment flag. Production acceptance is not inferred from the existence of the code or tests.
