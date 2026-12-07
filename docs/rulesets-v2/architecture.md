# Rulesets 2.0

## RS01: isolated foundation
The new engine starts with an allowlisted source contract, typed condition tree, explicit seller IDs, current identity and permissions, and read-only preview. No legacy evaluator reuse, SQL expression input or write actions. The first preview source is Amazon catalog data, not fresh recovery evidence. Preview is bounded to 10,000 catalog rows and a 100-row result sample. Initial preview access is restricted to unrestricted global roles with rules_view and asinmanager_view.

## Replacement sequence
1. RS01: secure typed source and preview foundation.
2. RS02: durable rule identities, immutable revisions, draft/publish/pause lifecycle, scoped management and audit history.
3. RS03: source registry expansion for inventory reports, sales, pricing baselines, listing quality, ads and marketplace-specific data; explicit date windows, freshness and missing-data rules.
4. RS04: durable execution, exact run identity, per-item results, bounded retries and idempotent action registry; preview and execution share the evaluator.
5. RS05: canonical task admission with approved template, exact affected catalog scope, employee/supervisor routing and incident deduplication. Never use legacy Actions fallback.
6. RS06: scheduled and post-sync event dispatch, backpressure, missed-run handling and replay protection. Reuse canonical schedule authority where applicable.
7. RS07: unified Rulesets interface with source picker, nested conditions, action builder, preview, execution details and generated task links. Use existing design system; desktop/mobile browser and accessibility gates.
8. RS08: inventory legacy rules, translate supported definitions, review each mapping and compare dry-run outputs. Disable old writer and scheduler before enabling new write execution. Preserve historical records. No automatic replay or destructive migration.

## Release gates
Unit, SQL Server, authorization isolation, concurrent execution, scheduler replay, browser, accessibility and realistic portfolio performance tests. Source-level permission checks and stable catalog identity are mandatory. Unknown inputs must not become zero, false, or confirmed recovery. Never claim live provider certification from stored catalog data.

RS01 does not replace the live legacy UI or disable existing rules. No database migration or production rule changes in this phase. Legacy security issues remain until containment/cutover is explicitly implemented.

## RS02 lifecycle
Migration 149 adds separate rule, immutable version, audit and command receipt tables. Every write requires current global rules management and catalog access, exact seller portfolio and optimistic revision. Create at revision zero; save appends a new immutable draft; publish pauses the rule; activate explicitly approves the latest published version; pause stops future eligibility. Saving an active rule leaves the previously published version intact. No execution dispatcher exists yet, and every lifecycle response returns executionEnabled=false. No legacy data is changed. The new list, detail, version and audit endpoints are administrator-only; delegated seller-scoped management is deferred until explicit scoped listing and ownership policies are implemented.

Deployment: the existing startup migration runner applies 149. Verify the dedicated Rulesets v2 regression workflow against SQL Server, then inspect the schema receipt and API responses. No new environment flags required.

## RS03 source registry and preview

Rules select one source and an explicit portfolio of active Amazon.in sellers. `GET /api/rulesets-v2/schema` provides field names, types, available operators and date options. Preview and saved versions use the same configuration contract. The existing catalog configuration keeps its original serialization, hash, and Buy Box classification. Each preview still evaluates up to 10,000 eligible catalog items and returns at most 100 matches ordered by seller and catalog ID.

| Source | Data and grain | Time and evidence |
| --- | --- | --- |
| `AMAZON_CATALOG` | Stored catalog row, including Buy Box ownership | Current row. Unknown ownership stays unknown for comparisons with WON or LOST. |
| `PUBLISHED_INVENTORY` | Published Brand Central and Vendor Central quantities and reconciliation status by seller, ASIN and case-sensitive SKU | Choose the latest report date and revision available by the cutoff. Missing items in that revision cannot fall back to an older report. Each side retains its own quantity, including zero. |
| `GMS_SALES` | India sales at seller and ASIN, including ordered and shipped revenue, units, shipped cost of goods and returns | Current and preceding windows use corrected stored facts. GMS import policy maps blank numeric spreadsheet cells to zero. The stored record cannot distinguish these from an entered zero. |
| `ACCOUNTING_PRICING` | Approved integer INR paise, currency, unit and tax basis for an exact R7 template version and catalog identity | Require a matching policy, an effective price and an import available by the cutoff. Freshness is measured from the effective date. |
| `AMAZON_ADS` | Canonical Amazon.in INR daily product facts at seller and ASIN | Current and preceding periods expose totals and ratios. Ratios use period totals and require a positive denominator. Missing daily values remain unknown. |
| `LISTING_QUALITY` | Current 100-point overall score, grade and four component scores | Only rows consistent with the component-based analysis qualify. The application also has a 10-point writer. It does not store a dedicated analysis timestamp. |

Windowed rules require `window.days` from 1 to 90. By default the window ends yesterday in India. Optional `window.endDate` pins the last complete business date. The comparison period has the same length and ends just before the current period. Each metric needs exactly one populated daily record per day. A missing or duplicate day makes its total unknown. A percentage change additionally needs a usable previous total different from zero. Observed-day counts and the most recent current report date describe coverage. Different SKUs under the same seller and ASIN can share a measure. A preview counts catalog rows, so the sample is unsuitable for summing seller sales across SKUs.

Snapshot rules require `snapshot.maxAgeDays` from 0 to 365. Zero means the evidence must be dated on the selected India business date. Optional `snapshot.asOfDate` pins that date, otherwise the rule uses today in India. Inventory and pricing both check when evidence was actually available. Pricing additionally requires `baselineVersionId`, the exact R7 ASP template version ID. Historical dates always evaluate against the currently eligible catalog portfolio.

For example, this preview finds products with complete weekly ad-spend totals in both windows and an increase of more than 25 percent.

```json
{
  "name": "Weekly ad spend increase",
  "source": "AMAZON_ADS",
  "sellerIds": ["seller-1"],
  "window": { "days": 7 },
  "condition": { "field": "adsSpendChangePct", "operator": "gt", "value": 25 },
  "action": "REPORT"
}
```

Source capabilities apply to previews and rule lifecycle access. In addition to the existing Rulesets and catalog grants, inventory requires `inventoryreport_view`, sales requires `gms_tracker_view`, ads requires `adsreport_view`, and accounting pricing requires both `tasks_view` and `tasks_manage`. A rule appears in the paginated list only if the caller may access both its draft and its published source. Access to a historical version is checked against that version's source as well. The current-only catalog and listing-quality sources accept no historical date or freshness settings.

RS03 adds backend capabilities through the existing schema, preview and lifecycle endpoints. It needs no migration or new configuration. Runtime execution belongs to RS04, and the Rulesets interface is scheduled for RS07.
