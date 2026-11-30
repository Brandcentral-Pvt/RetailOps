# ASIN Manager: Phase 0 assessment

## Decision and evidence boundary

The next module is ASIN Manager. Its first release should close seller-access, financial-ownership and catalog-lifecycle gaps. The present risks include unauthorized reads and writes, financial totals combining other sellers' facts, reactivation of protected catalog records, and older synchronization paths outside the durable execution contract.

Audited commit: `4c7e1f0a7a7baba22dbcfca221f021f54e0858c5` (`4c7e1f0`). This is an assessment of repository source, route registrations, SQL construction, frontend callers, and existing test assertions. No local SQL, browser, provider, staging, or production execution was performed for this audit. Reproduction scenarios below are source-supported cases to turn into tests, not claims of observed production incidents. References are relative to the repository and line numbers refer to the audited commit.

The cited ASIN controller, routes, tag controllers, raw parser, and legacy repair runner are unchanged from the pre-Phase-6 baseline `b42095e`. Their defects are inherited. The legacy synchronization callers are inherited integration leftovers, not regressions introduced by the new job stores.

Seller Phase 6 PR #348 already handles selected-sync admission and socket-caller compatibility, including canonical selected Amazon batches and truthful handling of admission results. That work must not be duplicated in this backlog. Rebase this assessment against the final merged Phase 6 commit before implementation.

## Foundations to reuse

- **Phase 4 imports:** `backend/controllers/bulkUploadController.js`, `backend/services/catalogImportSecurity.js`, and `catalogFileReader.js` provide selected-seller authorization, marketplace checks, bounded files, explicit row targeting, validated values, transactions, and committed receipts. `backend/routes/bulkRoutes.js:26` and `:32` expose the hardened catalog and tag paths. Route older aliases through these implementations.
- **Phase 6 execution:** `backend/services/playwrightScraperRunner.js`, `scraperJobStore.js`, `sellerLiveSyncStore.js`, and their existing ledgers provide durable admission, recovery, cancellation, lease fencing, terminal reconciliation, and sanitized status. `sellerSyncExecutionAccess.js:25`, `assertSyncExecutionAccess`, supplies fresh actor and seller checks. Use it for synchronization; catalog-only writes need equivalent current authorization for their own permission, not a new scraping permission requirement.
- **Seller security:** `sellerSecurity.js`, `adsCanonicalScope.js`, and `middleware/sellerSyncAccess.js` already express assignment and marketplace rules. Extend a common catalog boundary instead of copying hand-written role lists into more handlers.
- **GMS ownership:** `backend/services/gmsAnalyticsPageService.js:137` and `backend/utils/gmsPhase1.js` contain owner-qualified mapping and ambiguity handling. ASIN enrichment should use the same policy in the first release so financial facts cannot cross seller boundaries.

## Prioritized verified defects

### P1: Alternate routes bypass seller and marketplace access

`asinController.fullExport` at `backend/controllers/asinController.js:3126` never uses the caller's scope. Its ownership predicate comes only from optional client `sellerId` at `:3135`; omitting `limit` also removes `TOP` at `:3144`. A manager assigned Seller A with export permission can request all sellers or explicitly request Seller B. The route at `asinRoutes.js:90` supplies authentication and export permission only.

The same boundary is missing from several auxiliary operations. `getParentChildren` filters only `ParentAsin` at `asinController.js:3474`. `tagsHistoryController.getTagsHistory` checks only record existence at `:61`, then returns operator email at `:109`. `tagController.updateAsinTags` writes by ID at `:110`; `bulkUpdateTags` likewise accepts supplied IDs. `updateWeekHistory` checks only existence at `asinController.js:1980`, while `bulkUpdateWeekHistory` trusts each supplied ID at `:2290`. `recalculateLqs` accepts explicit IDs without seller authorization at `:2193`.

Reproduction fixture: a caller has the relevant feature permission and assignment only to A, while a known catalog ID or parent code belongs to B. Each endpoint must reject the foreign target before disclosing data or changing it. Mixed authorized and unauthorized batches require an explicit atomic policy, not silent partial targeting. The main list also treats marketplace as an optional client filter at `asinController.js:252`, rather than enforcing the marketplace grants in `sellerSecurity.assertMarket`.

### P1: Legacy ingestion and ordinary writes can violate lifecycle ownership

`POST /api/asins/upload-raw` has catalog-manage permission but no seller guard (`asinRoutes.js:86`). `uploadRawAsins` forwards the client seller directly to `AsinDataParser` at `asinController.js:2349`. The parser generates `Status: 'Active'` at `asinDataParser.js:351`, includes it in the update list at `:452`, and merges it into existing rows at `:462`. An Archived or seller-pause-owned record can therefore be reactivated.

