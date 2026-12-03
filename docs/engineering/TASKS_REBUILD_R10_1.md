# Tasks R10.1: DLY-006 PO policy and replay-safe import contracts

Source: trainer workbook rows 45 to 48. Continues merged PR #376 and R9.

## Delivered in this PR
- Explicit reviewed policy for operational timezone, workdays, Monday PO receipt,
  Thursday PO confirmation, cutoff times, eligible fulfilment centres, currency,
  dispute queue, Accounts queue and partial processing decision.
- Source-qualified seller, marketplace, provider account, external PO, line, ASIN
  and FC identity. Only policy-approved FCs may be imported.
- Bounded line imports with duplicate detection. On source replay, existing seller
  acceptance is preserved. Any altered order quantity, approved price, reference
  or close date is a conflict rather than silently updating a live business record.
- Prices are integral minor units, not binary floats. Every source line requires
  approved price provenance and explicit source observation/close dates.
- PO lifecycle transition contract: seller acceptance must follow import;
  disputes block Accounts handoff and further invoicing; invoices require an
  accepted handoff and cannot exceed accepted quantity. Request and confirmed
  closure are separate events, as are exception ownership and resolution.
- Node tests cover FC rejection, duplicate imports, replay, dispute and invoice
  guards, and timezone-correct Monday and Thursday checkpoints.

## Deliberate non-goals for this isolated foundation PR
This is **not** R10 complete. It does not add a production database migration,
HTTP endpoints, role-scoped PO board, task admission, seller/API integrations,
Accounting Central uploader, independent review or seller/Accounts handoff UI.
The policy is not wired into runtime and cannot process a real PO yet.
No flag is activated and no external effect is claimed.

## Next implementation milestone, R10.2
Add migration 132 for source-qualified PO/line records, append-only imported
line events and accepted quantities, exact canonical task bindings, independent
review and durable rework. Enforce full current actor/portfolio checks at every
read/write. Wire services, HTTP routes, and an employee/manager/Accounts PO
workspace under existing Tasks navigation. Follow with real SQL replay tests,
role tests, browser tests and staging acceptance.

## External decisions still required for live activation
Accounting Central import schema, seller acceptance receipt format, approved
FC list (the workbook's ISK3 is *not* hardcoded), operational cutoffs/holidays,
approved price/tax basis, partial-invoicing policy, accountable owners and real
delivery/receipt adapters. No automatic DRR purchase quantity calculation
without an approved DRR measurement window and formula.

Deployment of this PR alone must not enable PO operations.
