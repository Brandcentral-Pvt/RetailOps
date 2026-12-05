# R29: canonical-only Tasks UI

## Scope
The application previously kept six historical route entrypoints behind a build flag, a conditional shell and stylesheet, alternative shared component behavior and a single API client containing old operational methods. The flag is no longer a deployment option. All task pages resolve to the rebuilt workspace, specialist workflows, schedules, and read-only history. Current application theme and current seller and user scope remain authoritative.

A production build now checks the actual Vite module graph, including dynamically loaded components and CSS. Only explicitly reviewed task UI source paths are admitted; unknown paths fail the build and must be reviewed before they are added. The build emits task-ui-inventory.json. Historical operational pages, renderers, stylesheet, and API client cannot enter the app bundle.

Current task endpoints use /api/tasks-workspace. Authorized historical archive and OOS reconciliation endpoints are deliberate exceptions; these preserve business records and are not an old UI fallback. Historical client methods are separated for isolated source fixtures. No database tables, evidence, archived records or migrations are removed and no permission checks are relaxed.

## Verification and outstanding work
This is a draft, not a production certification. The current GitHub snapshot reported #405 open and main b9fafd2 when this independently based change began. Reconcile after #405 lands. Run the native boundary test, a normal build without any Tasks flag, the clean browser acceptance suite, every specialist task workflow, and RBAC/API integration tests. The old-UI browser suites and specialist mock paths may require conversion to the rebuilt contract; they must not be disabled to claim acceptance. The historical implementation source is retained for isolated test/retention audit, not as a live route. Physically deleting it requires completing test migration and dependency/retention verification. No independent visual certification of every component or live environment is claimed.
