# R34: activate templates independently and collect external source files

## Activation stages

Publication means the saved, validated workflow is available for assignment. It does not mean a seller has an eligible employee/supervisor, source data is complete, a provider connection exists, or a marketplace action occurred.

Use the existing configuration file from R33. Do not reinitialize it if it already exists.

```bash
cd /var/www/retail-ops/backend
node scripts/tasksWorkspaceConfig.js inspect all-manual
node scripts/bootstrapTasks.js plan-templates /tmp/retailops-tasks.json
node scripts/bootstrapTasks.js apply-templates /tmp/retailops-tasks.json PLAN_HASH
```

If the reviewed plan contains unresolved business settings and the operator explicitly approves only the ready templates, append `--allow-partial` to apply-templates. Templates with valid standard settings can be saved as drafts; only those passing the actual specialist publication service become published. The template-only plan does not query seller routes, create schedules or require the recurrence flag. It still requires the real calendar, audited administrator, schema, runtime and evidence readiness. ASP and PO need the actual accounting basis; PO partial line/invoice policies also need approval. No account identifiers or financial values are invented.

After publication and required data import:

```bash
node scripts/tasksWorkspaceConfig.js inspect all-recurring
node scripts/bootstrapTasks.js plan-schedules /tmp/retailops-tasks.json
node scripts/bootstrapTasks.js apply-schedules /tmp/retailops-tasks.json PLAN_HASH
```

Use a current/future date range (maximum 90 days), enable the approved recurring configuration via the R30 utility if necessary and reload PM2 as directed. The schedules stage never changes a draft or publishes a version. The plan hash includes its stage. The old combined plan/apply commands are retained. JSON output includes a grouped blockerSummary and exact detailed blockers. For example, inspect only the summary with jq; preserve the full reviewed plan in a private file.

ASP enrollment requires currently effective Accounting Central baseline rows for every included seller on the exact published version, and checks the current 200-ASIN assignment limit. Existing R33 schedules may be reviewed and replaced through the supported stop/approval flow; they are not silently changed by R34. New OOS bootstrap schedules opt into affected-only dispatch. They revalidate the full approved seller portfolio and narrow it at execution to sellers with uncovered open OOS incidents. A date with no new incidents is recorded as DEFERRED with diagnostic NO_NEW_OPEN_OOS_INCIDENTS, not as an empty task, a failed stock check or verified recovery. More than 200 affected items or ambiguous catalog matches remain blocked by the OOS service. The next scheduled date is unaffected.

## Source of truth

Use RetailOps SQL directly for data already present: seller/catalog mapping, current BuyBoxWin and catalog scrape time, availability/stock, price and rating, open OOS incidents, canonical GMS facts, Ads facts, sales targets and existing issue histories. A stored snapshot is not live evidence. Missing/old facts must remain unknown. Don't ask employees to re-export RetailOps data just to upload it to the Tasks module. Marketplace and accounting files are needed only for information missing from these stores or for genuine external receipts and rechecks.

The following is a collection specification derived from the bundled SOP and current specialist contracts. These are descriptive export categories, not asserted exact names or current availability of buttons in a private external portal. Collect original unmodified sample exports before building a raw-file mapping.

## Required report collection

