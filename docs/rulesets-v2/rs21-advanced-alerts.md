# RS21 - Advanced Rulesets alerts and notifications

## Scope

RS21 extends the existing Rulesets V2 engine rather than adding another scheduler. New standalone SEND_ALERT rules cover the full current active authorized Amazon India seller portfolio, including sellers that lack a task owner. All twelve individual and combined source contracts permit standalone alerts. The same source-level grants, date pins, condition evaluation, candidate-row capacity limit, immutable versioning, approved ongoing schedule, and run-result RBAC apply. Existing selected-seller alert approvals and historical configuration hashes remain unchanged. Publishing an edited version explicitly approves the wider scope. Existing report-only/manual task controls are unchanged.

## Alert policy

A new or edited alert configuration supports:
- Severity: INFO, WARNING or CRITICAL.
- Minimum matching product rows: 1 through 50,000. This is a threshold on the completed run, not the preview sample.
- Manager cooldown: 0 through 10,080 minutes. Zero permits one manager notification per matching committed run. The default in the editor is WARNING, one match and 60 minutes.
- Optional task team notifications on CREATE_TASK when the existing notifyOnMatch option is enabled. The manager notification goes to the authorized run actor; employee and supervisor recipients come exclusively from the exact new canonical task assignments. Group by recipient and role within the run, including when multiple tasks are created for that person. Manager suppression does not hide newly assigned tasks from their team. Reused tasks do not send new assignment notifications; supervisor assignment notices do not claim that the tasks have been submitted for review.

No arbitrary users, sellers, custom notification content or external channels are selected. Standalone alerts only notify the authorized runner or schedule approver; task-team alerts do not expose Rulesets access to employees. Native R18 recurring workflow notification configuration, delivery through email/WhatsApp/push, and new failure escalation policies are outside this increment. Existing task attention and recurring workflow monitoring remain unchanged.

## Atomic delivery and private inbox

Migration 160 introduces RulesV2AlertDeliveries, with immutable per-run/recipient/role outcomes and an indexed cooldown history. A manager delivery can be CREATED, NO_MATCH, BELOW_THRESHOLD or COOLDOWN. Cooldown is scoped to rule, published version and authorized runner, independent of dismissal. All new delivery rows and inbox notifications commit in the same fenced transaction as rule results and new task receipts. Suppression never prevents storing the matched products. Exact retry reuses the existing committed run. No pre-commit socket or external message is sent.

The Notification Center now shows severity, a direct exact-run link for manager alerts and existing My Day/review queue links for new task-team notifications. The authenticated unread endpoint is polled on mount, focus and every 60 seconds while visible. No cross-recipient inbox reads: this also fixes the older admin/operations-wide read and unrelated Seller notification visibility for brand managers. Personal inbox counts and read/delete operations have the same authenticated-recipient scope; managers review authorized operational history in Rulesets. Unaddressed or foreign socket notification payloads are ignored. Inbox text contains no seller name, ASIN, financial metric or protected rule name.

## Verification

25 focused checks passed against committed JS in V8, using mocked SQL recordsets and stubbed crypto/source-profile dependencies. Added Node policy/delivery/privacy tests, editor and deep-link tests, Playwright alert-builder/notification-center coverage and disposable SQL acceptance for an unowned seller in a combined all-seller alert, threshold, cooldown after inbox deletion, exact replay, team targets, rollback and the ongoing automatic schedule. The Automation overview and run history show committed delivery decisions. Full SQL Server, browser, repository CI and production workload verification remain release gates. Prior #483 Rulesets regression passed, but broader frontend lint, task-browser and other repository checks were not green.

## Deploy

Deploy matching backend/frontend code and apply migration 160 with the standard backend migration runner. Existing advanced alerts require that migration and its integrity guard; no new scheduler process, environment flag or task bootstrap is needed. Deployment does not activate any rule, send any notification or widen previous approvals. Before rollback to code unaware of advanced alert options or dynamic standalone alert scope, pause/stop and reconcile any new advanced alert approvals. Preserve their immutable history.
