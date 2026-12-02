# Tasks rebuild R3: Template Studio and reviewed workbook imports

Date: 2 December 2026.

R3 implements the Template Studio and source intake phase of the [approved master plan](TASKS_REBUILD_MASTER_PLAN.md), based on merged R2 commit `740499674d1b374057652d7346de1385efb73b15`. It makes canonical draft preparation usable in production while keeping canonical publication, scheduling and task execution unavailable. Existing task identities, history, shared OOS behavior and earlier workflows remain in place.

## Delivered behavior

The existing `/tasks/templates` destination now opens the new Studio. All fourteen reviewed workflow profiles appear in one library, with separate source codes and the two explicit `DLY-0012` variants. The page provides profile search, source-priority filtering, a paginated latest-version library and workbook intake. Creating a draft remains an explicit action.

The editor has eight guided sections:

1. Identity and workspace.
2. Activities and branches.
3. Data sources.
4. Assignments and handoffs.
5. Cadence and deadlines.
6. Evidence and completion.
7. Review and escalation.
8. Validation and version history.

Forms write the existing R2 data contracts. Activities have stable keys, typed outputs, prerequisites and optional alternative groups. People are selected from current active directory entries with effective task capabilities; workbook owner labels do not select people. Portfolio eligibility must still be checked when actual work is admitted in R4. Calendars, sources and routing queues remain explicit reviewed references, not fabricated integrations.

The editor preserves null policy values, separates priority from deadlines, and reports the specific unresolved policy decisions. Saving a definition does not start work. Every current profile still reports `publicationReady=false` and `executionReady=false`. No canonical executable renderer is installed in this phase, so Studio identifies the missing workspace and offers no simulated executable preview or publication command. The older generic renderer is not presented as a canonical workflow implementation.

The UI uses the shared application shell, existing five Tasks navigation destinations, shared buttons and inputs, Lucide icons and a neutral responsive layout. The implementation adds no component framework or runtime dependency.

## Routes and historical compatibility

| URL | Behavior |
| --- | --- |
| `/tasks/templates` | Canonical profile and draft library. |
| `/tasks/templates?new=1&profile=PROFILE_KEY` | A new unsaved draft for an explicit registered profile. |
| `/tasks/templates?import=1` | Workbook review and draft import, only when its schema is available. |
| `/tasks/templates/:id?version=VERSION_ID` | Exact saved version, dispatched using its persisted contract format. |
| `/tasks/templates?taskSystem=existing` | Earlier non-versioned template compatibility. |
| `/tasks/templates?taskSystem=versioned` | Earlier replacement template library and editor. |

The server identity resolver checks the selected version, not only the template binding. An adopted template may have an older published replacement version and a newer canonical draft. Both bookmarks retain their correct reader. A version query cannot turn a non-versioned legacy template into a canonical editor, and a version from another template is rejected.

Identity resolution remains a read-only, currently authorized operation when Studio authoring is disabled. Old mutation APIs retain the R2 canonical-contract rejection, and R2 SQL publication, activation and admission guards remain installed.

## Workbook fidelity and boundaries

The original source is `BC_Daily_Ops_14_Master(Trainer).xlsx`, sheet `Daily Operations Master`, SHA-256 `fbf1dd7f5e74fc07c158912da1dfde91325eaf0ce7e4031d675bcd2ff441a444`. The original file was checked locally against the new reader: 92 populated rows, 13 source task IDs and 14 profiles. The F42:F43 merge retains the continuation's original blank F43 cell, its resolved F42 title and its separate G43 instructions.

The source workbook contains saved filtering and hidden rows. Those settings do not hide facts from import review. All populated source rows and all twenty-six A:Z columns are retained, with an explicit notice when hiding or filtering is present. Benign bounded printer settings and local filter/print-range metadata are ignored; they never become task configuration.

The intake accepts the reviewed workbook format with all fourteen known code/title groups and thirteen source codes. A later workbook may add or remove SOP rows within these profiles, subject to bounded row and content limits. Those changes appear in the source diff. The original 92-row count is an audit fact about the supplied file, not a rule that prevents deliberate SOP revisions.

Source review separates four things:

