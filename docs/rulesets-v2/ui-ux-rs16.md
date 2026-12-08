# RS16: Unified Rulesets operator experience

## Layout and navigation

- Use the available content width rather than the older fixed 1280px cap. A compact, full-row rule directory stays beside the editor on desktop and above it on narrow screens. Existing server-side filters, search, summary counts and pagination are preserved.
- Keep one primary Create rule entry point. The empty workspace has explicit report, employee-task and in-app alert starters, filtered by the current server schema and management grant. Each opens the same editor, with the relevant action preselected. Legacy URL compatibility remains.
- The directory and legacy archive have independent page indexes. Explicit mobile navigation focuses the work panel; background refreshes do not move focus.
- Discarding changes when starting another new rule resets the editor, even if the target URL is unchanged. A dirty browser tab receives the browser's native unload protection. The existing inline discard confirmation remains for workspace navigation.

## Builder

The builder keeps all four sections mounted in the same window. Start with the action, name, source and sellers; define the conditions; then configure the action-specific settings. Section shortcuts scroll within the form. The live summary displays selected source, seller scope, selected condition fields and the result of local structural validation. Local readiness does not certify server permission, data completeness, template eligibility or successful execution.

Metric browsing includes text and source filters; there is still one source per saved rule. Preview results automatically scroll into view. Save and preview controls share a compact footer; it is sticky only where screen width permits. The original rule payload, safe preview, immutable versioning, retry receipts and server validations remain unchanged.

## Rule operation

Show draft, published version and actual execution version together. Primary buttons reflect lifecycle state: publish an unpublished draft, activate a paused published rule, or run an active published rule. Confirmation requirements are unchanged. Automatic trigger labels are derived from the existing backend approval and planning state: not configured, stopped, dispatch disabled, approval required, planning needs review, calendar changed or trigger approved. An approved trigger is not presented as evidence that the worker has run.

The work panel continues to expose preview, automation, runs and change history together. Run and occurrence statuses are labelled consistently with the existing system.

## Release checks

No new API endpoint, migration, permission or scheduler configuration. No automatic activation or task or alert delivery during this UI-only deployment. Test the Rulesets regression workflow, main CI, responsive layouts, keyboard navigation, current authorization, draft reset, both rule creation paths, alert-only creation, metric browsing, and all existing publish/activate/run/stop flows. Verify layout and theme in a real browser before production release.
