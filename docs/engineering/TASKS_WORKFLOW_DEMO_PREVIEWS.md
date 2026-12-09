# Task workflow demo work areas

## Access
Open Tasks / Operations Center / Workflows and select **Preview work area** on an authorized workflow card. Each specialist workspace also exposes preview links before a task is opened. Shared routes expose their exact profile variants separately. The back link returns to `/tasks/operations?view=workflows`.

## Scope
All fourteen canonical profiles have distinct synthetic work-area examples. The preview uses the existing task-detail visual vocabulary and shared task table. It demonstrates workflow-specific records, status counts, search, filters, record inspection, sample action/evidence, and independent-review expectations. It is an illustrative read-only preview, not the live specialist task renderer or a simulated provider connection.

- Demo identifiers are not real ASINs, seller IDs, order IDs or task IDs. Financial figures and evidence are invented.
- No task, evidence, rule, assignment, report, order, case or marketplace request is created by the preview. The live workspace is not mounted while a valid demo route is open.
- The existing workflow directory is server scoped. Direct preview URLs additionally respect current client task and source permissions and exact workspace/profile identity. Mixed preview/live task query parameters and ambiguous preview keys fail closed. Actual live task access continues to be authorized by the existing backend.
- Data and interactions are browser-local, with no persisted demo records and no background polling initiated by the demo. The fixture module is lazy-loaded only for previews. A disabled live workflow can still be explored as a demo; this does not imply release readiness.
- Opening the real workspace uses the existing permission-checked route. No production task services or database schema are changed.

## Validation
Native tests compare all profile keys, routes, priorities and ordinary source permissions with the canonical backend registry and validate every fixture row. Browser tests cover all fourteen exact variants, directory navigation, local filtering and inspection, invalid or restricted direct URLs, disabled workspace previews, and absence of specialist requests or task mutations in demo mode. Run `npm run test:tasks-consolidation` and the existing Tasks R19 clean UI acceptance workflow before merging.
