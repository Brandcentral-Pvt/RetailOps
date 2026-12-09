# RS19.3: Advanced conditions and source combinations

Extends the existing versioned Rulesets workspace, without a parallel rule engine, scheduler, or new task writer.

## Additional source combinations

| Source key | Components | Date policy |
| --- | --- | --- |
| CATALOG_GMS_ADS | Catalog, GMS sales, Amazon Ads | Shared completed India reporting window and equal preceding period |
| CATALOG_QUALITY | Catalog, listing quality analysis | Current stored observations |
| CATALOG_INVENTORY_QUALITY | Catalog, published inventory, listing quality analysis | Inventory snapshot age/date; listing analysis and catalog remain current |

The previous six single sources and three combined sources remain available. All new combinations support reports and task generation through published seller-scoped MANAGEMENT_REQUEST templates. Existing optional task notifications, selected/all-assigned seller scope, approved ongoing schedules, assignment grouping and incident deduplication remain unchanged. Post-sync remains catalog-only. Standalone combined-source alerts and specialist task admission are outside this increment.

Every component grant is required for discovery, execution and reads of saved results. All component readers run in the same transaction against the same bounded eligible catalog identities. Each reader rejects duplicate or unexpected catalog IDs; missing observations remain unknown. No SQL join, arbitrary source list or date policy can be supplied by a user. Two distinct non-current date policies are not supported by this increment.

## Advanced metric comparisons

A numeric condition can use the existing six comparison operators with a fixed number or an allowlisted second metric. The server schema supplies each field's compareWith choices. Allowed pairs are a GMS/Ads metric and its equivalent immediately preceding period metric, and the published Brand Central / Vendor Central quantities. Arbitrary unit conversion, comparing an unrelated metric, self-comparison, presence/range operators with a second metric, and mixing a fixed number with a metric operand are rejected.

Example: stock = 0 AND gmsOrderedUnits > gmsOrderedUnitsPrevious AND adsSpend > 100. The second condition uses { field: "gmsOrderedUnits", operator: "gt", valueField: "gmsOrderedUnitsPrevious" }. Both operands are loaded and saved in the evidence. If either is missing, that comparison is unknown; the existing ALL/ANY three-valued logic determines the overall verdict. An overall UNKNOWN does not create or close task incidents. These conditions operate on stored observations, not live or historical catalog proof.

Existing single-source and combined-source constant conditions preserve their serialized shape and version hashes. The current editor presents compatible fixed value/another metric controls and the saved summary displays both metric names.

## Release gates

- 18 focused checks ran successfully against the committed JavaScript model, contract, registry and evaluator using mock SQL recordsets and stubbed SQL helper dependencies in V8. This is not full Node, SQL Server or browser acceptance.
- Added source permission/operand validation, multi-reader evidence and preview parity tests, SQL task lifecycle coverage for all three new combinations, and browser/model round-trip coverage.
- Fixed RS19.2's rolling schedule acceptance assertion: current generation has 45 slots ordered newest first, and its oldest due occurrence was outside the default 25-row response. Read the entire generation in the test and retain its committed assignment assertions. No scheduler behavior was weakened.
- Full Rulesets lifecycle/browser CI, existing seller-owner browser regression, main CI and representative production performance remain release gates.
- No new database migration, environment variable, task template bootstrap or activation is needed. Deploy backend and frontend together. Do not activate production rules merely by deploying.
