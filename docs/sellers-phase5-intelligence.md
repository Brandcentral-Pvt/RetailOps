# Sellers Phase 5: seller intelligence

## Scope and baseline

This phase starts from merged Phase 4 PR #341, main commit `9b65899e035594160f75b4c5ce01ce1cf0bde8dc`. It adds a seller-specific intelligence workspace to the existing seller directory and profile. It reads existing GMS, canonical Ads, target, catalog and task records. Existing seller editing, onboarding and catalog workflows remain the entry points for their respective actions.

Provider job orchestration, durable synchronization, scheduling and recovery remain Phase 6. Reading intelligence does not start a provider job, modify a seller, create a task or persist a new health score.

## User experience

Open **Seller intelligence** from a seller's row actions or profile. The drawer has a fixed identity and reporting-date toolbar, a scrollable content area and a reachable close action. The shared GMS/Ads date picker controls the financial reporting window, with a maximum of 366 inclusive calendar days. A date or seller change clears the previous scope's displayed results while its replacement loads.

The workspace includes:

- GMS ordered revenue, ordered units, shipped revenue and customer returns, with an equally long preceding comparison period and daily observations.
- Advertising spend, attributed sales, total and organic sales, orders, traffic, conversion measures and coverage-qualified ratios.
- Paginated GMS revenue targets, Ads spend budgets and ACoS ceilings that overlap the selected reporting dates.
- Current catalog availability and refresh evidence, open and overdue task counts, SLA breaches and recent completion measures.
- An operational assessment using the existing versioned `operations-v1` policy, with risk evidence and next actions.

Section states are `ready`, `partial`, `empty`, `restricted`, `not_applicable` and `unavailable`. Missing metrics display as N/A. A real observed zero remains zero. Financial chart gaps remain disconnected, isolated observations retain visible point markers, and accessible daily tables expose the same observations. Missing or restricted evidence cannot produce an unqualified healthy label.

Current catalog and task evidence is explicitly separate from the historical financial dates. The snapshot records the database business clock. The toolbar supports explicit refresh; existing seller and catalog workspace updates also invalidate the open snapshot. Access-change events close the workspace and discard its data. Requests are aborted on close and scope changes, and obsolete responses cannot overwrite a newer request. A failed target-page read may preserve other sections from the same scope, but authentication, authorization and missing-seller responses clear the retained snapshot.

## API and access contract

`GET /api/sellers/:id/intelligence?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&targetPage=1`

The response is `{success:true,data}`. Data contains the public seller identity, `asOf`, `today`, `clock`, the selected and comparison periods, effective module booleans, section envelopes and health evidence. No integration credentials, contact details, raw SQL errors or unrelated seller records are returned.

| Input | Contract |
| --- | --- |
| `id` | One explicit internal seller ID, up to 50 characters; wildcard, all-seller and mixed selections are rejected |
| `startDate`, `endDate` | Both valid ordered calendar dates; maximum 366 inclusive days |
| Omitted dates | Last 30 completed days according to the database business date |
| `targetPage` | Positive integer; five target plans per page; out-of-range pages clamp to the last available page |
| Other query fields | Rejected |

Every request requires `seller_view` and current access to the selected seller and marketplace. The service rereads the current account, role, effective grants and assignments before the source reads and again before returning a result. A revoked or changed access profile denies the whole response. Paused sellers retain authorized historical evidence and are explicitly marked paused.

| Section | Required source permission | Additional behavior |
| --- | --- | --- |
| GMS | `gms_tracker_view` | Uses the existing GMS ownership resolution, including unique catalog ownership for restricted users |
| Advertising | `adsreport_view` | Reads only the configured canonical marketplace/currency context and daily facts |
| Targets | `targets_view` | Each achievement additionally requires its underlying GMS or Ads source permission |
| Catalog | `asinmanager_view` | Counts the selected seller's catalog rows only |
| Tasks | `tasks_view` | Includes seller-owned task instances; excludes brandless and other-seller work |

A denied section returns no metrics. Health calculation cannot reveal a denied source through its score or risk messages. The legacy target workspace also has a `monthlyreport_view` route guard, so its source link requires both target permissions. This phase preserves that existing destination guard.

## Metric definitions

### Financial performance

GMS ownership and aggregation reuse `dashboardFinancialRead` and `dashboardFinancialMetrics`. The owner map is resolved before applying restricted seller scope, so duplicate ASIN catalog records do not multiply revenue or turn ambiguous ownership into an authorized mapping. Global readers retain the established stored-owner behavior. Missing observations and null metrics are not converted into zero sales.

Ads aggregation reuses `dashboardAdsMetrics` and canonical fixed-scale arithmetic. It filters daily facts to the seller's configured marketplace and currency. Monetary aggregates retain exact text for display. Ratios use matching metric populations and are unavailable when their denominators are nonpositive or their source coverage is incompatible.