- Exact workbook fields and their row/column references.
- Source prose excerpts, including timing, alternatives, backup paths and owner hints.
- Advisory suggestions that have not been applied.
- Unresolved authored policy and typed activity mapping.

An imported draft starts with the source name, its exact P1-P4 priority and file/sheet/row provenance. All policy sections remain null and activities remain empty until someone authors their typed outcomes. Converting every SOP line into a mandatory text response would invent execution rules, so the importer retains the full source ledger instead. Source labels such as BM, blank owner cells, the DLY prefix, examples, prose time targets and backup instructions do not become assignments or schedules.

The two `DLY-0012` reports resolve through the exact reviewed code/title crosswalk or an explicit administrator mapping from the displayed source group to its profile. Fuzzy matching, title substrings and encounter order never choose a variant. Unknown or renamed report labels remain uncommittable until mapped and re-reviewed. Audited `WORKBOOK` aliases are immutable after import.

## Preview, commit and re-import

Preview parses the uploaded file without persisting it. It returns the file hash, normalized source facts, current target identities and revisions, per-profile source changes and a preview hash. The browser retains the selected file and reuploads those exact bytes for commit. A raw ZIP or XML file is never stored in the database.

The source comparison shows at most eighty changes per profile, with excerpts around changes in long fields. Studio displays the full change count and explicitly discloses these limits. The complete uploaded values and earlier immutable source history remain available for review.

A commit requires an authenticated administrator, `requestId`, `expectedRevision=0`, the reviewed `previewHash`, the same file and the same explicit mappings. It recomputes the source and current target plan inside a serializable transaction. A stale target revision, changed source file or changed mapping requires a fresh preview. An application lock serializes competing whole-workbook imports.

Each profile has a semantic source-content hash. The hash includes exact cell content and merged continuation meaning while excluding the global workbook hash and physical row positions. Reordering profile groups or changing another profile does not manufacture changes in every definition.

| Re-import outcome | Result |
| --- | --- |
| Source content has never been imported under the audited identity | Create an inactive canonical draft and its immutable source snapshot. |
| The same profile source content already exists | Reuse its original saved version and source binding. Preserve any later authored edits and report that they exist. |
| A profile's SOP, source field or row set changed | Create a new draft version under the same audited template identity. Keep prior versions and source snapshots unchanged. |
| The same request is retried after an uncertain response | Reauthorize the current actor and runtime state, then return the original receipt. No duplicate versions are written. |
| The same request ID is reused with another actor or payload | Reject the conflict. |

All fourteen outcomes, newly needed templates and versions, audited aliases, source snapshots, import metadata, audit events and the command receipt commit atomically. A receipt-persistence failure rolls the entire import back. The import creates no task instance, occurrence, notification, external request or scheduler cursor.

An unchanged profile keeps its original version provenance. The new immutable import record still records the newly uploaded file hash and current row spans, even when that profile reuses an earlier version. This preserves both the version's original source and the later import's exact review history.

Source provenance cannot be edited in place on a saved draft. An authored new version with the same complete provenance can read its immutable origin snapshot within that template and profile, without creating another source snapshot or replacing the original. A different source requires a new import or new draft.

## Current authority and client failure handling

All Studio metadata and import operations require a current active global `tasks_manage` administrator. The service resolves account setup/password state, role activity and effective permission overrides within the database transaction. Token claims alone are insufficient. Current authorization and R1 durable controls precede receipt replay.

Draft updates use the selected version's revision. A conflict retains the unsaved local definition and lets the user inspect the latest saved revision, explicitly adopt it, or save the local edits as a new version. An uncertain network/server outcome retains the exact command and request identity; editing and another mutation stay locked until the retry resolves. Workbook import follows the same rule with its retained file and preview hash.

Confirmed 401/403 responses clear private definitions, imported source facts, people options and unconfirmed commands from the screen. Late responses cannot navigate an unmounted editor back into view. Shell navigation, browser Back and page unload protect unsaved drafts and uncertain commands. The protection uses the existing BrowserRouter rather than replacing the application router.

