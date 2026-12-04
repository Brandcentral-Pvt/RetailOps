# R19: clean Tasks experience

## Implementation

The existing staged switch VITE_TASKS_CLEAN_WORKSPACE=true activates the R19 experience. No production flags or database data change in this phase. Older routes remain until R20 retirement.

My Tasks opens the scoped worklist first. Review Queue starts in the REVIEW bucket. Operations Center uses the current server-authorized role and portfolio. Task Reports starts with current per-workflow aggregates, not an invented historical trend. The shared R14 endpoint still supplies workload, action queue, profile health, paging and export. No unscoped or client-side permission expansion is introduced. Request sequence and AbortController prevent obsolete filter results from being presented as current; permission failure clears private data. Principal/seller/grant changes remount the clean workspace.

All ten specialist workflow screens use the shared task UI components where applicable. Wide tables get pinned identity columns and horizontal scrolling; right action pinning is relaxed on phones. Write drawers preserve unresolved command receipts and block accidental dismissal. Seller selection uses the paged clean directory across all specialist assignment forms, including Buy Box mapped-seller restrictions and report configuration. Performance reporting reuses the shared report date-range selector. Schedules use the shared components and keep the original stop request available even when its response is uncertain.

Template Studio separates the saved-version list from the fourteen-profile catalogue. It links reviewed versions to the matching specialist manager workflow. Publication remains a separate server-authorized specialist step. Recurrence uses approved schedules rather than a draft cadence; clean authoring exposes the currently supported explicit assignment and MANUAL execution contract. Calendar selection uses real paged calendar records, and employee search uses paged directory results. Historical versions retain their previous policy and identity.

## Acceptance

The dedicated R19 GitHub Actions workflow builds the clean flag variant, checks fourteen exact specialist routes against the server registry, and exercises desktop/mobile worklists, server filters, review mode, export, permission loss, disabled-workspace behavior, template catalogue, remote seller paging and uncertain schedule stop replay. Browser tests mock HTTP data and do not establish live SQL or marketplace-provider readiness. The existing default-mode regression suites remain separate.

Remaining limitations: no physical legacy removal here; specialist-specific forms and evidence contracts are retained, including existing structured JSON/CSV entry points and some bounded initial template/person lists. The new reports summary is a current operational snapshot only. No historical trend endpoint or Amazon verification adapter is added in this UI phase. Before deployment, verify the complete clean build, browser checks, real roles/seller portfolios and applicable specialist workflows in the target environment. Do not enable the clean release merely because a mocked test passes.