The older tag CSV route is another bypass. `tagController.bulkUpdateTagsCSV` makes seller ID optional at `:138`, initially selects by ASIN code alone at `:175`, and takes the first match at `:186`. An explicit seller ID is not authorized. A shared ASIN can update the wrong seller despite the separate Phase 4 tag importer already solving this case.

Direct CRUD guards run before the write transaction. `updateAsin` later updates by ID alone at `asinController.js:1495`, allowing a pause or reassignment to intervene. Nonempty status strings are accepted without an enum at `:1470`; numeric zeroes become null at `:1475`. `bulkUpdateAsins` reports requested ID count at `:2172`, not affected rows. Fresh access, lifecycle rules, and truthful receipts belong inside the mutation boundary.

### P1: Repair and implicit provider work bypass durable execution

`repairIncompleteAsins` imports `services/scraperRunner.js` at `asinController.js:1770`. That older runner uses a process-local Map at `scraperRunner.js:12`, excludes only `Status='Paused'` at `:27`, updates by ID alone at `:111`, deletes its status at `:134`, and emits `COMPLETED` at `:139` even when failures occurred. Its route requires catalog management, not `scraping_manage` (`asinRoutes.js:65`).

Catalog creation and status edits also call `syncSellerAsinsToOctoparse` without actor context at `asinController.js:1434`, `:1530`, and `:2164`. The service uses another process-local lock at `marketDataSyncService.js:1694`. Catalog management must not silently authorize provider work. Preserve any required synchronization intent through explicit authorized admission, and retain a documented repair-selection contract when replacing the old runner.

### P1: Financial enrichment ignores seller ownership

`getAsins` computes TotalOrders using ASIN code alone at `asinController.js:500`. Monthly orders at `:564` and revenue at `:576` also omit `GmsDailyPerformance.SellerId`. Parent joins at `:3320` and `:3372` repeat the problem. Two sellers sharing a product code can receive combined totals; multiple matching catalog owners can also multiply facts. This affects authorized rows even when the outer catalog query is scoped correctly. Legacy ownerless facts need explicit ambiguity handling, not arbitrary attribution.

### P2: Filters, parents, selection, and exports describe different work

The global list deliberately reports raw catalog size as filtered pagination total (`asinController.js:446`), while validation, the 200-row cap, and immutable-ID sort ties apply only to the seller path (`:151`, `:161`, `:480`). List Buy Box filtering derives ownership from seller fields at `:270`; export filters the stored flag at `:2575`. `exportData` silently expands a wholly unauthorized explicit seller selection to all assigned sellers at `:2477`.

These ASIN export handlers are independently exposed APIs. The current modal uses `exportApi.startExport` (`src/components/asins/ExportAsinModal.jsx:398`). Extend access and predicate coverage to that export-job transport rather than assuming it shares either handler; this audit does not establish its backend authorization behavior.

Frontend findings at the audited commit confirm related workflow failures:

- `AsinManagerPage.loadParentData` at `src/pages/AsinManagerPage.jsx:778` omits marketplace and applied filters; its effect at `:877` depends only on view mode. The backend ignores the submitted seller ID at `getParentView`, `asinController.js:3268`. `useParentChildren.js:93` caches by parent string without seller or access generation.
- Parent summaries set `_id` to the parent code at `AsinManagerPage.jsx:791`, yet remain selectable at `:762` and expose row mutation actions at `:3730`. They are not persisted catalog IDs. The Phase 6 sync helper rejects these inputs; other actions still need correction.
- Selection persists across page and seller changes, while BulkTagsModal receives only current-page intersections at `:4099` and export receives the complete selected-ID set at `:4086`. Equal selection and row counts are incorrectly treated as membership equality at `:769`.
- Empty-selection LQS confirms the current view at `:917`, but `api.js:844` sends only `{ids:[]}` and the backend processes the full accessible catalog at `asinController.js:2199`. `handleBulkPriceDispute` calls nonexistent `asinApi.bulkUpdate` at `AsinManagerPage.jsx:637`. Add-catalog success uses input count at `:1193` despite the backend returning created and skipped counts.
- Export receives applied filters but omits the separate marketplace state at `:4059`; `src/components/asins/ExportAsinModal.jsx:381` does not submit marketplace. `src/hooks/useAsinData.js:47` retains same-scope statistics after refresh, and a failed stats request can be replaced by current-page length labeled as all ASINs at `AsinManagerPage.jsx:1152`.

## Bounded first release: access and lifecycle

Cover all catalog read and mutation entrypoints, including legacy aliases, exports, parent children, tags/history, week history, LQS, and global auto-tags. Apply current assignment and marketplace checks consistently. Keep whole-catalog maintenance restricted to unrestricted operators unless a scoped operation is defined.

Owner-qualify financial enrichment in this release too. An authorized outer catalog row must not disclose another seller's GMS facts. Use the existing canonical ownership policy, and withhold ambiguous ownerless facts instead of attributing them arbitrarily. This is part of the access boundary, not a later analytics enhancement.

