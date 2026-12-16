# ASIN Manager AM1: catalog access and ownership

Base: main at 651d1ba (PR 506). This release follows the Phase 0 assessment and does not replace the workspace UI.

## Authorization and compatibility

- The shared catalog predicate resolves effective seller assignments, explicit seller selection, marketplace grants and marketplace aliases. Unassigned users return no rows. Explicit unauthorized seller selections return 403 rather than widening to all assigned sellers.
- List, raw counts, stats, search, brands, filters, parent data, parent children, tags, tag templates, table-service requests and immediate/queued catalog exports use this boundary. Route caching for catalog metadata is removed rather than serving results with stale grants.
- Record-history, trend, detail and image endpoints require a catalog-record scope check. Repair requires both catalog management and scraping management.
- Individual and bulk create, update, delete, tags, week-history and LQS mutations use serializable transactions with locked seller/record checks and a fresh effective account, role, permission and seller assignment check. Protected seller-pause records are rejected. Mixed unauthorized writes fail the entire batch. Duplicate IDs are deduplicated; selection is bounded at 500.
- Missing LQS selection is rejected instead of silently recalculating the entire catalog. Catalog statuses are allowlisted and numeric zero is preserved.
- The deprecated raw ingestion HTTP route returns 410; use the selected-seller catalog importer or the authorized scraper. The older tag file alias invokes the existing scoped, transactional import handler. The old process-local repair start is replaced with eligible-only durable Playwright admission; provider execution still rechecks authorization.
- System-wide auto-tag and predefined-tag mutations require unrestricted global access. The ASIN table API now requires catalog-view permission; its AI preview caller propagates the authenticated context.
- Parent groups are seller-qualified; parent IDs are display identities, not mutable catalog IDs. Child fetches explicitly pass that seller and stale child responses are ignored after scope changes.

## Financial ownership and exports

GMS owner qualification uses the full catalog, not a filtered portfolio. Explicit seller facts cannot leak into another seller's rows. A NULL-owner fact is attributed only if the normalized code has one unambiguous catalog owner. A deterministic canonical catalog ID prevents duplicate catalog records from multiplying the same fact. Monthly maps are keyed by internal record ID; parent aggregates are keyed by seller and parent. Ambiguous ownerless facts are deliberately withheld.

Queued ASIN exports record an admission snapshot of seller IDs and normalized marketplaces. The background job refreshes the account and scope, and the download rechecks scope. Old ASIN exports that predate this receipt must be generated again. Explicit mixed seller/record requests are denied; the request cannot silently expand to a larger selection.

## Verification and remaining gates

- Local seller-workspace native contracts: 132 passing.
- Local frontend seller presentation/admission contracts: 29 passing.
- Production frontend build: passed.
- Added native authorization/transaction contract tests and a disposable SQL Server owner-isolation fixture to Sellers Workspace Regression CI. The fixture seeds shared ASINs, duplicate catalog rows, explicit and ambiguous ownerless GMS facts, and distinct marketplaces.
- SQL Server and production/browser acceptance are not executable in the local workspace; CI must verify SQL and browser checks before merge.
- Existing catalog import routes retain the Phase 4 transactional importer, not a new importer. Exact mutation-versus-permission-revocation races for those pre-existing imports and provider execution, production-scale query plans, full parent/filter/pagination parity, and richer UI action workflows require further acceptance and follow-on work. No deployment is performed here.
