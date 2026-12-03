# R7: DLY-003 approved ASP monitoring and price dispute lifecycle

## Source and release integrity

This phase implements the **pricing work** in `Daily Operations Master!rows 27-32`. It does not invent an Accounting Central API, a price sample, a tax rule, a vendor recipient or marketplace-side corrections.

The approved ASP import is strictly an **attributed, reviewer-managed source record** until the appropriate Pricing/Accounts owner signs off the schema and live source. Each baseline requires exact seller, marketplace, catalog ID, ASIN, INR amount in two decimal places, tax basis, unit basis, effective UTC date, explicit approved list version, Accounting Central receipt and SHA256 of the original source document. Every row is immutable and pinned to a published canonical pricing policy. There is no blanket assumption that the imported source is independently authenticated.

## Functional path

1. An authorized global manager publishes the `ASP_RECONCILIATION` canonical definition with manual assignment, human review, and an explicit INR policy. Tax basis `INCLUSIVE` or `EXCLUSIVE` and `EACH` or `PACK` must be chosen, never guessed. Approved observation sources and data age limits must match the published template.
2. The authorized manager imports 1 to 200 attributable approved price records, checking all current seller/catalog identities, exact currency/basis and effective dates. Previously approved snapshots remain immutable, even after subsequent imports.
3. Manual assignment pins the latest currently effective approved ASP per active seller/catalog ASIN. It rejects empty, stale, out-of-scope and excessive portfolios. R4/R5/R6 canonical publication and assignment guards remain installed and unchanged in behavior.
4. The assigned BM accepts, starts, records the observed ASP and its source receipt, and compares it with the pinned approved value in **integer paise**. Exactly `abs(delta)=500` paise is within tolerance. `abs(delta)>500` is a discrepancy. Missing price or incompatible currency, tax/unit basis or effective time is **UNAVAILABLE**, not an assumed zero. Repeat exceptions reuse the persistent case identity across occurrences.
5. The employee submits an immutable revision-pinned dispute sheet containing every approved and observed source fact, version, signed variance, case, and source receipt. A previous review cannot be silently rewritten by a new observed price.
6. The independent line manager reviews **each exception** as `APPROVE_DISPUTE` or `RETURN_REWORK`. Unavailable evidence requires rework, not an approved price correction. The accepted sheet and all row approvals are append-only.
7. An authorized operations manager records a vendor-manager handoff on a presently approved dispute, with explicit original BM owner, vendor contact reference, proposed correction, reason and due time. This records **manual external coordination only**, not a sent message, bulk price upload or marketplace acknowledgment.
8. The assigned BM records an attributable external vendor response, then a newly observed ASP source record after the response. The recheck is marked `RECHECK_REPORTED_WITHIN_TOLERANCE`, `RECHECK_STILL_MISMATCHED` or `UNVERIFIED`. It never certifies an independently verified marketplace correction without a supported provider adapter.

All task writes use the current actor/role, pinned full seller portfolio, the task runtime control, optimistic revision, idempotent request receipts, transaction-scoped write grants, immutable audit and existing user invalidation stream.

## Migration, UI and QA

- Migration `129_tasks_r7_asp_reconciliation.js` is additive and idempotent with integrity/immutability triggers. No table or approved price is seeded by migration.
- The existing Tasks shell retains five primary destinations. An additional subordinate `/tasks/asp` workspace is surfaced in My Day, Operations and Reviews only when R7 is activated. It includes an employee observation drawer, source and variance columns, independent dispute decisions, vendor handoff/response and manual recheck.
- CI runs exact-paise policy tests, route permission/injection checks, an SQL Server 2022 disposable database with migrations 115 to 129 applied twice, R4/R5/R6 compatibility and full R7 approved-source to vendor-recheck lifecycle. It builds the app and runs real Chromium routes on employee, reviewer and manager views, including a narrow viewport.

## Stop conditions and known external dependencies

```dotenv
TASKS_R7_ASP_ENABLED=false
```

Do not activate without the Pricing/Accounts owner approving the actual Accounting Central source schema, currency/tax/unit interpretation, effective-date logic, target-price correction workflow, representative redacted files and permission routing. The workbook defines a precise tolerance, but does **not** authorize a fabricated source or an assumed live vendor integration.

The completed phase **records** approved baselines and follow-up work. A future certified price provider may add independently authenticated post-correction verification and close shared price cases after a separate reviewed policy. Until then, cases remain open, observations are attributable human/report evidence, and no marketplace ASP is changed by the Tasks module.

Merge only after exact-head CI success and a manual staging check of assigned seller/reviewer scope and rollback. An approved human dispute sheet is not proof that a storefront price changed.