| ID | Source | File/report to obtain | Minimum business columns / records | Frequency or trigger | Workflows | Existing ingestion boundary |
|---|---|---|---|---|---|---|
| F01 | Brand Central | Manage Inventory export | seller/account, ASIN, SKU, available stock, availability status, warehouse if present, report timestamp | Daily / recheck | DLY-001, DLY-004, DLY-002 | Raw portal mapping needed; RetailOps snapshot preferred when sufficient |
| F02 | Vendor Central | Direct Fulfilment Inventory export | vendor account, ASIN, SKU, DF/warehouse code, quantity, availability, observation timestamp | Backup when primary sources insufficient | DLY-001, DLY-004, DLY-002 | Raw portal mapping needed; manual evidence is not trusted recovery proof |
| F03 | Vendor Central | Retail Analytics / Sales Diagnostics ASIN sales report | ASIN, Date, Brand, StoreCode, ordered revenue, ordered units, shipped revenue, shipped COGS, shipped units, returns, optional product title | Daily or existing GMS ingestion cadence | DLY-001, DLY-0011, DLY-0012 GMS | Existing GMS XLSX/CSV importer; tasks read canonical database facts |
| F04 | Vendor Central / Brand Central | Current ASP / pricing report | seller account, ASIN, SKU if available, observed selling price, currency, tax/unit basis, observation time | Daily / correction recheck | DLY-003, DLY-001 | R7 attributed observation contract; raw bulk mapping needed |
| F05 | Accounting Central | Approved ASP / sale cost price list | seller, ASIN, approved INR price, tax basis, each/pack basis, effective date, approved version and source receipt | Initial, then whenever approved price changes | DLY-003 | R7 approved baseline JSON import, version-specific; raw Excel mapping needed |
| F06 | Vendor Central | Sale cost dispute / price correction confirmation | ASIN, disputed and approved price, request/reference, correction state and observed date | On discrepancy and recheck | DLY-003 | R7 manual handoff / recheck |
| F07 | Vendor Central / Amazon Seller Central | Featured Offer / Buy Box loss and recheck evidence (if available) | ASIN, marketplace, intended merchant identity, observed winning merchant if supplied, offer price, observation time/context, source receipt | When reported loss / after correction | DLY-002 | R5 catalog monitoring reads SQL; external file is manual investigation evidence, not trusted proof |
| F08 | Seller Central / Vendor Central | Listing suppression / listing quality report or documented portal check | seller, ASIN, SKU, listing status, suppression reason, LQS if present, observed time | Daily issues / recheck | DLY-001, DLY-002, DLY-0011, DLY-0010A/B | Manual findings/evidence; raw mapping and source availability need samples |
| F09 | Brand Central | New / pending DF order export | seller/account, order ID, shipment ID, warehouse, carrier, order due time/SLA, observation time | Daily, before processing cutoff | DLY-005 | R9 normalized order JSON, 1-200 shipments |
| F10 | Vendor Central | Direct Fulfilment Orders export | Same as F09, plus actual fallback reason and confirmed printer/QZ Tray readiness | Only when Brand Central unavailable | DLY-005 | R9 conditional backup input; raw mapping needed |
| F11 | Brand Central / Vendor Central | Customer invoices and shipping labels | exact order/shipment reference, file/batch identity, actual receipt; keep documents private | During order processing | DLY-005 | Receipt-backed stage and label batch workflow, maximum 50 labels |
| F12 | Brand Central / Vendor Central / Carrier | RTD record, pickup manifest and dispatch confirmation | order/shipment, manifest number, carrier, actual pickup/dispatch time, source reference | During processing/dispatch | DLY-005 | R9 stage evidence; downloading labels does not prove packing or dispatch |
| F13 | Vendor Central | Confirmed ASIN-level Purchase Order export | vendor account, PO ID, line ID, ASIN, FC code, ordered quantity, approved unit cost, currency, tax/unit basis, close time, report time | Monday receipt / Thursday confirmation, changes as needed | DLY-006, DLY-001 | R10 normalized PO line JSON, up to 2000 lines per import |
| F14 | Accounting Central | PO upload results, accepted quantity and invoice records | PO/line, ASIN, accepted quantity, approved unit cost, invoice reference/quantity/value, source status and receipt | After import/acceptance/invoice | DLY-006 | R10 explicit event evidence; never assume invoice or acceptance from upload |
| F15 | Vendor Central | PO change/cost dispute/reopen/extension/closure confirmations | PO/line, request type, previous/current values, source reference, action date/status | On exception | DLY-006 | R10 follow-up/event records |
| F16 | Vendor Central | Case Log export, or individual case evidence when no export exists | account, case ID, category, subject, status, latest response and date, evidence reference | Daily / new case | DLY-007; DLY-002, DLY-004, DLY-003 follow-up | R8 structured case and event records; raw export mapping needed |
| F17 | Seller Central | Listing details / category listing report and before-change snapshot | seller/account, ASIN, SKU, parent ASIN/SKU, parentage, relationship type, current fields, observed date | Before listing change | DLY-0010A/B | R11 normalized listing-diff CSV; raw listing report mapping needed |
| F18 | Seller Central | Variation Wizard generated template / PartialUpdate flat file | native category columns, SKU, variation relationship fields, changed attributes, update_delete; retain original file | Each approved bulk listing change | DLY-0010B | R11 normalized diff; native Amazon template parsing/export not implemented |
| F19 | Seller Central | Processing report and post-change listing evidence | exact upload batch, row/SKU, success/error, field errors, row receipt; actual post-change values and observation time | After upload / recheck | DLY-0010A/B | R11 normalized processing CSV and attributed observations |
| F20 | Adbrew | Overall Data / ACOS vs Spend vs Total Sales report | seller/account, date, ad spend, ad sales, total sales, INR; report reference | Daily, completed prior 1-2 day period | DLY-0012 Ads; DLY-001 | R13 normalized Adbrew CSV, or canonical Ads if policy selects it |
| F21 | Amazon Ads | Billing/wallet balance and recharge receipt | verified advertising account, actual available balance, currency, observation time, receipt; recharge evidence when applicable | Daily / low wallet follow-up | DLY-0012 Ads | R13 manual wallet events; no automated payments |
| F22 | Amazon Ads / Adbrew | ASIN advertising performance report if not already imported | date, advertised ASIN, account, spend, sales, impressions, clicks, orders and other available metrics | Existing Ads ingestion cadence | DLY-001, DLY-0012 Ads | Import into canonical Ads facts using supported source mapping; no duplicate task-specific import |
| F23 | Seller communication | Seller query/commitment log and communication receipts | seller, verified contact/account, thread ID, channel, received time, subject, owner, next action/due time, source receipt | As queries arrive / daily follow-up | DLY-008, DLY-0012 Ads distribution | R8 structured manual logging; no automated sending |
| F24 | Internal operations | Management request details and supporting files | requested work, seller/team, objective, success criteria, due date and evidence | On demand | DLY-009 | R4 guided/manual task; not a daily export |
| F25 | Internal operations / reporting | Approved monthly GMS targets, if not stored | seller, month, INR target; approved breakdown if any | Monthly / revisions | DLY-001, DLY-0011, DLY-0012 GMS | Maintain canonical targets; tasks read SQL |

