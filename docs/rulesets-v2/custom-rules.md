# RS15 Custom Rules

Open **Rulesets > Create rule**. Choose the sellers and a data source, or open **Browse metrics** to search the current authorized backend registry. Choosing a metric from a different source changes the active data source; the previous source's draft remains in the editor until it is closed. Select thresholds and combine ALL/ANY conditions. Each saved rule uses a single source with its existing date and scope semantics.

## Actions

* Record matching products: existing immutable report receipts.
* Create employee tasks: existing approved task template, employee ownership and supervisor review. Optionally select **Also send an in-app alert to the run owner**.
* Send in-app alert: standalone action with no task admission. One durable notification per successful matching run, only to the authorized manual runner or the approved automatic-trigger owner. No notification for zero matches. Replaying a request uses its original result. The notification contains a generic message and link to the permission-checked rule, not seller data. The header Alerts filter displays the notification; reading from the database is authoritative. Live push, email, WhatsApp and arbitrary recipients are not part of this phase.

Preview never creates a task or sends an alert. Preview is limited to the first 500 eligible records; the UI states when more records may exist. The non-catalog adapter now receives exactly those catalog identities, avoiding out-of-sample evidence errors. Full execution continues through the existing canonical engine.

The source registry adds cost per click, cost per ad order, ordered and shipped revenue per unit, and period returns divided by shipped units (not cohort-based return rate). Each has current, prior and percent-change fields with the existing complete-period and positive-denominator rules.

Migration 156 extends the existing trusted action/incident check constraint to support SEND_ALERT; existing report and task definitions retain their hashes, incident links and approvals. The notification insert, action receipts, matched results, task writes and occurrence completion share one database transaction. No dispatcher setting is changed and no rules are activated by deployment.

The alert action is restricted to current Rulesets authorization and the same seller/source checks. Notifications for RulesetV2 are recipient-only in the existing global notification list/count endpoints. The rule link rechecks current permission.

## Acceptance

Run Rulesets v2 regression and main CI. Validate the numbered migration on a staging database and verify the existing Notifications schema supports the new reference type. Exercise report, task, alert and task-plus-alert, zero-match, replay and rollback cases. Confirm the intended employee/supervisor assignment and that an unauthorized user cannot access the linked evidence. Only then deploy. Cross-source joins, non-Amazon marketplace rules, arbitrary recipients and external notification channels need separate data/authorization contracts.
