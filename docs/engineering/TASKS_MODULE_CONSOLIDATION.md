# Tasks module consolidation

Base: Phase 4 merge `c903c9d84473c14b7ecddf3c4d57610e13f821fc`.

## User-facing destinations

| Destination | Responsibility | Historical URL behavior |
| --- | --- | --- |
| `/tasks/my-day` | Assigned employee work and the pinned task-specific execution view | `/tasks/workspace` redirects here, preserving task identity and selecting template workflows. |
| `/tasks/templates` and `/:id` | Template library, Studio, published versions, and compatible existing definitions | `/pems/templates` and `/:id` preserve identity, filters, and anchors. |
| `/tasks/operations` | Team monitoring and compatible existing task creation/execution | A single route renders OperationsCenterPage; the duplicate route and unused placeholder are removed. |
| `/tasks/reviews` | Authorized review destination and sealed submission inspection | `/pems/reviews` selects existing reviews; replacement IDs never enter earlier review mutation paths. |
| `/tasks/reports` | Template execution summaries plus existing overview and detailed analytics | `/tasks/dashboard`, `/tasks/analytics` and their PEMS aliases select the corresponding existing report. |

The sidebar and local Tasks navigation use the same permission-aware section definitions. Review navigation and direct access require `tasks_view` and `tasks_approve`. The Tasks root selects the manager, reviewer, or employee destination from capabilities.

## Template and task compatibility

The server determines a template's generation from stored version records. Lists and details expose `isReplacement` and the latest version identity; the Studio version list can be restricted to one template. Query parameters select a screen, never a template generation or an authorization decision.

When Studio is enabled, the existing template page opens the version library and has one primary New template action. Existing templates retain their compatible editor, clone, retirement, and run behavior in a clearly labeled section. A versioned template opens its exact version in Studio. Published definitions remain immutable and new versions preserve the template identity. Earlier template mutation and task creation paths reject any versioned identity, including drafts, while holding the same template lock as Studio. Reads use private, uncached responses so publication cannot leave stale editor/version selection.

The feature gate still selects the available workflow during rollout. Existing installations without the version table retain their previous library behavior. Active old tasks and OOS work are preserved; no data is converted or deleted. Explicit unavailable template-workflow links show that state instead of falling through to another task handler. Historical task links, query filters and browser navigation are preserved. Switching workflow generations drops task IDs and create commands that belong to the other handler.

## Scoped oversight and sealed evidence

Read-only oversight endpoints support operations, reviews, and reports. Managers need current `tasks_view` and `tasks_manage`; reviewers need current `tasks_view`, `tasks_approve`, explicit assignment, and independence from the executor. Lists, counts, details, item pages and downloads use the same whole-portfolio seller and marketplace predicate. Partial access revocation removes the entire mixed-portfolio task. User, role, and effective permissions are re-resolved inside a serializable transaction.

Reviewers inspect immutable submitted outputs and evidence. Buy Box item pages use the sealed observation/action references, including suspected reason, disposition, note and linked evidence. New provider observations cannot rewrite what was submitted. Evidence downloads validate task ownership, sealed references, content hashes, and current authorization. Historical attachments not cited by the submission are not exposed to reviewers.

Legacy task reports and dashboard feeds exclude replacement records, which are counted through the complete-portfolio oversight service. Existing report API methods now forward filters; analytics errors display an error and retry rather than success-shaped zero results. Employee submission, human acceptance, and marketplace recovery remain separate concepts.

## Validation

The consolidation workflow runs syntax and native contracts, affected backend route/unit tests, the extended disposable SQL Server integration suite, frontend routing/API tests, a production build, and three Playwright suites against the real App/router with synthetic authenticated API fixtures. Browser evidence is retained as a workflow artifact. The SQL fixture contains no production records or credentials.

Local native/backend checks and the build pass. Local browser execution is unavailable because the installed Chromium wrapper lacks its binary and the browser CDN rejects downloads in this environment. CI is the browser and real-SQL verification authority for this change; its actual results must be checked before review completion. Synthetic browser fixtures do not establish authenticated staging or real-provider readiness.

## Boundary with later rollout phases

This change consolidates pages and adds secure inspection. It does not implement Phase 5 reviewer decisions/rework synchronization or Phase 6 automatic verification/escalation. The API explicitly reports those capabilities unavailable. Foundation, execution and provider-capture production gates are unchanged. Reviewers cannot approve or reject replacement records through older controls. No provider requests, schedules, marketplace mutations, production database changes, automatic migrations, merge, or deployment are part of this change.

Complete legacy retirement remains subject to the Phase 7 acceptance contract: parity for each migrated template, history reconciliation, real-provider/staging verification, and rollback readiness. Existing legacy work retains its compatible handler until that condition is met.
