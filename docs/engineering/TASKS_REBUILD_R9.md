# Tasks R9: DLY-005 Direct Fulfilment order operations

## Reviewed source and scope

This phase follows merged PR #375. It implements the source workbook's **DLY-005 (rows 38 to 44)** Direct Fulfilment workflow and its operational evidence, without inventing a carrier connector or marketplace order integration.

### Source identity and safe storage

The exact immutable order identity is **seller ID, marketplace, external source account, external order ID and shipment ID**. Each order also pins warehouse, carrier, source path, source-observed UTC time, process-due UTC time, source receipt and the attributed registering employee. The order's source and warehouse identity cannot be silently rewritten by a later task.

A source order may be bound to another authorized canonical occurrence without multiplying the underlying order. Binding uses the existing typed `PemsTaskBusinessItems` model and `ORDER_SHIPMENT` kind. Current full task-seller-portfolio permission is required on reads, writes, stage events, batch results, manifests, receipts and review.

**No buyer name, customer address, phone number, shipping label bytes, invoice PDF, shipping manifest PDF, payment data or ZPL content is imported** in this phase. Source importer accepts shipment metadata and document references only. Do not automatically upload private ZPL to an unreviewed external conversion website.

### Approved DF SOP and conditional source path

A global manager publishes a reviewed, immutable DF template version with:

- A real IANA operational timezone and explicit workdays. Holidays are not assumed working or paused.
- A source-backed local **label download cutoff**. The SOP specifies *before 13:30*, not a carrier dispatch deadline. Exactly 13:30 local is classified `AT_OR_AFTER_CUTOFF`. On non-workdays it is `NON_WORKDAY`.
- A selected maximum label batch size between 1 and **50**. One batch contains one exact seller, source account, warehouse and source path.
- `BRAND_CENTRAL` primary or explicitly justified `VENDOR_CENTRAL` fallback. The fallback requires recorded printer readiness and QZ Tray readiness, but RetailOps does not control QZ Tray.
- An approved, explicit terminal condition: `READY_FOR_PICKUP` or `DISPATCH_RECORDED`. The workbook itself does not choose a universal terminal status.
- `MANIFEST_CLOSED` only **after** every associated shipment has a separate recorded dispatch event.
- Approved provenance types and an operations escalation queue pinned to the published canonical definition.

### Per-order state transitions

Each source shipment has an append-only event timeline. The backend enforces prerequisites and exact source identity for these separate milestones:

1. External invoice evidence recorded.
2. Label downloaded externally, only in a bounded batch with an actual source receipt.
3. Printing confirmed by a responsible operator with a warehouse/seller attestation.
4. Packing confirmed by warehouse or seller staff with an external receipt.
5. RTD recorded as its own separate source action, not a result of packing.
6. Existing external manifest registered via **manual scan OR bulk selection**, then associated with matching seller/source account/warehouse/carrier order.
7. Pickup readiness attested by warehouse or seller staff.
8. Carrier dispatch separately recorded with a carrier receipt and accountable identity.
9. Manifest closure only after dispatch of **every** associated order; the external closure receipt is preserved.

A terminal state means **required documented work evidence** exists, not guaranteed carrier acceptance or customer delivery. A source-derived order that cannot meet a required milestone must have an `EXCEPTION_RECORDED` event with employee owner, note, next action and future follow-up. `EXCEPTION_CLEARED` needs a separate source receipt. Exceptions can coexist with late-cutoff evidence; a failed row cannot be silently marked successful.

### Label batches and partial failures

`PemsR9LabelBatches`, `PemsR9LabelBatchResults` and `PemsR9OrderEvents` preserve one immutable source-based result per order. A batch can contain successful and failed **external portal results**. A success records `LABEL_DOWNLOADED`, the actual receipt and the reviewed local cutoff classification. A failure records its own failure code and next-action exception. The batch does not print or pack orders automatically and cannot suppress a failed shipment just because others succeeded.

Batch result recording is a single replay-safe transaction. It is not a live bulk-download engine: it faithfully records the outcomes the employee supplied from a source. It rejects invalid outcome evidence rather than inventing retry success. A later partial result can be entered in a new documented batch.

### Task review and permissions

Manual admission pins a published version, current capable employee, independent reviewer and exact seller portfolio. The employee accepts/starts, imports order metadata and records source events. Submission is blocked unless every admitted order is **evidenced terminal or has an owned, dated exception**. It creates an immutable, versioned snapshot across all orders, independent of current pagination. A returned task requires new recorded evidence before resubmission. A reviewer accepts or returns the sealed work; work acceptance does not confirm external dispatch or delivered orders.

For the source SOP that selects `READY_FOR_PICKUP` as terminal, separately attributable dispatch and manifest closure can still be recorded after the task has been reviewed and approved. The original submitted source snapshot remains immutable and no delivery is inferred.

Every mutable action requires the current actor, whole pinned portfolio, runtime write gate, optimistic expected task revision, idempotent request ID, transaction-scoped grant, task audit and outbox invalidation. Raw order stages, manifest and label evidence, reviewed policy and task snapshots are append-only. SQL Server triggers enforce most of these invariants a second time.

## Deployment and external approvals

```dotenv
TASKS_R9_DF_ENABLED=false
```

Migration `131_tasks_r9_df_order_operations.js` is additive, repeat-safe and seeds **no** DF orders or shipping records. R9 remains off by default.

Do not enable without real appropriately redacted Brand Central and Vendor Central order/shipment references, confirmation of source account and warehouse identifiers, carrier receipt contracts, actual printer/QZ workflow, business calendar and local cutoff, approved manifest closure sequence, handling for late orders, actual staff owners and rollback acceptance.

Not installed: marketplace order download, invoice generation, label generation/download, actual printer integration, automatic shipping, external carrier booking, delivery verification, external customer messaging, private ZPL conversion or a live Vendor Central fallback adapter. Future integrations require separate source-specific approval and delivery proof.

## Tests and release gate

Dedicated CI runs:

- Node tests for strict before-13:30 cutoff, explicit workdays, maximum 50 labels, fallback printer/QZ evidence, physical-stage provenance and distinct terminal logic.
- Authenticated HTTP tests for current actor/seller scope, manager publication, independent review and rejected shipping/identity injection.
- SQL Server 2022 migration replay 115 through 131 twice, real source order identity, receipt batch partial results, stage prerequisites, manifest-before-dispatch refusal, independent sealed review, post-approval carrier handover, closure, immutability and disabled feature preservation.
- The existing R4 through R8 real SQL integration suites against the new migration.
- Vite production build and browser employee, manager, reviewer, disabled-state and 390px table coverage.

A draft PR is **not** considered production-ready until the precise current head passes all checks and assigned seller permissions and manual source evidence are accepted in staging.
