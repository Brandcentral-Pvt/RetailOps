# Dashboard performance engineering (Phase 5)

## Changes
- The overview and product result sets reuse the GMS and Ads transactional revisions from migrations 096 and 108. Redis cache entries are principal/mode-specific and contain a fingerprint of effective seller scope, manager, dates and permissions. All access resolution remains before cache lookup. The cache never contains actions, tasks, alerts or authorization results.
- Cache lifetime: 120 seconds, maximum 1.5 MB per entry, at most one active entry per principal per report mode. A missing/disabled revision trigger, unavailable Redis or changing revision prevents reuse/publication. A manual refresh requests a cold financial read. Database calendar keys survive JSON serialization.
- Heavy dashboard financial, target and task SQL is admitted at a per-process concurrency limit; queue length and waiting are bounded. SQL cancellation is attempted on disconnect and after 35 seconds per query. The slot remains held until the driver settles. Catalog totals and per-seller distribution share a grouped query.
- Products, targets and operations activate on section proximity or staged idle timers (300/750/1200 ms). The financial overview remains eager. Realtime invalidations coalesce and no longer deliberately cancel an in-flight read. Hidden tabs stop periodic refresh; visible tabs revalidate stale keys. Financial read timestamps reflect actual cache age.
- Existing date-covering GMS and Ads indexes (097 and 107) are reused; no new schema changes or blind duplicate indexes.

## Configuration
Defaults require no new variables:
| Variable | Default | Purpose |
| --- | --- | --- |
| DASHBOARD_FINANCIAL_CACHE_ENABLED | true | Set false to bypass financial cache |
| DASHBOARD_SQL_CONCURRENCY | 4 | Heavy dashboard reads per backend process (1–16) |
| DASHBOARD_SQL_QUEUE_LIMIT | 16 | Waiting requests per backend process (0–100) |

Queue wait is 5 seconds. A full queue returns 429 and Retry-After: 5. Frontend does not automatically retry a 429 or timeout. Redis is the existing cache service; use distinct CACHE_PREFIX values for different environments. Revision triggers must remain enabled; after maintenance that bypasses triggers (including truncation or trigger-disabled imports), rotate both source revisions before re-enabling cache or temporarily disable it.

## Validation and deployment
- Run the existing Ads Phase 1 Foundation workflow. The SQL fixture seeds 5,000 products with 100k then 250k daily fact rows **per source**, validates GMS/Ads results and Pareto counts, and logs cold and cached overview latency and product latency. The fixture uses actual SQL Server and a JSON-round-trip cache double, not production Redis.
- Confirm migrations 096/097/107/108 and their indexes/triggers are present. Deploy frontend and backend together.
- Inspect backend `[dashboard financial read]` logs (mode, days, elapsedMs, cache status, active/queued) and HTTP responses. Check warm repeated ranges, seller/manager switches, date changes, source imports, missing data, cache-disabled fallback, and simultaneous import/report workload. Compare production cold/warm p50/p95 and SQL execution plans/logical reads before adjusting concurrency.
- SQL admission is per process, not a global cluster limit. Cross-request and cross-source transactional snapshot certification, actual Redis failover testing and production timing remain later hardening tasks. The observed revision is not a transaction snapshot. Live operational metadata remains freshly read, not part of the financial cache.
