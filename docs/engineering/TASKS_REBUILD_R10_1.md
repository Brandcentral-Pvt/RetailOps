# Tasks R10: DLY-006 purchase order lifecycle

This is the single R10 implementation PR after R9 (PR #376). Workbook rows 45 to 48 define the source profile; no external PO identities, holidays, invoice records, DRR formula or API credentials are seeded.

## Implementation

- Migration 132 adds immutable reviewed PO policies, exact seller/marketplace/source account/PO/line identities, catalog mappings, canonical PO_LINE bindings, source import batches, append-only line events, manual PO/failed-row followups, sealed task submissions and independent reviewer decisions. It retains existing canonical R4–R9 publication and task admission guards and adds the R10 policy, active seller, task revision and transaction-grant checks.
- Explicit Monday receipt and Thursday confirmation checkpoints use the approved IANA timezone, workdays and cutoff hours. The source's ISK3 restriction is configurable, not hard-coded. Holidays and automated scheduling are not inferred; assignments remain explicit manual occurrences.
- Actual source metadata is validated against active seller ASINs, approved FCs, exact currency, tax and unit basis, ordered quantity and referenced approved minor-unit price. An import prepares new accepted quantities at zero only. Replays retain prior acceptance and changed source fields require review. Mixed valid/invalid rows are recorded only when approved partial processing permits it; all failed rows need an owned disposition before submission.
- Distinct evidence events for preparation, import acceptance/rejection, seller acceptance, price dispute and correction, quantity reinstatement, extension request/confirmation, closure request/confirmation, reopen request/confirmation, Accounts handoff request/acceptance and invoice recording. Invoice quantity is bounded by seller acceptance and invoice price must match the pinned approved minor-unit price. Partial invoices require explicit approval. Requests do not imply completion.
- Manual PO requests do not manufacture an order. They are scoped to real seller/catalog/FC and a requested quantity with accountable owner and due date; a confirmed source PO must be linked explicitly. Failed import rows require a documented followup, and other occurrences can attach still-open requests in current scope. No auto-calculated DRR request quantity is produced.
- A worker may submit only a bounded, fully accounted-for set of PO lines and requests. An accepted invoice must cover the ordered quantity or remaining work needs an explicit followup/closure. Review uses the exact immutable snapshot of the submitted lines and request dispositions. Rework requires new attributable evidence. Reviewer and worker must differ; portfolio and role are resolved from current authorization.
- Role-aware /tasks/purchase-orders is subordinate to the existing My Day, Operations and Reviews destinations. Manager policy publication, assignment, source import, line board with pagination and seller filter, evidence history, manual requests, failed-row followups, and sealed independent review all use the same canonical runtime.
- Dedicated Node policy contracts, Jest HTTP security tests, disposable SQL Server migration 115–132 double replay plus lifecycle tests, R8/R9 regressions, React production build and Playwright desktop/reviewer and mobile tests are configured.

## Activation and limitations

Feature flag: TASKS_R10_PO_ENABLED=false by default. Never activate because a PR was merged alone.

No authenticated Accounting Central import schema or live PO/seller/Accounts/vendor API was supplied. This phase records redacted, attributed source metadata and manually confirmed external receipts. A submitted source batch hash is a claimed external-file reference, not a verified upload of actual file bytes. No external submission, seller notification, vendor action or accounting invoice generation is performed. A manual receipt is not independent confirmation of invoice authenticity, receipt of goods or successful external delivery. A changed original ordered quantity needs a separately reviewed source amendment; reinstatement only records confirmation of the original pinned quantity. Import errors that lack a usable source identity require accountable followup or explicit withdrawal; another unrelated line cannot clear them.

No automatic DRR calculation, holiday calendar, direct Accounts upload file schema or real external connector is invented. Confirm the actual source schemas, source-account/FC permissions, eligible brand policy, price basis, invoice rules, operational calendar, responsible roles and approval path before live activation.

## Release gate

Keep the PR draft until the exact HEAD has passed all applicable CI checks, with disposable SQL replay, frontend build, browser tests and staging role acceptance. Tests with mock source records are not live operational certification. Rollback is disabling TASKS_R10_PO_ENABLED and retaining historical evidence and additive migration. Do not delete canonical records or downgrade earlier migrations.
