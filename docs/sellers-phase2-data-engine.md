# Sellers Phase 2: data engine and performance

## Scope and Phase 1 baseline

This phase starts from the Phase 1 merge, `4a1208cf0a08c7b8eccb6bfe960bccb46c563d83` (PR #327). The five executable Phase 1 security contract tests pass against this implementation. A merged PR and unrelated successful workflows do not establish production deployment or SQL certification.

Phase 2 supplies a canonical read path, complete filtered population statistics, server sorting and pagination, efficient catalog counts, and cancellable requests. Page redesign belongs to Phase 3, onboarding and catalog workflow changes to Phase 4, cross-module business intelligence to Phase 5, and synchronization hardening to Phase 6.

## Read contract

`GET /api/sellers` and `GET /api/sellers/stats` require authenticated `seller_view`. Both use `sellerSecurity.parseFilters` and `bindScope`, including the existing assigned seller and marketplace policy. Marketplace aliases for Amazon normalize identically in access predicates, filters, sorting and aggregate groups. Stored identities are not rewritten.

Supported population filters are `status`, `marketplace`, `manager` and `search`. `Paused` and legacy `Inactive` both select sellers whose `IsActive` is false or null. Search matches seller name or external seller identifier, with literal SQL wildcard escaping. Manager filtering uses an `EXISTS` predicate on assignments, so multiple managers do not multiply seller or catalog counts.

List ordering accepts these exact `sortBy` values:

| Key | Meaning |
| --- | --- |
| `name` | Seller name; default |
| `marketplace` | Canonical marketplace identifier |
| `status` | Active then inactive for ascending order |
| `totalAsins` | Number of catalog records owned by the seller |
| `activeAsins` | Catalog records whose status is Active or Scraping |
| `lastScraped` | Seller LastScrapedAt |
| `createdAt` | Seller creation timestamp |

`sortOrder` must be `asc` or `desc`; the default is `asc`. An explicit allowlist supplies every SQL expression. The internal seller ID ascending is the final tie-breaker for every ordering. Missing timestamps sort last in either direction.

Pagination retains the Phase 1 limits: default 200, maximum effective limit 1,000. The page returns its effective `page`, `limit`, `total`, `totalPages`, `sortBy` and `sortOrder`. An out-of-range page is clamped to the last page, or page 1 for an empty population. The frontend uses the returned page and applies sorting before pagination through the API, with no local page comparator.

The stats endpoint preserves `totalStores`, `activeStores`, `pausedStores`, `totalAsins`, `activeAsins`, `marketplaces` and `activeToday`. It additionally returns:

- `marketplaceBreakdown`: complete groups containing marketplace, store counts, active and paused store counts, total ASINs and active ASINs.
- `freshness`: mutually exclusive `within24Hours`, `oneToSevenDays`, `olderThanSevenDays`, `neverSynced` and `futureDated` counts.
- `asOf`: one database business-clock reading used for all freshness boundaries, formatted as an ISO local datetime without a timezone suffix. This is not a UTC timestamp. The existing `dbo.GetEnvDate()` configuration remains authoritative.

The 24-hour bucket includes both endpoints up to `asOf`. The next bucket includes exactly seven days ago but excludes the first 24-hour bucket. Future timestamps never count as recently refreshed. Missing timestamps are distinct from old records. `activeToday` equals `within24Hours` and describes recorded seller sync timestamps, not sales activity or a guarantee of catalog health.

Missing marketplace values form an explicit `unknown` group and do not add to the known marketplace count. Unassigned ASINs do not belong to any seller and are excluded from these seller statistics. Catalog totals count persisted catalog rows, not globally distinct ASIN codes, because the same code can belong to different sellers.

Stats ignore list pagination and ordering when determining their population. All counts come from SQL; the frontend calculates only display proportions and the average count per store. It no longer fetches a 500-row Landscape sample.

## Query execution and indexes

The list materializes a narrow authorized seller population once in one SQL batch. Its total and page are derived from those IDs. Ordinary profile and timestamp sorts aggregate catalog counts only for the selected page. Catalog count sorts aggregate the full filtered population before selecting a page. Manager enrichment is a separate result set in the same batch and is restricted to page IDs.

Stats materialize the same authorized filter scope and group catalog rows once by seller. They return fixed-size totals and marketplace groups, rather than seller DTOs, credentials or contacts. The strip and Landscape share this single stats request.

Migration `111_seller_read_indexes.js` adds indexes only where equivalent enabled, unfiltered indexes with the required leading keys and covering columns are absent:

- Seller name and ID for ordinary ordering, covering scope and timestamp fields.
- Seller ID and user ID for manager enrichment.
- Seller ID covering ASIN status as a fallback for catalog counts. Existing compatible indexes from migration 008 are reused.

Migration 111 is additive and idempotent. It neither rewrites seller/catalog records nor removes existing indexes. A same-name index with an incompatible definition fails explicitly. It uses a transaction-scoped application lock to prevent overlapping migration attempts. Index creation can take schema locks; use the normal database rollout window.

These are query design and indexing improvements, not a claim of measured production latency. Substring search still requires evaluating matching names/identifiers. Global aggregate requests must still count the authorized catalog. Inventory ordering has more work than a profile-only sort. Separate list and stats HTTP requests may observe intervening committed writes; they do not promise a shared cross-request database snapshot.

## Request lifecycle and security

The page derives one effective population filter object for list and stats. Sort, page-size or filter changes reset pagination without issuing an obsolete old-page request. Old filter results are hidden immediately. Superseded list, stats, options and catalog-detail requests are aborted and guarded by request identity before updating React state.

Seller, ASIN and live-sync events refresh list and stats together. Event bursts are coalesced, with at most one event-driven refresh running and one follow-up queued. Seller mutations and catalog changes also refresh the aggregate population.

`access_profile_changed` aborts outstanding reads, clears rows, counts, manager options and open seller dialogs, then revalidates `/auth/me`. A changed authorization principal remounts the page with fresh state. A failed authorization refresh leaves the page blocked until an explicit retry succeeds.

List and stats handlers cancel active SQL requests on an aborted HTTP request or an uncompleted response connection closing. Cancellation cannot publish late results. Response listeners are removed after completion or error.

Every read retains `Cache-Control: private, no-store`; frontend fetches also use `cache: 'no-store'`. No Redis or process-local seller payload cache is introduced. SQL selects only known fields and the existing public DTO continues to restrict contacts and redact integration secrets and raw configuration. The legacy compatibility policy for roles without marketplace grants remains unchanged.

Request failures show unavailable/error states with retry controls. They do not become successful zero populations. A zero-result message is shown only after a successful aggregate response reporting no matching sellers.

## Verification

Run the dedicated `Sellers Phase 2 Data Engine` workflow. It runs both phases' contract and disposable SQL tests, a production frontend build, and focused Playwright tests of the real Sellers page with mocked HTTP and socket inputs.

```sh
node --test backend/testUtils/sellersPhase1.contract.node.cjs backend/testUtils/sellersPhase2.contract.node.cjs
npm run build
npx playwright test tests/sellers-phase2.spec.js
```

The SQL fixture uses a separate disposable localhost database and independently calculated expected data for 1,207 sellers. It covers all seven sort keys in both directions, duplicates across page boundaries, full population aggregation, marketplace aliases, manager fan-out, timestamp boundaries, scoped/empty access, escaped searches, clamped pages, stale-data avoidance, secret redaction, database error responses and index idempotence/equivalence.

```sh
ADS_SQL_SMOKE=1 ADS_TEST_SQL_PASSWORD='<disposable-local-password>' \
  node --test --test-concurrency=1 backend/testUtils/sellersPhase1.sql.node.cjs backend/testUtils/sellersPhase2.sql.node.cjs
```

`ADS_TEST_MSSQL_MODULE` can point to an isolated installed `mssql` module. These test variables are not new application configuration requirements. Tests must never point at production.

### Local verification on 30 November 2026

- All 12 Phase 1 and Phase 2 native contract tests passed, with no skips.
- Both SQL fixtures executed against an isolated SQL Server 2022 Developer instance: 15 passed, zero failed, zero skipped. Migration 111 idempotence and equivalent-index reuse passed against the database. The fixtures dropped their disposable databases and stopped the local server afterwards.
- The production frontend build passed. Targeted ESLint passed for the changed Sellers components/helper and browser test files. The shared `src/services/api.js` has nine existing lint violations; running the same check against the main-branch version confirms the same nine violations.
- Seven browser tests are defined and discovered by Playwright. Local browser execution failed before opening a page because the workspace denied Chromium's process-singleton socket syscall. They are not reported as passing; the dedicated GitHub browser job is a merge gate.

The SQL fixture also added 100,000 catalog records and tested 1,207 sellers with 101,812 authorized ASINs. Actual SQL Server `STATISTICS IO` diagnostics recorded:

| Operation | ASIN logical reads | Single-run duration |
| --- | ---: | ---: |
| Ordinary name-sorted page, 25 sellers | 126 | 265 ms |
| Full authorized stats | 1,304 | 57 ms |
| Inventory-sorted page, 25 sellers | 1,304 | 59 ms |

These synthetic development measurements verify the reduced catalog read work of ordinary pagination. They are not production benchmarks or latency guarantees, and the durations are not used as flaky test assertions. The SQL test exposed and verified a fix for the pre-existing closing-bracket LIKE-escaping defect in searches such as `%_[x]`.

Production migration 110, cache purge and credential review from Phase 1 remain separate deployment checks. Production performance and deployed-browser verification remain release checks.

### GitHub verification

The dedicated [Sellers Phase 2 workflow](https://github.com/Brandcentral-Pvt/RetailOps/actions/runs/46367131279) passed contracts, SQL and frontend checks on implementation commit `c3a8bbf84a7e886bc9a089d71e43f65f7b97b210`. Its Chromium job executed all seven browser tests successfully, including delayed responses, failed reads and authorization revocation.

The shared Ads/Dashboard workflow exposed a Dashboard test locator defect that also failed on [the Phase 1 commit](https://github.com/Brandcentral-Pvt/RetailOps/actions/runs/46364525545). The test tried to click the hidden accessibility option created by Ant Design's virtual select. The test-only repair clicks the rendered dropdown row and retains the selected seller request and reset assertions. Check the latest PR head's workflow results before merging.

## Rollout and rollback

1. Complete Sellers contracts, disposable SQL tests and browser checks on the PR's actual head commit.
2. Apply migrations through the existing migration runner. Migration 110 remains a prerequisite for Phase 1 lifecycle operations. Migration 111 supports the new read workload and does not change data semantics.
3. Deploy backend and frontend together. The new frontend requires the extended stats shape; older clients remain compatible with the preserved response fields. No new environment variables or feature flags are required.
4. Verify authorized and restricted accounts, all shared filters, server sort across pages, aggregate counts, failed reads and access changes in the deployed application. Measure query plans, logical reads and request duration against actual production data before making a production performance claim.
5. To roll back this phase, roll back backend and frontend together to the Phase 1 code. The additive read indexes may remain. Preserve Phase 1 migration 110 and pause provenance columns.