Consolidate legacy imports into Phase 4 paths. Add transactional access and lifecycle checks to ordinary mutations, validate supported statuses and values, preserve pause provenance, and derive receipts from committed effects. Cut repair and implicit provider work over to authorized Phase 6 execution. Do not rebuild queues or add providers.

Limit UI changes to safe action boundaries: permission-aligned controls, explicit operation scope, prevention of synthetic parent IDs in mutations, and reliable handling of denied or partial results. No broad layout or density redesign belongs in this release. Empty selection must not silently mean an unexpectedly larger write.

## Subsequent correctness gate

Before broader UI work, extend the first release's ownership boundary into one effective seller/marketplace/filter contract for list, metadata, parents, children, analytics, selection, and exports. Keep filtered matches, whole-scope totals, and page counts distinct. Bound pagination and exports, use stable ID ties, and show unavailable statistics honestly.

Define parent identity separately from mutable child identity. Scope changes must clear incompatible expansions and cached children and ignore late responses from the old scope. Choose an explicit selection policy, preferably page-local initially, and make counts, confirmations, submitted IDs, and receipts agree. Repair the price-dispute transport and preserve legitimate zeroes. Export scope must match the visible selection without broadening invalid targets. This gate is a testable contract correction, not an open-ended redesign.

## Acceptance cases and existing coverage

**Native contracts:** Exercise every route family with assigned, unassigned, marketplace-restricted, and unrestricted callers. Verify foreign IDs, mixed batches, missing sellers, malformed statuses, zero values, and oversized selections before side effects. Check that aliases invoke hardened imports; empty selections require explicit intent; provider admission requires the proper grant; response counts come from committed receipts.

**Disposable SQL:** Seed two sellers sharing ASIN and parent codes, with distinct GMS facts and tag history. Assert isolation for reads, exports, tags, history, LQS, and imports. Prove unique financial-fact attribution, no parent multiplication, and conservative handling of ambiguous legacy owners in the first release. Coordinate pause and reassignment between initial admission and commit. Preserve Archived, Inactive, and SellerPauseOwned state; roll back earlier writes after a later failure; reject zero-affected writes as success. Reuse Phase 6 fake-provider fixtures for repair restart, stale ownership, cancellation, and permission loss. The later correctness gate must additionally prove stable pagination and matching list/export predicates.

**Browser:** Require visible canonical rows before asserting workflows. Test viewer versus management controls, foreign-access failures, import receipts, synthetic parent action prevention, scope changes during child loading, selection across pages/views, zero-value edits, and exports in Ajio and Amazon scopes. Verify useful error states and action reachability at 390px. Keep existing sticky-column and toolbar layout coverage.

`backend/testUtils/sellersPhase3.catalog.node.cjs:156` intentionally preserves the global raw-total and unstable-sort contract; change that assertion only when the correctness gate changes the contract, while retaining seller-path guarantees. Preserve `sellersPhase4.catalog.contract.node.cjs` and `sellersPhase4.import.sql.node.cjs` ownership, rollback, archive, and zero-price coverage. Preserve Phase 6 lease and selected-sync compatibility tests rather than duplicating them.

Repair `tests/asin-manager-toolbar.spec.js:85`: its nested list mock disagrees with the raw `.asins` response consumed by `useAsinData`, so layout assertions can pass with an empty grid. Remove obsolete control expectations and add a dedicated workflow gate. `tests/asin-manager-sticky-columns.spec.js` supplies useful nonempty-grid visual checks, but does not establish backend access or workflow correctness. This assessment does not claim any proposed acceptance case has already passed.

## Source snapshot

These links preserve the audited source even after implementation changes its line numbers.

| Area | Source at the audited commit |
| --- | --- |
| Catalog endpoints and SQL | [Routes](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/backend/routes/asinRoutes.js), [controller](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/backend/controllers/asinController.js) |
| Tag operations and history | [Tag controller](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/backend/controllers/tagController.js), [history controller](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/backend/controllers/tagsHistoryController.js) |
| Legacy ingestion and repair | [Raw parser](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/backend/services/asinDataParser.js), [repair runner](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/backend/services/scraperRunner.js) |
| Catalog UI and scoped reads | [Workspace](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/src/pages/AsinManagerPage.jsx), [catalog hook](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/src/hooks/useAsinData.js), [child hook](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/src/hooks/useParentChildren.js) |
| Export UI and browser baseline | [Export modal](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/src/components/asins/ExportAsinModal.jsx), [toolbar tests](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/tests/asin-manager-toolbar.spec.js), [sticky tests](https://github.com/Brandcentral-Pvt/RetailOps/blob/4c7e1f0a7a7baba22dbcfca221f021f54e0858c5/tests/asin-manager-sticky-columns.spec.js) |
