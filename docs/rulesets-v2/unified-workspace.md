# RS14: One Rulesets workspace and legacy-module retirement

## Scope

The canonical Rulesets V2 interface is the only interactive Rulesets management surface at **/rule-sets**. A persistent directory appears beside a unified detail panel on desktop and above it on mobile.

**Directory:** Server-side search and status filters apply before paging and are constrained by the caller's current rule, source, marketplace, and task permissions. It reports the actual filtered total, highlights the selected rule, and preserves the directory while editing or inspecting another rule.

**Rule operations:** Choosing a saved rule displays its published/draft version, current conditions, live preview control, employee assignment evidence, task operations, automatic trigger controls, run history, and immutable change history together. Jump controls scroll within the current panel; they never open a separate module. Editing and creating a rule use the same work panel while leaving the directory visible. Navigation away from an edited form requires a discard confirmation.

**Unified task rules:** Create task rule opens the same editor with employee tasks selected. A rule may cover all assigned Amazon India seller accounts, group matching brands by the current seller employee and reviewing supervisor, or select a fixed seller set. Seller ownership and task assignment remain fully enforced by the existing server.

## Old module retirement

The legacy ASIN rules grid, old rules builder and separate task automation page are no longer mounted. Their stale URL entry points redirect to the canonical workspace. Old ASIN rule records and their execution history **are not deleted**. Authorized rule managers can access historical inventory via **Legacy archive** within the unified screen. The existing V2 compare/review/migration safeguards stay available; they do not activate any old writer.

The old \`/api/rulesets\` endpoints, including legacy create/update/delete/preview/execute/toggle/bulk execution, return HTTP 410 after permission checks. All current writes use \`/api/rulesets-v2\`. This is intentional fail-closed behavior for stale browser clients and external callers. The retired backend engine is kept solely for historical PEMS references and compatibility reads until those historic records are fully reconciled, not as an active UI or scheduling surface. No database tables are dropped.

The dashboard Rulesets card reads V2 lifecycle data. It does not invent daily run totals from old rules. ASIN Manager now opens the canonical Rulesets workspace rather than claiming that a selected-ASIN legacy bulk run can still create tasks.

## Safety and operator acceptance

* Run the dedicated Rulesets V2 SQL Server, browser and Tasks handoff checks. Verify rule list search, status filtering and pagination do not leak restricted rules.
* Open \`/rule-sets\` on desktop and mobile. A saved rule should display its overview, preview, automation, runs and change history together without legacy tabs or a separate builder.
* Confirm **Create rule** and **Create task rule** use the same work panel, including approval/preview/assignments, and that an unsaved edit requires confirmation before switching rules.
* Confirm old \`/rule-sets/new\` links open the canonical builder; old \`/rule-sets/:id\` deep links open the archived legacy record when the viewer is authorized.
* Confirm all old \`/api/rulesets\` handlers fail closed with HTTP 410 for authorized callers, and unauthorized callers still receive normal RBAC denials.
* Publish/activate/run and approve/stop automation with authorized test accounts. The server's existing revision, task routing, trigger-generation and replay protections remain intact.
* Deployment does not modify V2 rule versions, old history, task records, approvals, or dispatcher flags. Do not enable automatic dispatch merely because the UI has changed.

## Follow-on

Rulesets data sources and supported actions remain the canonical contract. Historical legacy actions without V2 equivalents are not silently migrated, simulated, or relabeled as working. New conditions, providers or workflow actions require separate backend contracts and regression coverage.

## RS14 directory enhancement

The same workspace now displays actionable, permission-filtered inventory totals for all rules, active rules, paused rules, drafts and rules needing publication. The totals represent the complete authorized inventory, not the current page or the active search. Needs publication includes new drafts and unpublished edits to existing rules.

The directory supports data-source and action filtering, sorting by update time, name or creation time, and clearing filters without leaving the workspace. Source/action classification is based on the published definition where one exists, otherwise the draft. Search checks both names; the directory shows the published name and pending draft version when they differ. Counts and rows use the same SQL visibility predicate before filters and paging. No new database tables, permissions, worker actions or automation flags are introduced.

Regression coverage checks that restricted source/action definitions cannot appear through inventory counts, that filters and sort are validated server-side, and that the summary and secondary filters work together.
