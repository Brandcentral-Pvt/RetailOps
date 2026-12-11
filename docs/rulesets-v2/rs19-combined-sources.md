# RS19.1 - Combined-source reporting

The first RS19 increment adds three server-defined combined sources, using the existing rule builder, preview and immutable versioned execution. It does not introduce arbitrary SQL joins or enable task admission for combined sources.

| Source | Example condition (illustrative thresholds) | Date contract |
| --- | --- | --- |
| CATALOG_INVENTORY | Catalog stock = 0 AND published Vendor Central quantity > 0 | Published inventory snapshot, selected freshness limit |
| CATALOG_GMS | Catalog stock = 0 AND ordered units > 10 | Completed India reporting days, with equal preceding period |
| CATALOG_ADS | Catalog stock = 0 AND advertising spend > 100 | Completed India reporting days, with equal preceding period |

## Data and authorization
- The catalog is always the current stored catalog, not a historical snapshot or live-certified observation. Secondary report windows apply to their own source.
- Both evidence reads use the existing transaction, exact selected sellers and pinned eligible catalog IDs. Existing seller/ASIN and inventory SKU identity rules remain authoritative; missing, ambiguous or incomplete source observations remain unknown. There is no implicit fallback from missing values to zero.
- Discovery, reads and directory visibility reuse the existing source permission registry with the union of component capabilities. A combined definition is not available if either source grant is missing.
- Existing single-source configurations and hashes are unchanged. No database migration is introduced.
- Initially REPORT only, with explicit selected sellers. Existing single-source task and alert rules continue to work. Combined-source task admission and alert delivery, arbitrary combinations, additional sources and independent source date ranges are deferred to later increments. Post-sync triggers keep their existing catalog-only restriction; existing schedule approvals remain applicable.

## Acceptance
Run the Rulesets V2 lifecycle, SQL and browser suites. New tests cover source grants, normalization, immutable configuration, directory scoping, unknown handling, zero values, AND/OR, duplicate evidence, actual combined GMS/Ads SQL queries in disposable fixtures, and the frontend condition builder. Confirm inventory composite performance and end-to-end production report execution before widening capability. Do not activate a production rule or create tasks merely by deploying the feature.
