# Dashboard Phase 6: operational intelligence

## What is assessed

The operational endpoint is independent of the historical financial date filter. It uses the database business clock and the authenticated, server-resolved seller scope. Only active sellers are assessed. It does not write alerts, acknowledge existing alerts, start jobs, modify assignments or create tasks.

| Signal | Evidence and interpretation |
| --- | --- |
| Source freshness | Latest observed GMS ordered-revenue date or configured Ads daily fact date with spend/sales populated. Lookback is 30 completed days plus today; coverage is the last seven completed reporting days. A lag greater than two calendar days is stale. No observation means unknown, not a failed import or zero sales. Ads context must match the configured marketplace and currency. |
| Catalog | Active/scraping catalog rows, recognized last-reported availability, and valid LastScrapedAt timestamps. Stale after 48 hours. OOS threshold: warning at 10%, critical at 25% of known availability rows. This is a row count, not a distinct ASIN or current stock guarantee. |
| Tasks | Current open, overdue and marked SLA-breached seller task instances. Completions over the 30-day lookback, on-time rate only among completed instances with due dates, and reworked completions. Brandless instances remain outside seller health. Requires tasks_view. |
| Synchronization | Most recent persisted seller detail within the lookback from LiveSyncSellerDetails and ScraperSellerDetails. Distinguish failed, partial, completed, running, skipped and unknown outcomes. No record is not success. Requires scraping_view. Octoparse remote status is separate; missing provider observation is unavailable, not idle. |
| Alerts | Unacknowledged recorded alerts tied to an assessed seller. No raw run error, JSON, secret or unrelated seller detail is returned. |

## Score and triage

Version: operations-v1. Score weights are recognized stock availability 40, catalog freshness 30, GMS observation days 15, Ads observation days 15. Stock and freshness require all active rows to have the relevant evidence. GMS and Ads components measure reporting-day observations, not financial profitability. Normalize only over known components; require at least 70 weight points. An unconfigured Ads context reduces the applicable weight to 85. A score is N/A when the evidence floor is not met. Critical/warning risks override a numeric score for triage; informational evidence gaps prevent an unqualified healthy label. Task and synchronization risk classifications are separate from the numeric score, so the score is not influenced by module access permissions. The weights, windows and thresholds are initial policy defaults, not empirically calibrated service commitments.

The risk queue is a deterministic live projection, not a durable incident store. Users can filter by severity, search, scope to a seller, or navigate to the evidence panel. No false promise of automated remediation.

## Deployment and verification

No new migrations or environment variables. Existing Asins.LastScrapedAt, GMS and canonical Ads fact tables, PemsTaskInstances, Alerts and the live/scraper tracking tables are required. The endpoint uses the Phase 5 shared SQL admission and cancellation controls, limits the active seller assessment to 1,000 sellers, and fails explicitly rather than truncating the population. The browser refreshes this independent snapshot periodically and invalidates it on relevant task, alert, seller and catalog events; stale data is revalidated on returning to the tab.

Run the existing Ads Phase 1 Foundation workflow for contract tests, SQL fixtures, authorization regressions and browser tests. After deployment, verify the database business clock, source applicability, real run history, actual role permissions, risk thresholds with operations owners and production request latency. Missing optional schema, real Redis failover and production cross-source snapshot consistency require separate production hardening verification.