| Metric | Definition |
| --- | --- |
| ACoS | Ad spend / attributed ad sales × 100 |
| TACoS | Ad spend / canonical total sales × 100 |
| ROAS | Attributed ad sales / ad spend |
| CTR | Clicks / impressions × 100 |
| CPC | Ad spend / clicks |
| Conversion rate | Conversions / clicks × 100 |

GMS ordered revenue is a separate source measure and is not substituted into TACoS. Comparisons require adequate observations in both equally long reporting windows. The UI exposes current and prior reporting-day coverage alongside the amounts.

### Targets

The selected financial dates choose overlapping target plans. Actuals are measured over each full target period through the earlier of the target end and database business date, using `dashboardTargets.shapeTarget`. They are not silently prorated to the selected financial window.

If expected reporting days or metric coverage are incomplete, confirmed achievement remains N/A. An observed partial amount is labelled separately. GMS is an INR revenue target; Ads spend is a budget in the seller's verified configured Ads currency, and ACoS is a percentage ceiling. An unconfigured Ads context does not invent a target currency. Target amounts retain exact decimal text; amounts outside safe percentage-calculation precision retain their display value but suppress calculated progress and status. Budget and ceiling status use their existing limit semantics. Other goal types are not assigned invented automatic achievement calculations.

### Operations and freshness

Catalog figures count stored rows, not distinct ASINs or physical stock units. Only recognized last-reported availability contributes to the out-of-stock denominator. Active/scraping rows with missing or future refresh timestamps remain unknown. A valid refresh observation is stale after 48 hours.

Task totals cover current seller-owned instances. Open work excludes approved, completed and cancelled states. Overdue work uses the database business clock. Completions, rework and on-time measures cover the last 30 days; on-time rates use only completed instances with due dates. The five earliest-due open tasks are a clearly labelled sample, while aggregate counts cover the full seller population.

Source freshness uses the existing policy: observations within the last 30 days plus today, coverage across the last seven completed reporting days, and a stale threshold of more than two calendar days. No observation means unknown, not a failed import or zero sales. An unconfigured Ads context is not applicable.

The existing health weights are stock availability 40, catalog freshness 30, GMS observation coverage 15 and Ads observation coverage 15. A numeric score needs at least 70 known weight points. A restricted or unavailable core source suppresses the score. Evidence gaps keep the assessment incomplete; task risks can raise severity independently. These are existing operational policy defaults, not a profitability model or an empirically calibrated service commitment.

## Source navigation

GMS and Ads links carry the internal seller ID and exact reporting dates. Ads links also carry the verified marketplace/currency pair, so other stored contexts for the same seller cannot change the source report totals. A shared route boundary applies dates before mounting the destination report, so its first request is already scoped. Invalid, repeated, empty and wildcard link filters show an error rather than opening an unfiltered report. A supplied Ads marketplace and currency must be valid together. Later manual date and filter edits continue to work normally.

Task links initialize the existing seller filter before the instance request. Target links initialize the existing target workspace seller filter; that workspace continues to use its authorized target cache and existing year selector. Catalog opens the existing scoped catalog dialog. Links only appear when source and destination permissions allow them. Every destination API remains responsible for its own authorization.

## Query bounds and failures

All source reads use the existing shared SQL admission controls and cancellable requests, with a 25-second deadline per query. Source failures return a sanitized unavailable section without fabricating metrics. Authorization failures and changed access profiles fail the whole response. Responses are private and `no-store`.

Financial queries read the selected and preceding windows, at most 732 days combined. Current source freshness is queried in its own short window, so selecting historical dates does not scan all intervening years. Target calculations are bounded to the plans on the current five-item page. The catalog and task aggregates avoid manager or catalog joins that could multiply records.

This is a read-only multi-source snapshot, not a transactionally consistent point-in-time snapshot across concurrent imports. Admission is shared per backend process, not a cluster-wide concurrency limit. CI verifies correctness and regression behavior; it does not certify production database latency or a deployed build.

## Verification and release

The Sellers workflow retains all previous native, disposable SQL and browser suites, then adds Phase 5. New native checks cover calculations, validation, access isolation, error handling and source-link calendar behavior. Disposable SQL executes the production service against constrained fixtures for ownership, aggregation, targets, current operational evidence and mid-request access changes. Browser checks use the real application shell with mocked API responses, including loading, partial evidence, access changes, source navigation, pagination and desktop/mobile layouts. CI screenshots are reviewed before the PR is marked ready.

No migration, new production dependency, environment variable or feature flag is required. Deploy backend and frontend together after merging the phase PR. Existing GMS, canonical Ads, target, task and catalog schema remains required; a missing source schema is reported as unavailable.

After deployment, verify one authorized global reader, one assigned seller manager and one restricted module profile against known seller records. Reconcile GMS and Ads source totals for the same seller and dates, check incomplete target coverage, open the source reports and confirm mobile scrolling and date selection. Record the deployed commit separately from CI evidence. Roll back backend and frontend together if needed; this phase creates no persisted business data.
