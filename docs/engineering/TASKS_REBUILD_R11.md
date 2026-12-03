# Tasks R11: manual and bulk listing optimization

Source profiles DLY-0010A (rows 67–71) and DLY-0010B (rows 88–93). One isolated phase after R10. Baseline is main at 49eb39bd, including the R10 collation fix.

## Runtime
- Migration 133 adds immutable version policy, exact source batches, canonical CONTENT_CHANGE row bindings, report artifacts, append-only evidence, sealed submissions and independent final reviews. Existing R4–R10 canonical publication/admission rules are preserved. New profile renderers are LISTING_CHANGE_V1 and LISTING_BATCH_V1.
- Current full assigned seller portfolio and current task role are checked at every read/write. Exact active catalog ID, seller ASIN, SKU, parent ASIN, parent SKU and variation role are validated. No foreign SKU, duplicate row, unknown schema or relationship rewrite is admitted.
- Manager chooses editable fields and optional explicit CLEAR fields, source freshness, first recheck between 15–30 minutes, deadline, batch cap and escalation queue. No arbitrary marketplace category constraints or recurrence are inferred. Both profiles require explicit manual assignment and independent pre-publication and final review.
- Before values are attributed human observations. Every selected field has exact before and intended value plus SET/CLEAR operation. Unselected fields are excluded; empty values never imply a clear. Immutable diff hash seals the exact version. Any changed unsubmitted version requires a complete new attempt and fresh independent approval. Earlier versions cannot be externally submitted after supersession.
- External update receipt must follow recorded independent approval. An external save or upload is not a changed listing. Bulk processing results are stored independently, with exact external upload identity and per-row accepted, pending or rejected outcome. Accepted processing still needs a later observation of the selected fields.
- Verification enforces reviewed first-recheck timing, exact intended values and applicable parent identity and observation. Missing or partly changed values stay unknown/partial. Late observations and overdue unresolved rows are visible. Owner and future follow-up permit a human task disposition, never a false all-verified count.
- Corrections retain original batch and exact row lineage and require fresh source observations and approval. For already submitted rows, corrections can address only the unresolved field mask. The original batch, report, observation and review remain immutable. Error CSV export identifies source row, field, failure and corrective action.
- Specialist /tasks/listing-optimization route has separate manual comparison and normalized bulk file editor according to pinned profile, current catalog lookup, exact field diff inspection, processing report import, source and correction downloads, evidence timeline, preapproval and final sealed work review. Integrated under existing My Day, Operations and Reviews.
- Bounded operation: 50 rows maximum per source attempt, 100 active rows per task, 20 attempts per task, 400 KB UTF-8 CSV input, and bounded sealed snapshot. Split larger work deliberately. No claim of high-volume production certification.

## Supported internal CSV contracts (not external marketplace upload files)

The only supported input schema is RETAILOPS_LISTING_DIFF_CSV_V1. Exact ordered columns:

sellerId,marketplace,sourceAccountId,catalogId,asin,sku,parentAsin,parentSku,parentage,relationshipType,updateDelete,beforeJson,changesJson,sourceReceipt,observedAtUtc,rationale

Use CHILD, PARENT or STANDALONE for parentage. CHILD requires exact parent ASIN and SKU and relationshipType=variation; non-child relationship columns are blank. updateDelete must be PartialUpdate. beforeJson contains only selected current fields, explicit null for absent. changesJson contains explicit operation SET and value or approved CLEAR with null. CSV quoting follows the normalized parser; no formula evaluation. Source text is decoded UTF-8, stored, hashed and can be retrieved by authorized task readers. No actual Amazon category-specific file format is assumed.

Normalized processing report columns:

rowNo,sku,outcome,fieldErrorsJson,rowReceipt

Report must also carry the exact external submission receipt, report receipt and source timestamp. Per-row outcome is ACCEPTED, REJECTED or PENDING; rejected rows require field/reason/correction. Source text and report hash are retained. Atomic ingestion rejects unknown, duplicate, foreign, superseded or already terminal rows.

## Activation boundaries

TASKS_R11_LISTING_ENABLED=false by default. This is a manual-evidence runtime, not an authenticated Seller Central listing writer. Actual marketplace category schemas, flat-file column mappings, seller external-account authorization crosswalk, automatic upload/processing-report adapters, independent live observation APIs, image storage and validated parent/child source coverage are not supplied. The normalized CSV cannot be represented as a Seller Central upload-ready file. Human-entered source receipts are not independently certified. Category-specific rules and shared-content copy/preview tooling beyond explicit per-row field masks require verified external schemas. No automated retry scheduler or provider writes are enabled.

Do not activate until operations has reviewed field policy, category mapping, source permission and sample evidence, and staging has exercised employee, reviewer and manager flows. Disable the feature flag for rollback; preserve additive migration and immutable evidence.

## Verification
Node policy tests, Jest HTTP tests, disposable SQL Server migration 115–133 double replay and real manual/bulk workflow, R10/R9 regression jobs, production build and Chromium tests are configured. Keep draft until exact-head CI passes and staging acceptance is recorded. Isolated JavaScript policy harness results are not Node/SQL/browser certification.
