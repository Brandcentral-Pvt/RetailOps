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
Migration 149 adds separate rule, immutable version, audit and command receipt tables. Every write requires current global rules management and catalog access, exact seller portfolio and optimistic revision. Create at revision zero; save appends a new immutable draft; publish pauses the rule; activate explicitly approves the latest published version; pause stops future eligibility. Saving an active rule leaves the previously published version intact. No execution dispatcher exists yet, and every lifecycle response returns executionEnabled=false. No legacy data is changed. The new list, detail, version and audit endpoints are administrator-only; delegated seller-scoped management is deferred until explicit scoped listing and ownership policies are implemented.

Deployment: the existing startup migration runner applies 149. Verify the dedicated Rulesets v2 regression workflow against SQL Server, then inspect the schema receipt and API responses. No new environment flags required.
