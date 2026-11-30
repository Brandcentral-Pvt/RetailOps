# Sellers Phase 3: management workspace

## Scope and baseline

This phase starts from the Phase 2 merge, `c94d8bb32a9eaf85597af02dde56d697fb4809dc` (PR #328). The user confirmed that Phase 2 was merged and deployed. Phase 3 rebuilds the existing Sellers page and its inspection/editing workflows around the Phase 2 authorized read engine.

The work covers the responsive page, one authoritative filter set, contextual actions, seller profile inspection, validated Add/Edit forms and a paginated catalog dialog. Seller onboarding pipelines remain Phase 4. Cross-module business intelligence and any derived seller health score remain Phase 5. Provider recovery and synchronization orchestration remain Phase 6.

## Workspace structure

The overview contains the Seller Management heading, access scope context, permitted primary actions and six aggregate cards. Counts still come from the single full-population Phase 2 statistics response. Active and Paused cards are keyboard-operable status shortcuts with a visible pressed state; they are not trend measurements.

The filter panel has search, status, marketplace and account manager controls, explicit labels, removable chips, reset and refresh. There is one status value. Sorting, page size and filter changes retain the Phase 2 server request orchestration and immediate page reset.

The seller directory is the primary working surface. Seller identity stays pinned on the left, with catalog size, manager ownership, marketplace, recorded sync time and status in readable columns. The actions column stays pinned on larger screens; on narrow screens it scrolls within the table so pinned content cannot cover every other column. Table scrolling is local to the panel. Pagination remains outside that scroll region.

The secondary Landscape follows the directory and reuses the same statistics response. It shows marketplace distribution, catalog counts and the database-clock freshness buckets. Missing values and failed reads remain distinct from successful zero counts. Recorded timestamps and configured integration flags do not assert current connection health.

The unimplemented seller CSV onboarding button is removed from the active workflow. Existing catalog imports remain available to users with their separate import permission.

## Seller inspection and editing

Opening a seller loads a dedicated details drawer from the existing scoped `GET /api/sellers/:id?limit=1` contract. Only the seller profile is rendered; embedded product rows are discarded. Reads are aborted and identity-checked on close, seller change, retry and unmount. Authorization invalidation closes the drawer immediately and rejects late responses.

The drawer displays identity, catalog counts, account managers, returned contact fields, recorded timestamps and safe configuration flags. Available actions are determined by their individual permissions. A seller viewer does not automatically receive catalog, edit or synchronization controls.

Add/Edit uses ordinary allowlisted fields only. Name and email validation match backend requirements. Marketplace and external identity are immutable while editing. Credentials are never read into or copied out of the form. Server errors preserve the draft. A pending save prevents repeat submission, cancellation, mask dismissal and Escape dismissal.

Manager options have explicit loading/error/retry states. An options failure cannot wipe an assignment. Unchanged assignments are omitted from edit requests, permitting safe ordinary profile edits while the assignment control is unavailable. Changes to assignments are sent only after successful option loading and explicit user editing.

Pause/resume and global restart actions require a contextual confirmation. Tracked confirmations are destroyed when authorization changes or the page unmounts. The backend remains authoritative for every mutation.

## Catalog workflow and pagination correction

The catalog dialog has a bounded scrolling body and persistent header/footer. Each page replaces the previous page. Search and status changes reset the page, cancel the old read and hide rows belonging to the former query. Selection applies only to the current page and clears when its scope changes. The former unbounded 5,000-record selection request is removed.

Catalog viewing, management, imports and synchronization use `asinmanager_view`, `asinmanager_manage`, `asinmanager_import` and `scraping_manage` separately. Paused sellers cannot initiate catalog changes or sync. Existing permanent deletion remains restricted by the backend's existing admin rule, and the UI mirrors that rule. Product inspection retains stored images, pricing, ranks, ratings, reviews, bullets and marketplace navigation, with missing values shown explicitly.

Writes report real pending and failure states. Failed product edits retain their inputs. Bulk status changes use four concurrent requests, stop scheduling after unmount and report partial failures. The UI does not invent a percentage for a synchronous request.

The existing seller catalog endpoint returned its unfiltered raw count in `pagination.total`, even when a search matched only one product. This produced empty pages. The correction is limited to requests with a seller path parameter:

- Validate positive integer page and limit before acquiring a database pool.
- Accept pages up to 1,000,000 and requested limits up to 100,000, with an effective maximum of 200 rows.
- Use the filtered count to clamp the page and calculate its offset and page count.
- Append the immutable ASIN ID as a stable sort tie-breaker.
- Return the unfiltered seller count separately as `catalogTotal`.
- Return complete page 1 metadata for an empty scope or successful empty search.

The global catalog route retains its existing response semantics. No schema migration, environment variable or new endpoint is introduced.

## Verification

The `Sellers Workspace Regression` workflow keeps the Phase 1 and Phase 2 contract and disposable SQL suites and adds controller regressions plus real-page browser coverage.

Local verification during implementation:

- Production frontend build passed.
- Targeted ESLint passed for changed Sellers components, page and browser fixtures/specifications.
- All 22 native tests passed with zero skips: the 12 existing contracts, 7 tests executing the real catalog controller through a dependency-stubbed SQL transport and 3 recorded-timestamp tests.
- Recorded timestamp checks run in UTC, India and US process timezones and cover invalid values, leap days and year boundaries. Table, profile and catalog views preserve the same database business-clock fields.
- The native catalog cases verify invalid-input rejection before pool acquisition, effective limits, filtered versus raw totals, page clamping, offsets, stable sort ties, authoritative seller path identity and unchanged global behavior.

Browser checks mount the real application, including AppLayout, Sidebar, GlobalHeader, route containers and providers, against controlled HTTP/socket inputs. They cover expanded and collapsed desktop navigation, short desktop and phone viewports, complete statistics and filter panels, reachable pagination and overview, pinned identity, filter consistency, detail errors and authorization changes, form validation and failed/pending saves, manager assignment protection, paginated catalog search, read-only permissions and paused seller restrictions. Screenshots are retained in the workflow artifact for visual review.

```sh
node --test backend/testUtils/sellersPhase1.contract.node.cjs backend/testUtils/sellersPhase2.contract.node.cjs backend/testUtils/sellersPhase3.catalog.node.cjs src/services/__tests__/sellerPresentation.test.mjs
npm run build
npx playwright test tests/sellers-phase2.spec.js tests/sellers-phase3.spec.js
```

Use the PR's current head checks and artifact review for final browser/SQL verification. Local Chromium remains unavailable because the workspace denies its required socket syscall; browser passes must come from the actual CI execution, not test discovery.

## Production layout correction

The first Phase 3 release exposed a vertical layout defect inside the production shell. Its fixed viewport height and nested flex route containers assigned the seller workspace only the available screen height. The workspace used a zero flex basis and allowed its panels to shrink. Because the overview, filter and directory panels hide overflow at their rounded edges, their statistics, controls and pagination could be rendered but clipped. The original test fixture allowed its simplified shell to grow and therefore missed this interaction.

The correction sizes the workspace from its content and prevents its direct sections from shrinking. The existing route container remains responsible for scrolling through the full page; the directory keeps its bounded internal table scroll. No global application sizing rule or backend contract changes are needed.

The browser fixture now mounts the production App and imports styles in the same order as the main entry. It checks vertical content bounds and scroll reachability, rather than treating the presence of DOM text as proof of visibility. The screenshot-sized regression temporarily restores the legacy flex rules, verifies and captures the clipping, removes the override and verifies the corrected layout in the same browser session.

The existing Inventory Bulk Import dialog reached from seller actions also uses a standard dialog shell with a viewport-bounded container and an independently scrolling body. Its tabs and import API behavior are retained. Pending imports prevent duplicate submissions and dismissal, while keyboard focus, Escape handling and focus restoration follow the standard modal behavior. Short desktop and phone checks cover the import dialog alongside the seller workspace.

This correction follows the merged Phase 3 release in PR #330. Deploy its frontend build after merging the correction PR. The correction does not change backend code, migrations, environment variables or dependencies.

## Release and rollback

Deploy the backend and frontend from the same Phase 3 revision so the catalog pager receives corrected filtered counts. Preserve migrations 110 and 111 from the previous phases. There are no new database migrations or application environment variables.

After deployment, verify a restricted seller viewer and an authorized manager, seller form saves, filtered catalog page counts, narrow-screen horizontal scrolling and access revocation. Record the deployed commit separately from CI status. Roll back backend and frontend together to the Phase 2 release if needed; existing migrations and stored history remain intact.