Uploads are bounded to 2 MiB, eighty ZIP entries, 8 MiB total expanded data, 256 worksheet rows including the header, 26 columns and 8,192 characters per cell. The reader validates ZIP structure, local entries, checksums, declared sizes, compression ratios, XML depth and node counts. It rejects formulas, macros, external relationships, embedded executable objects, unsupported sheets/parts, XML entities, malformed archives and recognized credential material. Source text is rendered as text and is never evaluated as SQL, HTML, JavaScript or a fetch request.

## Additive migration and feature gates

Migration `122_tasks_workbook_import.js` adds:

- `PemsTaskWorkbookImports`, containing immutable normalized source data, manifest, file and preview hashes, actor and timestamp.
- `PemsTaskVersionSourceSnapshots`, binding an immutable source snapshot and source-content hash to the exact existing template/version/profile identity.
- Foreign keys, unique source-content bindings, provenance checks, immutable-row triggers and R1 write-fence triggers.

It does not change published definition bytes, existing task lifecycle rows or runtime control mode. Migration reruns recreate required guards idempotently. Runtime startup checks the new write guards when their tables exist. Fully absent migration122 leaves manual draft preparation available; partially installed tables, a missing receipt or disabled/misattached guards fail closed before ordinary canonical commands as well as import commands.

| Setting or control | R3 meaning |
| --- | --- |
| `TASKS_TEMPLATE_STUDIO_ENABLED` | Canonical draft authoring and workbook governance. Enabled by default; literal `false` pauses Studio operations. Safe to use in production after the required migrations. |
| `TASKS_CANONICAL_CORE_ENABLED` | The unchanged staging-only R2 runtime primitives. Production remains hard disabled regardless of this value. |
| R1 `OPEN` | Draft metadata can be written; SQL still blocks canonical activation and task admission. |
| R1 `DRAINING` | Draft metadata can still be written. Admission remains paused by R1 and canonical admission remains blocked by R2. |
| R1 `RETIRED` | New writes and mutation receipt replay are rejected. Historical reads remain possible under current access. |

The example environment keeps the runtime primitive flag false and documents the separate Studio flag. This PR does not change any deployed environment value, durable control row, scheduler or live worker.

## Verification and release evidence

The dedicated `Tasks Rebuild R3` workflow runs parser and authenticated route cases, a disposable real SQL Server2022 integration harness through the actual `mssql` driver, frontend contract tests, a production build and Playwright in the real application shell. Browser screenshots and failure traces are retained as workflow artifacts. The SQL job verifies schema reruns, atomic import/replay, concurrency, edited-draft retention, source changes, history identity, current-access revocation, source immutability and disabled/missing guard behavior.

Browser cases cover all fourteen library profiles, named policy controls, typed draft saving, explicit validation, source review, uncertain save/import retry, stale revisions, authorization loss, unsaved navigation, deep links and the actual shell at 390, 768, 1024, 1366 and 1920 pixels. Historical template browser cases remain in the existing consolidation workflow with explicit historical destinations.

Local parser checks, route checks and the production build passed. The original source file also passed the reader directly. A local SQL skip is not database evidence. The local Chromium launcher lacks its executable and the network download was unavailable; the PR's browser job and its artifacts are the browser evidence.

Repository-wide lint and TypeScript checking have existing failures outside this change, including dashboard chart types, orchestration hooks and older scraper/UI files. R3 uses targeted checks for changed frontend files plus the build and behavioral suites. These pre-existing failures are reported rather than hidden by changing their rules or broadening this phase into unrelated cleanup.

The separate legacy `.github/workflows/ci.yml` also fails before creating jobs on both the merged R2 base and R3. The file is unchanged in this PR; its unquoted expression inside an inline YAML mapping fails parsing. This existing workflow failure is distinct from the twelve PR regression workflows, including the dedicated R3 checks.

The PR's final workflow results are the merge evidence. After merge, deployment should run the additive migrations, verify the enabled and correctly attached guards, and open `/tasks/templates` as an authorized administrator. Preview the source, review its unresolved policy and import it only when requested. No workbook import happens during migration or startup. A rollback keeps the new source/history tables intact and can pause Studio authoring with its independent flag.

R4 is the next phase: the new My Day/task frame, real assignment and calendar scheduling, typed execution, evidence, accountable handoffs, independent review/rework and a usable management-request profile. R3 does not satisfy those execution acceptance gates.