Do not require customer names, phone numbers, addresses, credentials, tokens or unrelated order data in shared sample files. Redact personal customer details, but retain the required order/ASIN identifiers, column headers, date formats, status values and representative numeric values. Shipping labels and invoices may contain private data; use restricted evidence storage and redacted samples only.

## Existing normalized intake contracts

- GMS XLSX/CSV: ASIN, Date, Brand, StoreCode, Ordered Revenue, Ordered Units, Shipped Revenue, Shipped COGS, Shipped Units, Customer Returns. Product Title optional. Use the existing GMS import page, reconcile mapping/coverage there.
- R7 baseline JSON: sellerId, marketplace, catalogId, asin, price (exact INR decimal string), currency, taxBasis, unitBasis, effectiveAtUtc, approvedVersion, accountingReceipt, documentHash (SHA-256). Import in approved batches of 1-200 after publication. Internal seller/catalog IDs are resolved from SQL by a future reviewed mapping, not typed into raw portal files.
- R7 observation: itemId, price, currency, taxBasis, unitBasis, source, observedAtUtc, receiptId, provenance, note. Existing accepted source keys are BRAND_CENTRAL, RETAILOPS, VENDOR_CENTRAL.
- R9 order JSON: sellerId, marketplace, sourceAccountId, externalOrderId, shipmentId, warehouseId, carrier, sourcePath, fallbackReason, printerReady, qzTrayReady, observedAtUtc, sourceReceipt, processingDueAtUtc, sourceProvenance.
- R10 PO JSON: sellerId, marketplace, sourceAccountId, externalPoId, externalLineId, asin, fcCode, currency, priceTaxBasis, priceUnitBasis, orderedQuantity, approvedUnitMinor (integer minor units), approvedPriceRef, sourceObservedAtUtc, poCloseAtUtc, sourceReceipt, sourceBatchHash.
- R11 listing-diff CSV exact header: sellerId,marketplace,sourceAccountId,catalogId,asin,sku,parentAsin,parentSku,parentage,relationshipType,updateDelete,beforeJson,changesJson,sourceReceipt,observedAtUtc,rationale
- R11 processing report CSV exact header: rowNo,sku,outcome,fieldErrorsJson,rowReceipt
- R13 normalized Adbrew CSV exact header: sellerId,sourceAccountId,date,currency,adSpend,adSales,totalSales,sourceReceipt
- R8 case/contact and R13 wallet use structured records and attributed evidence; a generic attachment does not import structured data.
- R5/R6 live verification adapters are not available. Uploads and cached snapshots must not be relabeled as trusted provider results.

## Next ingestion acceptance

Collect 1-3 real representative, sanitized exports of each relevant native data format (including alternate report variants and empty reports). Define per-source/seller mapping, report-date/time zone, currency and units, freshness, duplicate handling, original file hash, row-level validation, failed-row reporting and audited import. Reuse canonical GMS/Ads/catalog storage instead of creating duplicate facts. Use supported specialist write services; no direct business-table writes or RBAC bypass. External raw-file normalization and reliable file-fed recovery verification remain separate implementation work. A published template and approved schedule do not prove these integrations are operational.
